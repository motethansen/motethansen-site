// Scheduled bot-blog ingest (docs/bot-blog.md sections 5, 6 and 9). runIngest(env, now) reads the feed, writes D1 and nothing else:
// images go to R2 first (storeImage), their D1 rows are written with the post. `now` is epoch seconds, the unit `articles` uses.
//
// Budget (section 9): 1 index GET + at most MAX_POSTS_PER_RUN post GETs + as many image GETs and R2 puts; D1: 2 reads, one post write and
// at most one image row write per post, and at most 6 bookkeeping statements (17 + 24 + 8 = 49). No retries inside a run: a write that loses a race is skipped and the slug stays at the front of the queue.
// All lists are bound as ONE JSON parameter and expanded with json_each, never IN (?, ?, ...).
// One run reads ONE site's feed (opts.site, default motethansen): each site has its own cron, so the budget above is per site. Rows,
// withdrawal and failure records are scoped to that site; only the slug and the id are unique across sites, and a clash is refused.
import { getIndex, getPost, getImage, ENV_NAMES, MAX_POSTS_PER_RUN, MAX_OBJECT_STORE_REQUESTS, IMAGE_CAP_BYTES, FEED_HOSTS } from './feed.js';
import { validateDraft } from './validate.js';
import { planItem, planWithdrawals, selectBatch, isCompleteListing, RESERVED_SLUGS } from './ingest-plan.js';

const NEWEST = 8; // section 9, step 1
const GUARANTEED = 2; // section 9, steps 1 and 2: slots each
const MAX_ERROR_CHARS = 500; // section 4: bot_failures.last_error

// Validator error codes and their short fixed messages only, never the post (section 4). errors: [{ code, message }] or code strings.
export function errorText(errors) {
  const one = e => typeof e === 'string' ? e : `${e.code}${e.message ? ': ' + String(e.message).slice(0, 80) : ''}`;
  return errors.map(one).join('; ').slice(0, MAX_ERROR_CHARS);
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function sha256Hex(s) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const isPng = b => b.length > PNG_SIG.length && PNG_SIG.every((x, i) => b[i] === x);

// Section 8 key: bot-images/<first 16 hex of sha256(molbot_id)>/<sha256 of the bytes>.png. Never starts with media/.
export async function imageKey(molbotId, sha) {
  return `bot-images/${(await sha256Hex(molbotId)).slice(0, 16)}/${sha}.png`;
}

// Store the post's image in R2 (section 8). item: { molbot_id, image: {path}, srcKey (key already recorded for this post or null),
// listingComplete (must be true), feedOpts, r2 (shared { puts, cap }) }.
// Returns null when there is nothing to do (no image, or the listing was not complete: no request, no put);
// { outcome, key, sha256, bytes, skip_reason } for a stored or skipped image; { error } when the image request or the R2 put failed.
// The put is made only when the key is not already the one recorded, and it is the only R2 write: nothing is ever deleted here.
// The caller writes the D1 reference after this returns, so a failed put leaves no reference.
export async function storeImage(env, item) {
  if (!item || !item.image || item.listingComplete !== true || !env || !env.MEDIA) return null;
  const got = await getImage(env, item.image.path, item.feedOpts || {});
  if (!got.ok) {
    if (got.error && got.error.type === 'too_large') {
      const bytes = got.error.size;
      console.warn(`[botblog] image of ${item.src_slug} not stored: too_large (${bytes})`);
      return { outcome: `skipped:too_large:${bytes}`, key: null, sha256: null, bytes, skip_reason: 'too_large' };
    }
    return { error: `image request failed: ${(got.error && got.error.type) || 'unknown'}` };
  }
  const bytes = got.bytes;
  if (bytes.length > IMAGE_CAP_BYTES) return { outcome: `skipped:too_large:${bytes.length}`, key: null, sha256: null, bytes: bytes.length, skip_reason: 'too_large' };
  if (!isPng(bytes)) {
    console.warn(`[botblog] image of ${item.src_slug} not stored: not_png`);
    return { outcome: `skipped:not_png:${bytes.length}`, key: null, sha256: null, bytes: bytes.length, skip_reason: 'not_png' };
  }
  const sha = hex(await crypto.subtle.digest('SHA-256', bytes));
  const key = await imageKey(item.molbot_id, sha);
  if (key !== item.srcKey) { // nothing is written when this exact object is already recorded
    const r2 = item.r2 || { puts: 0, cap: MAX_POSTS_PER_RUN };
    if (r2.puts >= r2.cap) return { error: 'r2 put budget used up' };
    r2.puts++;
    try {
      await env.MEDIA.put(key, bytes, { httpMetadata: { contentType: 'image/png' } });
    } catch (e) {
      return { error: `r2 put failed: ${(e && e.message) || e}` };
    }
  }
  return { outcome: sha, key, sha256: sha, bytes: bytes.length, skip_reason: null };
}

function configured(env) {
  return !!env && !!env.DB && ENV_NAMES.every(n => typeof env[n] === 'string' && env[n].trim() !== '');
}

// The known fields of a validated post (unknown fields are dropped, section 3).
function snapshotOf(post) {
  const img = post.image && typeof post.image === 'object' ? post.image : null;
  return {
    schema_version: post.schema_version,
    id: post.id,
    slug: post.slug,
    title: post.title,
    summary: post.summary,
    excerpt: post.excerpt,
    body_markdown: post.body_markdown,
    citations: post.citations.map(c => ({ n: c.n, url: c.url, title: c.title ?? null })),
    ai_label: post.ai_label ?? '',   // an owner post (post.v2) has none; the column is NOT NULL
    disclaimer: post.disclaimer,
    author_label: post.author_label,
    image: img ? { path: img.path, alt: img.alt ?? null } : null,
    word_count: post.word_count,
    approved_at: post.approved_at ?? null,
    // post.v2 only. Left out for post.v1 so the source hash of every stored v1 post stays the same.
    ...(post.schema_version === 2 && post.authorship ? {
      authorship_kind: post.authorship.kind,
      author_name: post.authorship.name,
      editor_label: typeof post.authorship.editor_label === 'string' ? post.authorship.editor_label : null,
    } : {}),
  };
}

// Section 9 queue order. Returns the slugs to read this run, at most `cap`, none twice.
export function pickSlugs(entries, rows, failures, cap = MAX_POSTS_PER_RUN) {
  const current = new Map(); // src_slug -> latest last_checked_at over the rows that hold it
  for (const r of rows) if (!(current.get(r.src_slug) >= r.last_checked_at)) current.set(r.src_slug, r.last_checked_at);
  const fail = new Map(failures.map(f => [f.src_slug, f.last_checked_at]));
  const qt = s => fail.get(s) ?? current.get(s) ?? 0;
  const hasRow = s => current.has(s);
  const picked = [];
  const taken = new Set();
  const take = list => { for (const s of list) { if (picked.length >= cap) return; if (!taken.has(s)) { taken.add(s); picked.push(s); } } };
  const oldest = (list, n) => list.map((s, i) => [s, i]).sort((a, b) => qt(a[0]) - qt(b[0]) || a[1] - b[1]).slice(0, n).map(x => x[0]);
  const slugs = entries.map(e => e.slug);
  const held = slugs.filter(hasRow);
  const top = new Set(slugs.slice(0, NEWEST));
  take(oldest(held.filter(s => top.has(s)), GUARANTEED));
  take(oldest(held.filter(s => !taken.has(s)), GUARANTEED));
  take(slugs.filter(s => !hasRow(s) && !fail.has(s) && !taken.has(s))); // new: neither a row nor a failure record
  take(oldest(slugs.filter(s => !taken.has(s)), cap));
  // selectBatch enforces the cap on the queue. The listing carries no hash, so no item has a source_hash yet and nothing is skipped here;
  // the failure records are passed for real and a failed slug is skipped after its one GET, once the hash is known (runIngest).
  const failedByKey = Object.fromEntries(failures.map(f => [f.src_slug, f]));
  return selectBatch(picked.map(src_slug => ({ src_slug })), {}, failedByKey, cap).map(i => i.src_slug);
}

const FREE = `(bot_posts.status = 'draft' AND bot_posts.owner_edited_at IS NULL AND bot_posts.first_published_at IS NULL)`;
const OWNER_COLS = ['slug', 'title', 'summary', 'excerpt', 'body_md', 'citations', 'image_alt'];
const SRC_COLS = ['src_schema_version', 'src_slug', 'src_title', 'src_summary', 'src_excerpt', 'src_body_md', 'src_citations', 'src_ai_label',
  'src_disclaimer', 'src_author_label', 'src_image_path', 'src_image_alt', 'src_word_count', 'src_approved_at',
  'src_authorship_kind', 'src_author_name', 'src_editor_label'];

// One upsert per changed post (section 5). The CASE expressions test the stored row at write time. The update branch also requires the
// version that was read (0 for a new item, which no stored row has), so a row the owner or another run changed since is left alone and
// meta.changes is 0.
function upsertStatement(db, s, slug, hash, expectedVersion, now, site = 'motethansen') {
  const v = {
    molbot_id: s.id, src_schema_version: s.schema_version, src_slug: s.slug, src_title: s.title, src_summary: s.summary, src_excerpt: s.excerpt,
    src_body_md: s.body_markdown, src_citations: JSON.stringify(s.citations), src_ai_label: s.ai_label, src_disclaimer: s.disclaimer,
    src_author_label: s.author_label, src_image_path: s.image ? s.image.path : null, src_image_alt: s.image ? s.image.alt : null,
    src_word_count: s.word_count, src_approved_at: s.approved_at,
    src_authorship_kind: s.authorship_kind ?? null, src_author_name: s.author_name ?? null, src_editor_label: s.editor_label ?? null,
    slug, title: s.title, summary: s.summary, excerpt: s.excerpt, body_md: s.body_markdown, citations: JSON.stringify(s.citations),
    image_alt: s.image ? s.image.alt : null,
    site, status: 'draft', owner_edited_at: null, source_hash: hash, version: 1, has_newer_source: 0, missing_runs: 0, withdrawn_at: null,
    created_at: now, updated_at: now, last_checked_at: now,
  };
  const cols = Object.keys(v);
  const set = [
    ...SRC_COLS.map(c => `${c} = excluded.${c}`),
    ...OWNER_COLS.map(c => `${c} = CASE WHEN ${FREE} THEN excluded.${c} ELSE bot_posts.${c} END`),
    `has_newer_source = CASE WHEN ${FREE} THEN 0 ELSE 1 END`,
    'source_hash = excluded.source_hash', 'version = bot_posts.version + 1', 'missing_runs = 0', 'withdrawn_at = NULL',
    'updated_at = excluded.updated_at', 'last_checked_at = excluded.last_checked_at',
  ];
  const sql = `INSERT INTO bot_posts (${cols.join(', ')}) VALUES (${cols.map((_, i) => `?${i + 1}`).join(', ')}) ` +
    `ON CONFLICT(molbot_id) DO UPDATE SET ${set.join(', ')} WHERE bot_posts.version = ?${cols.length + 1}`;
  return db.prepare(sql).bind(...cols.map(c => v[c]), expectedVersion);
}

// The image row, written in the same batch as the post upsert (section 5) and only if that upsert applied (the post row then holds the new
// hash and version expectedVersion + 1). Free post: the served key follows src_key. Otherwise the served key is left alone and only the
// newer-flag is set. A post without an image updates an existing row and inserts none.
const freeOf = a => `(${a}.status = 'draft' AND ${a}.owner_edited_at IS NULL AND ${a}.first_published_at IS NULL)`;
function imageStatement(db, id, img, hash, expectedVersion, now, hasRow) {
  const applied = `p.molbot_id = ?1 AND p.source_hash = ?2 AND p.version = ?3`;
  const v = img
    ? [img.path, img.key, img.bytes, img.sha256, img.skip_reason]
    : [null, null, 0, null, null];
  if (!img && !hasRow) return null;
  if (!img) {
    return db.prepare(`UPDATE bot_images SET src_key = NULL, src_sha256 = NULL, skip_reason = NULL, src_bytes = 0, updated_at = ?4,
      key = CASE WHEN EXISTS (SELECT 1 FROM bot_posts p WHERE ${applied} AND ${freeOf('p')}) THEN NULL ELSE key END,
      has_newer_source = CASE WHEN EXISTS (SELECT 1 FROM bot_posts p WHERE ${applied} AND ${freeOf('p')}) THEN 0 ELSE has_newer_source END,
      status = (SELECT p.status FROM bot_posts p WHERE p.molbot_id = ?1)
      WHERE molbot_id = ?1 AND EXISTS (SELECT 1 FROM bot_posts p WHERE ${applied})`).bind(id, hash, expectedVersion + 1, now);
  }
  return db.prepare(`INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, src_sha256, key, content_type, status, has_newer_source,
      skip_reason, created_at, updated_at)
    SELECT ?1, ?4, ?5, ?6, ?7, CASE WHEN ${freeOf('p')} THEN ?5 ELSE NULL END, 'image/png', p.status,
      CASE WHEN ${freeOf('p')} THEN 0 ELSE (?5 IS NOT NULL) END, ?8, ?9, ?9
    FROM bot_posts p WHERE ${applied}
    ON CONFLICT(molbot_id) DO UPDATE SET src_path = excluded.src_path, src_key = excluded.src_key, src_bytes = excluded.src_bytes,
      src_sha256 = excluded.src_sha256, skip_reason = excluded.skip_reason, updated_at = excluded.updated_at,
      status = excluded.status,
      key = CASE WHEN EXISTS (SELECT 1 FROM bot_posts p WHERE p.molbot_id = ?1 AND ${freeOf('p')}) THEN excluded.src_key ELSE bot_images.key END,
      has_newer_source = CASE WHEN EXISTS (SELECT 1 FROM bot_posts p WHERE p.molbot_id = ?1 AND ${freeOf('p')}) THEN 0
        ELSE (excluded.src_key IS NOT NULL AND excluded.src_key IS NOT bot_images.key) END`)
    .bind(id, hash, expectedVersion + 1, ...v, now);
}

async function suffixedSlug(base, id) {
  return `${base.slice(0, 93)}-${(await sha256Hex(id)).slice(0, 6)}`;
}

export async function runIngest(env, now = Math.floor(Date.now() / 1000), opts = {}) {
  if (!configured(env)) {
    console.log('[botblog] ingest skipped: bot-blog feed is not configured');
    return { skipped: 'not_configured' };
  }
  const db = env.DB;
  const site = opts.site || 'motethansen';
  const feedHost = FEED_HOSTS[site];
  if (!feedHost) { console.log(`[botblog] ingest skipped: unknown site ${JSON.stringify(site)}`); return { skipped: 'unknown_site' }; }
  // Failure records are keyed by the source slug; a slug has no '/', so another site's key can never meet motethansen.com's.
  const fkey = slug => (site === 'motethansen' ? slug : `${site}/${slug}`);
  const unkey = key => (site === 'motethansen' ? key : key.slice(site.length + 1));
  const budget = { used: 0, cap: MAX_OBJECT_STORE_REQUESTS };
  const feedOpts = { fetch: opts.fetch, now: now * 1000, budget, site };

  const listing = await getIndex(env, feedOpts);
  if (!isCompleteListing(listing)) {
    const why = listing.complete === false ? (listing.error && listing.error.type) || 'failed' : listing.empty ? 'empty' : 'unusable';
    console.log(`[botblog] ingest: listing not complete (${why}); nothing changed`);
    return { skipped: 'listing_' + why };
  }
  const entries = listing.entries;

  // Two reads: every row without bodies (joined to its image row), and the failure records of the index slugs.
  const allRows = (await db.prepare(
    `SELECT p.site, p.molbot_id, p.src_slug, p.slug, p.status, p.owner_edited_at, p.first_published_at, p.source_hash, p.version, p.withdrawn_at,
            p.missing_runs, p.last_checked_at, i.key AS live_image, i.molbot_id AS image_row, i.src_key AS image_src_key,
            i.skip_reason AS image_skip, i.src_bytes AS image_bytes
       FROM bot_posts p LEFT JOIN bot_images i ON i.molbot_id = p.molbot_id`).all()).results;
  // This site's rows drive the queue and withdrawal. Ids and slugs are unique across both sites, so those maps read every row.
  const rows = allRows.filter(r => r.site === site);
  const failures = (await db.prepare('SELECT src_slug, fail_count, last_checked_at, source_hash FROM bot_failures WHERE src_slug IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(entries.map(e => fkey(e.slug)))).all()).results.map(f => ({ ...f, src_slug: unkey(f.src_slug) }));
  const byId = new Map(allRows.map(r => [r.molbot_id, r]));
  const slugOwner = new Map(allRows.map(r => [r.slug, r.molbot_id]));
  const failed = new Set(failures.map(f => f.src_slug));
  const failedBy = new Map(failures.map(f => [f.src_slug, f]));

  // Failure bookkeeping, one entry per slug: s slug, h source hash (null: transient, always retried), e error text, inc 1 for a new
  // failed attempt and 0 for a skipped unchanged failure (only last_checked_at moves, so the queue rotates), p the last_checked_at read.
  const failedSlugs = [];
  const fail = (slug, hash, errors, skipped = false) => {
    const prev = failedBy.get(slug);
    failedSlugs.push({ s: fkey(slug), h: hash, e: errors ? errorText(errors) : null, inc: skipped ? 0 : 1, p: prev ? prev.last_checked_at : null });
    if (!skipped) stats.failed++;
  };
  const readOk = []; // slugs read and valid
  const touched = []; // unchanged items
  const r2 = { puts: 0, cap: MAX_POSTS_PER_RUN }; // one put per post at most (section 9: R2 operations)
  const stats = { picked: 0, inserted: 0, updated: 0, unchanged: 0, failed: 0, raced: 0 };

  const picks = pickSlugs(entries, rows, failures);
  stats.picked = picks.length;
  for (const slug of picks) {
    const got = await getPost(env, slug, feedOpts);
    if (!got.ok) {
      console.warn(`[botblog] post ${slug} not read: ${got.error && got.error.type}`);
      fail(slug, null, [`READ_${String((got.error && got.error.type) || 'failed').toUpperCase()}`]); continue; // transient: no hash, retried
    }
    const post = got.post;
    const v = validateDraft(post, feedHost);
    const errs = v.ok ? [] : v.errors.map(e => ({ code: e.code, message: e.message }));
    if (v.ok && post.slug !== slug) errs.push({ code: 'SLUG_MISMATCH' }); // section 3, rule 5
    const known = v.ok && typeof post.id === 'string' ? byId.get(post.id) || null : null;
    const existing = known && known.site === site ? known : null;
    if (known && !existing) errs.push({ code: 'id_other_site' }); // this id belongs to the other site's post: never touch it
    if (v.ok && !existing && RESERVED_SLUGS.includes(slug)) errs.push({ code: 'slug_reserved' });
    // Failure gate (section 5): the hash of the source content as read decides whether this failure is new. Unchanged: skip without any
    // further request or write. Changed or never recorded: record it again.
    const failedRecord = failedBy.get(slug) || null;
    if (errs.length) {
      const gate = planItem({ item: { molbot_id: v.ok ? post.id : slug, src_slug: slug, source_hash: await sha256Hex(JSON.stringify(post)) },
        validation: { ok: false, errors: errs }, existing: null, failedRecord, slugHolder: null });
      if (gate.action === 'skip') {
        console.warn(`[botblog] post ${slug} still invalid, unchanged since its last failure; skipped`);
        fail(slug, failedRecord.source_hash, null, true); continue;
      }
      console.warn(`[botblog] post ${slug} invalid: ${errs.map(e => e.code).join(',')}`);
      fail(slug, gate.source_hash, errs); continue;
    }
    const snap = snapshotOf(post);
    const item0 = { molbot_id: snap.id, src_slug: slug, has_image: !!snap.image };
    let stored = null;
    if (snap.image) {
      stored = await storeImage(env, { ...item0, image: snap.image, srcKey: existing ? existing.image_src_key : null, listingComplete: true, feedOpts, r2 });
      if (stored && stored.error) { // image request or R2 put failed: no D1 reference is written, the other items go on
        console.warn(`[botblog] post ${slug} failed: ${stored.error}`);
        fail(slug, null, ['IMAGE_FAILED']); continue; // transient: no hash, retried
      }
    }
    const imageOutcome = !snap.image ? 'none' : stored && stored.outcome ? stored.outcome : 'unstored';
    const hash = await sha256Hex(JSON.stringify([snap, imageOutcome]));
    const item = { ...item0, source_hash: hash };
    readOk.push(slug);
    const holder = slugOwner.get(slug) || null;
    const plan = planItem({ item, validation: { ok: true, errors: [] }, existing, failedRecord, slugHolder: holder });
    if (plan.action === 'skip') { touched.push(snap.id); stats.unchanged++; continue; }
    if (plan.action === 'record_failure') {
      console.warn(`[botblog] post ${slug} refused: ${plan.errors.join(',')}`);
      fail(slug, plan.source_hash, plan.errors); readOk.pop(); continue;
    }
    // insert_draft, refresh_draft, snapshot_only: one upsert. The slug column only matters for a new or free row.
    let ownSlug = slug;
    if (plan.slugSuffix || (existing && holder && holder !== snap.id)) ownSlug = await suffixedSlug(slug, snap.id);
    if (existing && (existing.slug === slug || existing.slug === ownSlug)) ownSlug = existing.slug;
    let changes = 0;
    try {
      const expected = existing ? existing.version : 0;
      const img = stored && stored.outcome ? { path: snap.image.path, ...stored } : null;
      const same = existing && existing.image_row && img && existing.image_src_key === img.key && existing.image_skip === img.skip_reason &&
        existing.image_bytes === img.bytes;
      const stmts = [upsertStatement(db, snap, ownSlug, hash, expected, now, site)];
      if (!snap.image || img) {
        const is = same ? null : imageStatement(db, snap.id, img, hash, expected, now, !!(existing && existing.image_row));
        if (is) stmts.push(is);
      }
      const rs = stmts.length > 1 ? await db.batch(stmts) : [await stmts[0].run()];
      changes = rs[0].meta && rs[0].meta.changes ? rs[0].meta.changes : 0;
    } catch (e) { // for example the owner took the slug meanwhile: nothing was written, counts as a failed post
      console.warn(`[botblog] post ${slug} write failed: ${e && e.message}`);
      fail(slug, null, ['WRITE_FAILED']); readOk.pop(); continue; // transient: no hash, retried
    }
    if (changes === 0) { stats.raced++; continue; } // owner or another run got there first: never overwrite, retry next run
    if (existing) {
      stats.updated++;
      Object.assign(existing, { last_checked_at: now, missing_runs: 0, withdrawn_at: null, source_hash: hash, version: existing.version + 1 });
    } else {
      stats.inserted++;
      const row = { site, molbot_id: snap.id, src_slug: slug, slug: ownSlug, status: 'draft', owner_edited_at: null, first_published_at: null,
        source_hash: hash, version: 1, withdrawn_at: null, missing_runs: 0, last_checked_at: now, live_image: null };
      rows.push(row); byId.set(snap.id, row); slugOwner.set(ownSlug, snap.id);
    }
  }

  // Bookkeeping, one batch: failures, unchanged items, then withdrawal (section 6) from the rows as they stand after this run's reads.
  const batch = [];
  // Every write below is conditional on what this run read (version, last_checked_at, source_hash); a lost race changes 0 rows and is skipped.
  const expect = []; // [statement index in batch, rows expected to change]
  const add = (st, n) => { expect.push(n); batch.push(st); };
  if (failedSlugs.length) {
    // new record: fail_count 1. Existing record: only if it still has the last_checked_at that was read; an unchanged skip (inc 0) keeps
    // fail_count, source_hash and last_error and only moves last_checked_at.
    add(db.prepare(`INSERT INTO bot_failures (src_slug, fail_count, last_checked_at, source_hash, last_error)
      SELECT json_extract(value, '$.s'), 1, ?2, json_extract(value, '$.h'), json_extract(value, '$.e') FROM json_each(?1) WHERE true
      ON CONFLICT(src_slug) DO UPDATE SET fail_count = bot_failures.fail_count + (SELECT json_extract(j.value, '$.inc') FROM json_each(?1) j
          WHERE json_extract(j.value, '$.s') = bot_failures.src_slug),
        last_checked_at = excluded.last_checked_at,
        source_hash = CASE WHEN excluded.last_error IS NULL THEN bot_failures.source_hash ELSE excluded.source_hash END,
        last_error = COALESCE(excluded.last_error, bot_failures.last_error)
      WHERE EXISTS (SELECT 1 FROM json_each(?1) j WHERE json_extract(j.value, '$.s') = bot_failures.src_slug
        AND json_extract(j.value, '$.p') = bot_failures.last_checked_at)`)
      .bind(JSON.stringify(failedSlugs), now), failedSlugs.length);
  }
  const cleared = readOk.filter(s => failed.has(s));
  if (cleared.length) {
    add(db.prepare(`DELETE FROM bot_failures WHERE EXISTS (SELECT 1 FROM json_each(?1) j WHERE json_extract(j.value, '$.s') = bot_failures.src_slug
      AND json_extract(j.value, '$.p') = bot_failures.last_checked_at)`)
      .bind(JSON.stringify(cleared.map(s => ({ s: fkey(s), p: failedBy.get(s).last_checked_at })))), cleared.length);
  }
  if (touched.length) {
    // Unchanged items: only if the row still has the version and source_hash that were read (an owner save bumps the version).
    const payload = JSON.stringify(touched.map(id => { const r = byId.get(id); return { id, v: r.version, h: r.source_hash }; }));
    add(db.prepare(`UPDATE bot_posts SET last_checked_at = ?2, missing_runs = 0, version = version + (withdrawn_at IS NOT NULL),
      withdrawn_at = NULL, updated_at = CASE WHEN withdrawn_at IS NOT NULL THEN ?2 ELSE updated_at END
      WHERE EXISTS (SELECT 1 FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_posts.molbot_id
        AND json_extract(j.value, '$.v') = bot_posts.version AND json_extract(j.value, '$.h') = bot_posts.source_hash)`).bind(payload, now), touched.length);
    for (const id of touched) { const r = byId.get(id); if (r) Object.assign(r, { last_checked_at: now, missing_runs: 0, withdrawn_at: null }); }
  }
  const acts = planWithdrawals({ rows, listing });
  const withdraw = acts.filter(a => a.action === 'unpublish_withdrawn' || a.action === 'flag_withdrawn');
  const counts = acts.filter(a => a.action === 'count_missing' || a.action === 'reset_missing');
  if (withdraw.length) {
    const payload = JSON.stringify(withdraw.map(a => ({ id: a.molbot_id, v: byId.get(a.molbot_id).version })));
    // Conditional on the version read: a post the owner touched meanwhile is left for the next run.
    add(db.prepare(`UPDATE bot_posts SET status = CASE WHEN status = 'published' THEN 'unpublished' ELSE status END,
      withdrawn_at = ?2, missing_runs = 3, version = version + 1, updated_at = ?2
      WHERE withdrawn_at IS NULL AND EXISTS (SELECT 1 FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_posts.molbot_id
        AND json_extract(j.value, '$.v') = bot_posts.version)`).bind(payload, now), withdraw.length);
    add(db.prepare(`UPDATE bot_images SET status = 'unpublished', updated_at = ?2 WHERE status = 'published'
      AND molbot_id IN (SELECT molbot_id FROM bot_posts WHERE status = 'unpublished' AND withdrawn_at = ?2
        AND molbot_id IN (SELECT json_extract(value, '$.id') FROM json_each(?1)))`).bind(payload, now), null);
  }
  if (counts.length) {
    // Conditional on the version and last_checked_at read: an owner save or another run in between wins and the count is left for the next run.
    const payload = JSON.stringify(counts.map(a => { const r = byId.get(a.molbot_id); return { id: a.molbot_id, n: a.action === 'reset_missing' ? 0 : a.missing_runs, v: r.version, c: r.last_checked_at }; }));
    add(db.prepare(`UPDATE bot_posts SET missing_runs = (SELECT json_extract(j.value, '$.n') FROM json_each(?1) j
      WHERE json_extract(j.value, '$.id') = bot_posts.molbot_id)
      WHERE EXISTS (SELECT 1 FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_posts.molbot_id
        AND json_extract(j.value, '$.v') = bot_posts.version AND json_extract(j.value, '$.c') = bot_posts.last_checked_at)`).bind(payload), counts.length);
  }
  if (acts.some(a => a.capped)) console.log('[botblog] withdrawal over the share cap: nothing unpublished, left to the owner');
  if (batch.length) {
    const rs = await db.batch(batch);
    rs.forEach((r, i) => { // meta.changes below what was expected: a write lost its race and was skipped, nothing was overwritten
      const n = r && r.meta && typeof r.meta.changes === 'number' ? r.meta.changes : null;
      if (expect[i] != null && n != null && n < expect[i]) { stats.raced += expect[i] - n; console.warn(`[botblog] bookkeeping: ${expect[i] - n} write(s) lost a race and were skipped`); }
    });
  }
  stats.withdrawn = withdraw.length;
  console.log(`[botblog] ingest done: ${JSON.stringify(stats)}`);
  return stats;
}
