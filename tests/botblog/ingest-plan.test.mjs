import test from 'node:test';
import assert from 'node:assert/strict';
import { planItem, selectBatch, isCompleteListing, planWithdrawals } from '../../src/botblog/ingest-plan.js';

const ok = { ok: true, errors: [] };
const item = (o = {}) => ({ molbot_id: 'm1', src_slug: 'hello', source_hash: 'h2', has_image: false, ...o });
const row = (o = {}) => ({ molbot_id: 'm1', src_slug: 'hello', status: 'draft', owner_edited_at: null, first_published_at: null, source_hash: 'h1', withdrawn_at: null, missing_runs: 0, last_checked_at: 1, live_image: null, ...o });

test('skip: failed record with same hash, and unchanged existing', () => {
  assert.deepEqual(planItem({ item: item(), validation: ok, existing: null, failedRecord: { source_hash: 'h2' } }), { action: 'skip', reason: 'already_failed' });
  const r = planItem({ item: item(), validation: ok, existing: row({ source_hash: 'h2' }) });
  assert.equal(r.action, 'skip');
  assert.equal(r.reason, 'unchanged');
});
test('unchanged clears withdrawn only when withdrawn', () => {
  assert.equal(planItem({ item: item(), validation: ok, existing: row({ source_hash: 'h2', withdrawn_at: 5 }) }).clearWithdrawn, true);
});
test('invalid -> record_failure with errors and hash', () => {
  assert.deepEqual(planItem({ item: item(), validation: { ok: false, errors: ['x'] }, existing: null }), { action: 'record_failure', errors: ['x'], source_hash: 'h2' });
  assert.equal(planItem({ item: item(), validation: { ok: false, errors: ['x'] }, existing: row() }).action, 'record_failure');
});
test('failed record with a different hash is retried', () => {
  assert.equal(planItem({ item: item(), validation: ok, existing: null, failedRecord: { source_hash: 'old' } }).action, 'insert_draft');
});
test('insert_draft for a new valid item', () => {
  assert.deepEqual(planItem({ item: item(), validation: ok, existing: null }), { action: 'insert_draft' });
});
test('reserved slug fails; a new post whose slug another id holds is refused (docs section 4)', () => {
  for (const s of ['page', 'admin', 'api', 'tag', 'feed', 'images']) {
    assert.deepEqual(planItem({ item: item({ src_slug: s }), validation: ok, existing: null }), { action: 'record_failure', errors: ['slug_reserved'], source_hash: 'h2' });
  }
  assert.deepEqual(planItem({ item: item(), validation: ok, existing: null, slugHolder: 'other' }), { action: 'record_failure', errors: ['slug_taken'], source_hash: 'h2' });
  assert.deepEqual(planItem({ item: item(), validation: ok, existing: null, slugHolder: 'm1' }), { action: 'insert_draft' });
});
test('refresh_draft only for an unedited never-published draft', () => {
  assert.deepEqual(planItem({ item: item(), validation: ok, existing: row() }), { action: 'refresh_draft' });
  assert.equal(planItem({ item: item(), validation: ok, existing: row({ owner_edited_at: 9 }) }).action, 'snapshot_only');
  assert.equal(planItem({ item: item(), validation: ok, existing: row({ first_published_at: 9 }) }).action, 'snapshot_only');
});
test('snapshot_only for edited draft, published and unpublished; never publishes', () => {
  for (const e of [row({ owner_edited_at: 3 }), row({ status: 'published', first_published_at: 3 }), row({ status: 'unpublished', first_published_at: 3 })]) {
    assert.deepEqual(planItem({ item: item(), validation: ok, existing: e }), { action: 'snapshot_only', setHasNewerSource: true });
  }
});
test('snapshot_only attaches image only when live version lacks one', () => {
  const e = row({ status: 'published', first_published_at: 3 });
  assert.equal(planItem({ item: item({ has_image: true }), validation: ok, existing: e }).attachImageToSnapshotOnly, true);
  assert.equal(planItem({ item: item({ has_image: true }), validation: ok, existing: { ...e, live_image: 'k' } }).attachImageToSnapshotOnly, undefined);
  assert.equal(planItem({ item: item(), validation: ok, existing: e }).attachImageToSnapshotOnly, undefined);
});
test('reappearing withdrawn item is never published', () => {
  const r = planItem({ item: item(), validation: ok, existing: row({ status: 'unpublished', first_published_at: 3, withdrawn_at: 7 }) });
  assert.deepEqual(r, { action: 'snapshot_only', setHasNewerSource: true, clearWithdrawn: true });
});
test('deterministic and does not mutate input', () => {
  const i = item(), e = row(), before = JSON.stringify([i, e]);
  assert.deepEqual(planItem({ item: i, validation: ok, existing: e }), planItem({ item: i, validation: ok, existing: e }));
  assert.equal(JSON.stringify([i, e]), before);
});

test('isCompleteListing', () => {
  const good = { complete: true, empty: false, entries: [{ slug: 'a' }] };
  assert.equal(isCompleteListing(good), true);
  assert.equal(isCompleteListing({ ...good, complete: 'yes' }), false);
  assert.equal(isCompleteListing({ complete: true, empty: true, entries: [] }), false);
  assert.equal(isCompleteListing({ complete: false, error: { type: 'timeout' } }), false);
  assert.equal(isCompleteListing({ ...good, wrong_site: true }), false);
  assert.equal(isCompleteListing({ ...good, error: { type: 'wrong_site' } }), false);
  assert.equal(isCompleteListing(null), false);
});

test('selectBatch skips failed and processed items without using the cap', () => {
  const items = ['a', 'b', 'c', 'd', 'e'].map(k => item({ molbot_id: k, src_slug: k, source_hash: 'h' + k }));
  const existing = { a: { source_hash: 'ha' }, b: { source_hash: 'old' } };
  const failed = { c: { source_hash: 'hc' }, d: { source_hash: 'older' } };
  assert.deepEqual(selectBatch(items, existing, failed, 2).map(i => i.molbot_id), ['b', 'd']);
  assert.deepEqual(selectBatch(items, existing, failed, 1).map(i => i.molbot_id), ['b']);
  assert.deepEqual(selectBatch(items, existing, failed, 0), []);
});
test('selectBatch: many failing items never stall the queue', () => {
  const bad = Array.from({ length: 20 }, (_, n) => item({ molbot_id: 'x' + n, src_slug: 'x' + n, source_hash: 'f' }));
  const failed = Object.fromEntries(bad.map(i => [i.molbot_id, { source_hash: 'f' }]));
  const good = item({ molbot_id: 'g', src_slug: 'g' });
  assert.deepEqual(selectBatch([...bad, good], {}, failed, 8), [good]);
});

const L = slugs => ({ complete: true, empty: false, entries: slugs.map(slug => ({ slug })) });
const R = (id, o = {}) => row({ molbot_id: id, src_slug: id, status: 'published', first_published_at: 1, ...o });
test('withdrawal: needs 3 consecutive qualifying runs', () => {
  const rows = [R('a'), R('b'), R('c'), R('d'), R('e', { missing_runs: 0 })];
  const l = L(['a', 'b', 'c', 'd']);
  assert.deepEqual(planWithdrawals({ rows, listing: l }), [{ action: 'count_missing', molbot_id: 'e', missing_runs: 1 }]);
  rows[4].missing_runs = 2;
  assert.deepEqual(planWithdrawals({ rows, listing: l }), [{ action: 'unpublish_withdrawn', molbot_id: 'e' }]);
});
test('withdrawal: guards (incomplete, empty, unread slug, already withdrawn)', () => {
  const rows = [R('a'), R('e', { missing_runs: 2 })];
  assert.deepEqual(planWithdrawals({ rows, listing: { complete: false, error: { type: 'timeout' } } }), []);
  assert.deepEqual(planWithdrawals({ rows, listing: { complete: true, empty: true, entries: [] } }), []);
  assert.deepEqual(planWithdrawals({ rows, listing: L(['a', 'new']) }), []);
  assert.deepEqual(planWithdrawals({ rows: [R('a'), R('e', { missing_runs: 2, withdrawn_at: 4 })], listing: L(['a']) }), []);
});
test('withdrawal: reappearing resets the count; draft is flagged not unpublished', () => {
  const rows = [R('a', { missing_runs: 1 }), R('d', { status: 'draft', first_published_at: null, missing_runs: 2 }), R('p1'), R('p2'), R('p3')];
  const out = planWithdrawals({ rows, listing: L(['a', 'p1', 'p2', 'p3']) });
  assert.deepEqual(out, [{ action: 'reset_missing', molbot_id: 'a' }, { action: 'flag_withdrawn', molbot_id: 'd' }]);
});
test('withdrawal: share cap of 25% (min 1) unpublishes none when exceeded', () => {
  const rows = [R('a'), R('b', { missing_runs: 2 }), R('c', { missing_runs: 2 }), R('d')];
  const out = planWithdrawals({ rows, listing: L(['a', 'd']) });
  assert.ok(out.every(a => a.action === 'count_missing' && a.capped));
  const one = planWithdrawals({ rows: [R('a'), R('b', { missing_runs: 2 })], listing: L(['a']) });
  assert.deepEqual(one, [{ action: 'unpublish_withdrawn', molbot_id: 'b' }]); // 2 published -> cap min 1
});
test('withdrawal: a replaced row (not the current row of its slug) counts as missing', () => {
  const old = R('old', { src_slug: 's', last_checked_at: 1, missing_runs: 2 });
  const neu = R('new', { src_slug: 's', last_checked_at: 5 });
  const out = planWithdrawals({ rows: [old, neu, R('z'), R('y'), R('x')], listing: L(['s', 'z', 'y', 'x']) });
  assert.deepEqual(out, [{ action: 'unpublish_withdrawn', molbot_id: 'old' }]);
});
