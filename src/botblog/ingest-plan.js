// Pure ingest decisions for the scheduled bot-blog run (docs/bot-blog.md sections 5, 6 and 9). No I/O, no clock, no dependencies:
// the caller reads D1 and the feed, passes plain values in and carries out the returned action.
//
// Item:     { molbot_id, src_slug, source_hash, has_image }   (source_hash covers the known fields and the image outcome)
// Existing: a bot_posts row for the item's molbot_id, or null: { molbot_id, src_slug, status, owner_edited_at, first_published_at,
//           source_hash, withdrawn_at, live_image } (live_image: truthy when the served image row has a key)
// slugHolder: molbot_id of the row that holds item.src_slug as its slug, or null. A different id means a clash.

export const RESERVED_SLUGS = Object.freeze(['page', 'admin', 'api', 'tag', 'feed', 'images', 'rss-xml', 'index-json', 'new', 'media']);
export const WITHDRAW_AFTER_RUNS = 3;
export const WITHDRAW_SHARE_CAP = 0.25;

const reserved = new Set(RESERVED_SLUGS);

// A complete listing is a getIndex result with complete === true, at least one entry and no wrong-site flag.
export function isCompleteListing(r) {
  return !!r && r.complete === true && Array.isArray(r.entries) && r.entries.length > 0 &&
    !r.wrong_site && !(r.error && r.error.type === 'wrong_site');
}

// "Free to refresh" (section 5): an unedited, never-published draft.
const isFree = e => e.status === 'draft' && !e.owner_edited_at && !e.first_published_at;

const withClear = (a, e) => (e && e.withdrawn_at ? { ...a, clearWithdrawn: true } : a);

export function planItem({ item, validation, existing, failedRecord, slugHolder } = {}) {
  const hash = item.source_hash;
  if (failedRecord && failedRecord.source_hash === hash) return { action: 'skip', reason: 'already_failed' };
  if (existing && existing.source_hash === hash) {
    // Section 5, "unchanged": only last_checked_at, withdrawn_at and missing_runs move; no snapshot or R2 write.
    return { action: 'skip', reason: 'unchanged', touch: true, clearWithdrawn: !!existing.withdrawn_at };
  }
  if (!validation || validation.ok !== true) {
    return { action: 'record_failure', errors: validation && Array.isArray(validation.errors) ? validation.errors : ['invalid'], source_hash: hash };
  }
  if (!existing) {
    if (reserved.has(item.src_slug)) return { action: 'record_failure', errors: ['slug_reserved'], source_hash: hash };
    // Section 4 (owner decision 2026-12-23): a new post whose slug is held by a different id is refused and recorded, never suffixed.
    // molbot never reuses a slug, and its liveness check fetches /blog/<its slug>, which would show the other post's page.
    if (slugHolder && slugHolder !== item.molbot_id) return { action: 'record_failure', errors: ['slug_taken'], source_hash: hash };
    return { action: 'insert_draft' };
  }
  if (isFree(existing)) return withClear({ action: 'refresh_draft' }, existing);
  const a = { action: 'snapshot_only', setHasNewerSource: true };
  if (item.has_image && !existing.live_image) a.attachImageToSnapshotOnly = true;
  return withClear(a, existing);
}

// Order the queue: items already failed or processed at their current hash are skipped without using the cap.
export function selectBatch(items, existingByKey, failedByKey, cap) {
  const out = [];
  for (const item of items || []) {
    if (out.length >= cap) break;
    const k = item.molbot_id ?? item.src_slug;
    const f = failedByKey && (failedByKey[k] ?? failedByKey[item.src_slug]);
    const e = existingByKey && existingByKey[k];
    if (f && f.source_hash === item.source_hash) continue;
    if (e && e.source_hash === item.source_hash) continue;
    out.push(item);
  }
  return out;
}

// Section 6. rows: every bot_posts row { molbot_id, src_slug, status, withdrawn_at, missing_runs, last_checked_at } after this run's
// reads. listing: the getIndex result. Returns one action per row that changes; a non-qualifying run returns [] (no count changes).
export function planWithdrawals({ rows, listing }) {
  if (!isCompleteListing(listing)) return [];
  const inIndex = new Set(listing.entries.map(e => e.slug));
  const rowSlugs = new Set(rows.map(r => r.src_slug));
  if (listing.entries.some(e => !rowSlugs.has(e.slug))) return []; // unread new slug: it may be a rename
  const current = new Map(); // src_slug -> current row (latest last_checked_at, then highest molbot_id)
  for (const r of rows) {
    const c = current.get(r.src_slug);
    if (!c || r.last_checked_at > c.last_checked_at || (r.last_checked_at === c.last_checked_at && r.molbot_id > c.molbot_id)) current.set(r.src_slug, r);
  }
  const out = [];
  const due = [];
  for (const r of rows) {
    const missing = !inIndex.has(r.src_slug) || current.get(r.src_slug) !== r;
    if (!missing) {
      if (r.missing_runs > 0) out.push({ action: 'reset_missing', molbot_id: r.molbot_id });
      continue;
    }
    if (r.withdrawn_at || r.status === 'unpublished') continue;
    const n = (r.missing_runs || 0) + 1;
    if (n < WITHDRAW_AFTER_RUNS) out.push({ action: 'count_missing', molbot_id: r.molbot_id, missing_runs: n });
    else due.push(r);
  }
  const published = rows.filter(r => r.status === 'published').length;
  const cap = Math.max(1, Math.floor(published * WITHDRAW_SHARE_CAP));
  const duePub = due.filter(r => r.status === 'published');
  const overCap = duePub.length > cap; // too many at once: unpublish none, leave it to the owner
  for (const r of due) {
    if (r.status === 'published') {
      out.push(overCap ? { action: 'count_missing', molbot_id: r.molbot_id, missing_runs: (r.missing_runs || 0) + 1, capped: true }
        : { action: 'unpublish_withdrawn', molbot_id: r.molbot_id });
    } else {
      out.push({ action: 'flag_withdrawn', molbot_id: r.molbot_id }); // a draft stays a draft, visible in /admin
    }
  }
  return out;
}
