// MH-038 S-6 review fixes: (A) a post that fails validation is recorded with its reason and retried only when its content changes,
// (B) every cron write is conditional on what the run read, so an owner save landing between the read and the write wins.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runIngest, errorText } from '../../src/botblog/ingest.js';
import { ENV_NAMES } from '../../src/botblog/feed.js';
import { makeD1, makeR2 } from '../helpers.mjs';

const FX = new URL('../fixtures/site-feed/', import.meta.url);
const fxJson = p => JSON.parse(readFileSync(new URL(p, FX), 'utf8'));
const mkEnv = () => ({ DB: makeD1(), MEDIA: makeR2(), ...Object.fromEntries(ENV_NAMES.map(n => [n, n.endsWith('ENDPOINT') ? 'https://s3.test' : 'x'])) });
const q = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a).map(r => ({ ...r }));
const good = (slug, id, extra = {}) => ({ ...fxJson('posts/synthetic-valid-draft.json'), id, slug, ...extra });
const bad = (slug, id, extra = {}) => ({ ...good(slug, id), title: '', ...extra });
const mkFeed = posts => { const calls = []; const f = async url => {
  url = String(url); calls.push(url);
  if (url.endsWith('/index.json')) return new Response(JSON.stringify({ schema_version: 1, entries: Object.keys(posts).map(slug => ({ slug, title: slug })) }));
  const m = /posts\/(.+)\.json$/.exec(url);
  return m && posts[m[1]] ? new Response(JSON.stringify(posts[m[1]])) : new Response('', { status: 404 });
}; f.calls = calls; return f; };
const run = async (env, now, fetch) => { const l = console.log, w = console.warn; console.log = () => {}; console.warn = () => {};
  try { return await runIngest(env, now, { fetch }); } finally { console.log = l; console.warn = w; } };
const fails = env => q(env, 'SELECT * FROM bot_failures ORDER BY src_slug');

test('A1: an invalid post is recorded with hash and reason (codes and short messages only, at most 500 characters)', async () => {
  const env = mkEnv();
  const secret = 'SECRET-BODY-TEXT';
  await run(env, 100, mkFeed({ a: bad('a', 'id-a', { body_markdown: secret }) }));
  const [r] = fails(env);
  assert.equal(r.src_slug, 'a'); assert.equal(r.fail_count, 1); assert.equal(r.last_checked_at, 100);
  assert.match(r.source_hash, /^[0-9a-f]{64}$/);
  assert.match(r.last_error, /^[A-Z_]+/); assert.ok(r.last_error.length <= 500);
  assert.ok(!r.last_error.includes(secret));
  assert.equal(errorText(Array.from({ length: 100 }, () => ({ code: 'SOME_CODE', message: 'x'.repeat(200) }))).length, 500);
});

test('A2: an unchanged failure is skipped (no new attempt, no image request, row untouched, others still ingested); a changed one is retried', async () => {
  const env = mkEnv();
  const posts = { a: bad('a', 'id-a', { image: { path: 'images/a.png', alt: 'x' } }), b: good('b', 'id-b') };
  await run(env, 100, mkFeed(posts));
  const first = fails(env)[0];
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_posts')[0].n, 1);
  const f = mkFeed(posts);
  const stats = await run(env, 200, f);
  assert.deepEqual(fails(env), [{ ...first, last_checked_at: 200 }]); // fail_count, hash and reason kept; only the queue time moves
  assert.equal(stats.failed, 0);
  assert.ok(!f.calls.some(u => /images\//.test(u)), 'no image request for a skipped failure');
  assert.ok(f.calls.length <= 1 + 8, 'no extra request beyond the index and one GET per picked post');
  // changed content: retried, still invalid -> new hash and count
  posts.a = bad('a', 'id-a', { summary: 'changed summary' });
  await run(env, 300, mkFeed(posts));
  const [again] = fails(env);
  assert.equal(again.fail_count, 2); assert.notEqual(again.source_hash, first.source_hash); assert.equal(again.last_checked_at, 300);
  // fixed: the post is ingested and the record deleted
  posts.a = good('a', 'id-a');
  await run(env, 400, mkFeed(posts));
  assert.deepEqual(fails(env), []);
  assert.equal(q(env, "SELECT status FROM bot_posts WHERE src_slug = 'a'")[0].status, 'draft');
});

test('A3: a transient failure (post not readable) keeps no hash and is retried every run', async () => {
  const env = mkEnv();
  const posts = { a: good('a', 'id-a') };
  const f = async url => /posts\/a\.json$/.test(String(url)) ? new Response('', { status: 500 }) : mkFeed(posts)(url);
  await run(env, 100, f); await run(env, 200, f);
  const [r] = fails(env);
  assert.equal(r.source_hash, null); assert.equal(r.fail_count, 2); assert.match(r.last_error, /^READ_/);
});

// B: an owner save lands after the cron read the rows and before its bookkeeping batch.
const ownerBeforeBatch = (env, sql) => {
  const db = env.DB; let fired = false;
  env.DB = { ...db, batch: async stmts => { if (!fired) { fired = true; db.raw.exec(sql); } return db.batch(stmts); } };
  return () => fired;
};

test('B1: unchanged-item bookkeeping loses to an owner save: the owner flags and data win', async () => {
  const env = mkEnv(); const posts = { a: good('a', 'id-a'), b: good('b', 'id-b') };
  await run(env, 100, mkFeed(posts));
  env.DB.raw.exec(`UPDATE bot_posts SET status = 'unpublished', first_published_at = 5, withdrawn_at = 50, missing_runs = 3, version = version + 1 WHERE src_slug = 'a'`);
  const fired = ownerBeforeBatch(env, `UPDATE bot_posts SET title = 'Owner title', owner_edited_at = 7, status = 'published', version = version + 1 WHERE src_slug = 'a'`);
  const v = q(env, "SELECT version FROM bot_posts WHERE src_slug = 'a'")[0].version;
  const out = await run(env, 200, mkFeed(posts));
  assert.ok(fired());
  const [a] = q(env, "SELECT * FROM bot_posts WHERE src_slug = 'a'");
  assert.deepEqual([a.title, a.owner_edited_at, a.status, a.withdrawn_at, a.missing_runs, a.version, a.last_checked_at], ['Owner title', 7, 'published', 50, 3, v + 1, 100]);
  assert.ok(out.raced >= 1);
  const [b] = q(env, "SELECT last_checked_at FROM bot_posts WHERE src_slug = 'b'"); // the untouched neighbour was still bookkept
  assert.equal(b.last_checked_at, 200);
});

test('B2: the missing-count update loses to an owner save and is left for the next run', async () => {
  const env = mkEnv(); const posts = { a: good('a', 'id-a'), b: good('b', 'id-b') };
  await run(env, 100, mkFeed(posts));
  const fired = ownerBeforeBatch(env, `UPDATE bot_posts SET title = 'Owner title', owner_edited_at = 7, version = version + 1 WHERE src_slug = 'a'`);
  await run(env, 200, mkFeed({ b: posts.b })); // a left the index
  assert.ok(fired());
  const [a] = q(env, "SELECT title, owner_edited_at, missing_runs, version FROM bot_posts WHERE src_slug = 'a'");
  assert.deepEqual([a.title, a.owner_edited_at, a.missing_runs, a.version], ['Owner title', 7, 0, 2]);
  await run(env, 300, mkFeed({ b: posts.b })); // nothing in between: the count goes through
  assert.equal(q(env, "SELECT missing_runs FROM bot_posts WHERE src_slug = 'a'")[0].missing_runs, 1);
});

test('B3: the failure record write loses to a newer record', async () => {
  const env = mkEnv();
  await run(env, 100, mkFeed({ a: bad('a', 'id-a') }));
  const fired = ownerBeforeBatch(env, `UPDATE bot_failures SET last_checked_at = 150, fail_count = 7 WHERE src_slug = 'a'`);
  await run(env, 200, mkFeed({ a: bad('a', 'id-a', { summary: 'changed' }) }));
  assert.ok(fired());
  const [r] = fails(env);
  assert.deepEqual([r.fail_count, r.last_checked_at], [7, 150]);
});
