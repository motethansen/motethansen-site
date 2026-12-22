// Scheduled bot-blog ingest (docs/bot-blog.md sections 5, 6 and 9). runIngest(env, now) reads the feed, writes D1 and nothing else:
// the image hook storeImage is a stub for now. `now` is epoch seconds, the unit `articles` uses.
//
// Budget (section 9): 1 index GET + at most MAX_POSTS_PER_RUN post GETs; D1: 2 reads, one write per post and at most 7 bookkeeping
// statements. No retries inside a run: a write that loses a race is skipped and the slug stays at the front of the queue.
// All lists are bound as ONE JSON parameter and expanded with json_each, never IN (?, ?, ...).
import { getIndex, getPost, ENV_NAMES, MAX_POSTS_PER_RUN, MAX_OBJECT_STORE_REQUESTS } from './feed.js';
import { validateDraft } from './validate.js';
import { planItem, planWithdrawals, selectBatch, isCompleteListing } from './ingest-plan.js';

const MAX_POST_BYTES = 256 * 1024; // section 3, rule 3
const NEWEST = 8; // section 9, step 1
const GUARANTEED = 2; // section 9, steps 1 and 2: slots each

// Hook for task t3: store the post's image in R2 and return {outcome} (the image outcome that goes into the source hash, section 5).
// Until then no image is stored: it returns null and no bot_images row is written.
export async function storeImage(env, item) { // eslint-disable-line no-unused-vars
  return null;
}

const hex = buf => [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
async function sha256Hex(s) {
  return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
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
    ai_label: post.ai_label,
    disclaimer: post.disclaimer,
    author_label: post.author_label,
    image: img ? { path: img.path, alt: img.alt ?? null } : null,
    word_count: post.word_count,
    approved_at: post.approved_at ?? null,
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
  // selectBatch enforces the cap on the queue (hashes are unknown before the read, so nothing is skipped here).
  return selectBatch(picked.map(src_slug => ({ src_slug })), {}, {}, cap).map(i => i.src_slug);
}

const FREE = `(bot_posts.status = 'draft' AND bot_posts.owner_edited_at IS NULL AND bot_posts.first_published_at IS NULL)`;
const OWNER_COLS = ['slug', 'title', 'summary', 'excerpt', 'body_md', 'citations', 'image_alt'];
const SRC_COLS = ['src_schema_version', 'src_slug', 'src_title', 'src_summary', 'src_excerpt', 'src_body_md', 'src_citations', 'src_ai_label',
  'src_disclaimer', 'src_author_label', 'src_image_path', 'src_image_alt', 'src_word_count', 'src_approved_at'];

// One upsert per changed post (section 5). The CASE expressions test the stored row at write time. The update branch also requires the
// version that was read (0 for a new item, which no stored row has), so a row the owner or another run changed since is left alone and
// meta.changes is 0.
function upsertStatement(db, s, slug, hash, expectedVersion, now) {
  const v = {
    molbot_id: s.id, src_schema_version: s.schema_version, src_slug: s.slug, src_title: s.title, src_summary: s.summary, src_excerpt: s.excerpt,
    src_body_md: s.body_markdown, src_citations: JSON.stringify(s.citations), src_ai_label: s.ai_label, src_disclaimer: s.disclaimer,
    src_author_label: s.author_label, src_image_path: s.image ? s.image.path : null, src_image_alt: s.image ? s.image.alt : null,
    src_word_count: s.word_count, src_approved_at: s.approved_at,
    slug, title: s.title, summary: s.summary, excerpt: s.excerpt, body_md: s.body_markdown, citations: JSON.stringify(s.citations),
    image_alt: s.image ? s.image.alt : null,
    status: 'draft', owner_edited_at: null, source_hash: hash, version: 1, has_newer_source: 0, missing_runs: 0, withdrawn_at: null,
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

async function suffixedSlug(base, id) {
  return `${base.slice(0, 93)}-${(await sha256Hex(id)).slice(0, 6)}`;
}

export async function runIngest(env, now = Math.floor(Date.now() / 1000), opts = {}) {
  if (!configured(env)) {
    console.log('[botblog] ingest skipped: bot-blog feed is not configured');
    return { skipped: 'not_configured' };
  }
  const db = env.DB;
  const budget = { used: 0, cap: MAX_OBJECT_STORE_REQUESTS };
  const feedOpts = { fetch: opts.fetch, now: now * 1000, budget };

  const listing = await getIndex(env, feedOpts);
  if (!isCompleteListing(listing)) {
    const why = listing.complete === false ? (listing.error && listing.error.type) || 'failed' : listing.empty ? 'empty' : 'unusable';
    console.log(`[botblog] ingest: listing not complete (${why}); nothing changed`);
    return { skipped: 'listing_' + why };
  }
  const entries = listing.entries;

  // Two reads: every row without bodies (joined to its image row), and the failure records of the index slugs.
  const rows = (await db.prepare(
    `SELECT p.molbot_id, p.src_slug, p.slug, p.status, p.owner_edited_at, p.first_published_at, p.source_hash, p.version, p.withdrawn_at,
            p.missing_runs, p.last_checked_at, i.key AS live_image
       FROM bot_posts p LEFT JOIN bot_images i ON i.molbot_id = p.molbot_id`).all()).results;
  const failures = (await db.prepare('SELECT src_slug, fail_count, last_checked_at FROM bot_failures WHERE src_slug IN (SELECT value FROM json_each(?1))')
    .bind(JSON.stringify(entries.map(e => e.slug))).all()).results;
  const byId = new Map(rows.map(r => [r.molbot_id, r]));
  const slugOwner = new Map(rows.map(r => [r.slug, r.molbot_id]));
  const failed = new Set(failures.map(f => f.src_slug));

  const failedSlugs = []; // to record
  const readOk = []; // slugs read and valid
  const touched = []; // unchanged items
  const stats = { picked: 0, inserted: 0, updated: 0, unchanged: 0, failed: 0, raced: 0 };

  const picks = pickSlugs(entries, rows, failures);
  stats.picked = picks.length;
  for (const slug of picks) {
    const got = await getPost(env, slug, feedOpts);
    if (!got.ok) {
      console.warn(`[botblog] post ${slug} not read: ${got.error && got.error.type}`);
      failedSlugs.push(slug); stats.failed++; continue;
    }
    const post = got.post;
    const v = validateDraft(post);
    const errors = v.ok ? [] : v.errors.map(e => e.code);
    if (v.ok && post.slug !== slug) errors.push('SLUG_MISMATCH'); // section 3, rule 5
    if (v.ok && new TextEncoder().encode(JSON.stringify(post)).length > MAX_POST_BYTES) errors.push('OVERSIZE_FILE'); // rule 3 (re-encoded size)
    if (errors.length) {
      console.warn(`[botblog] post ${slug} invalid: ${errors.join(',')}`);
      failedSlugs.push(slug); stats.failed++; continue;
    }
    const snap = snapshotOf(post);
    const item0 = { molbot_id: snap.id, src_slug: slug, has_image: !!snap.image };
    const stored = snap.image ? await storeImage(env, item0) : null;
    const imageOutcome = !snap.image ? 'none' : stored && stored.outcome ? stored.outcome : 'unstored';
    const hash = await sha256Hex(JSON.stringify([snap, imageOutcome]));
    const item = { ...item0, source_hash: hash };
    readOk.push(slug);
    const existing = byId.get(snap.id) || null;
    const holder = slugOwner.get(slug) || null;
    // failedRecord is null: bot_failures has no source_hash column (section 4), so a failed slug is retried in queue order.
    const plan = planItem({ item, validation: { ok: true, errors: [] }, existing, failedRecord: null, slugHolder: holder });
    if (plan.action === 'skip') { touched.push(snap.id); stats.unchanged++; continue; }
    if (plan.action === 'record_failure') {
      console.warn(`[botblog] post ${slug} refused: ${plan.errors.join(',')}`);
      failedSlugs.push(slug); stats.failed++; readOk.pop(); continue;
    }
    // insert_draft, refresh_draft, snapshot_only: one upsert. The slug column only matters for a new or free row.
    let ownSlug = slug;
    if (plan.slugSuffix || (existing && holder && holder !== snap.id)) ownSlug = await suffixedSlug(slug, snap.id);
    if (existing && (existing.slug === slug || existing.slug === ownSlug)) ownSlug = existing.slug;
    let changes = 0;
    try {
      const r = await upsertStatement(db, snap, ownSlug, hash, existing ? existing.version : 0, now).run();
      changes = r.meta && r.meta.changes ? r.meta.changes : 0;
    } catch (e) { // for example the owner took the slug meanwhile: nothing was written, counts as a failed post
      console.warn(`[botblog] post ${slug} write failed: ${e && e.message}`);
      failedSlugs.push(slug); stats.failed++; readOk.pop(); continue;
    }
    if (changes === 0) { stats.raced++; continue; } // owner or another run got there first: never overwrite, retry next run
    if (existing) {
      stats.updated++;
      Object.assign(existing, { last_checked_at: now, missing_runs: 0, withdrawn_at: null, source_hash: hash });
    } else {
      stats.inserted++;
      const row = { molbot_id: snap.id, src_slug: slug, slug: ownSlug, status: 'draft', owner_edited_at: null, first_published_at: null,
        source_hash: hash, version: 1, withdrawn_at: null, missing_runs: 0, last_checked_at: now, live_image: null };
      rows.push(row); byId.set(snap.id, row); slugOwner.set(ownSlug, snap.id);
    }
  }

  // Bookkeeping, one batch: failures, unchanged items, then withdrawal (section 6) from the rows as they stand after this run's reads.
  const batch = [];
  if (failedSlugs.length) {
    batch.push(db.prepare(`INSERT INTO bot_failures (src_slug, fail_count, last_checked_at) SELECT value, 1, ?2 FROM json_each(?1) WHERE true
      ON CONFLICT(src_slug) DO UPDATE SET fail_count = bot_failures.fail_count + 1, last_checked_at = excluded.last_checked_at`)
      .bind(JSON.stringify(failedSlugs), now));
  }
  const cleared = readOk.filter(s => failed.has(s));
  if (cleared.length) batch.push(db.prepare('DELETE FROM bot_failures WHERE src_slug IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(cleared)));
  if (touched.length) {
    batch.push(db.prepare(`UPDATE bot_posts SET last_checked_at = ?2, missing_runs = 0, version = version + (withdrawn_at IS NOT NULL),
      withdrawn_at = NULL, updated_at = CASE WHEN withdrawn_at IS NOT NULL THEN ?2 ELSE updated_at END
      WHERE molbot_id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(touched), now));
    for (const id of touched) { const r = byId.get(id); if (r) Object.assign(r, { last_checked_at: now, missing_runs: 0, withdrawn_at: null }); }
  }
  const acts = planWithdrawals({ rows, listing });
  const withdraw = acts.filter(a => a.action === 'unpublish_withdrawn' || a.action === 'flag_withdrawn');
  const counts = acts.filter(a => a.action === 'count_missing' || a.action === 'reset_missing');
  if (withdraw.length) {
    const payload = JSON.stringify(withdraw.map(a => ({ id: a.molbot_id, v: byId.get(a.molbot_id).version })));
    // Conditional on the version read: a post the owner touched meanwhile is left for the next run.
    batch.push(db.prepare(`UPDATE bot_posts SET status = CASE WHEN status = 'published' THEN 'unpublished' ELSE status END,
      withdrawn_at = ?2, missing_runs = 3, version = version + 1, updated_at = ?2
      WHERE withdrawn_at IS NULL AND EXISTS (SELECT 1 FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = bot_posts.molbot_id
        AND json_extract(j.value, '$.v') = bot_posts.version)`).bind(payload, now));
    batch.push(db.prepare(`UPDATE bot_images SET status = 'unpublished', updated_at = ?2 WHERE status = 'published'
      AND molbot_id IN (SELECT molbot_id FROM bot_posts WHERE status = 'unpublished' AND withdrawn_at = ?2
        AND molbot_id IN (SELECT json_extract(value, '$.id') FROM json_each(?1)))`).bind(payload, now));
  }
  if (counts.length) {
    const payload = JSON.stringify(counts.map(a => ({ id: a.molbot_id, n: a.action === 'reset_missing' ? 0 : a.missing_runs })));
    batch.push(db.prepare(`UPDATE bot_posts SET missing_runs = (SELECT json_extract(j.value, '$.n') FROM json_each(?1) j
      WHERE json_extract(j.value, '$.id') = bot_posts.molbot_id)
      WHERE molbot_id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`).bind(payload));
  }
  if (acts.some(a => a.capped)) console.log('[botblog] withdrawal over the share cap: nothing unpublished, left to the owner');
  if (batch.length) await db.batch(batch);
  stats.withdrawn = withdraw.length;
  console.log(`[botblog] ingest done: ${JSON.stringify(stats)}`);
  return stats;
}
