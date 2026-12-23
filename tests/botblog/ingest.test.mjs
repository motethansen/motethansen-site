import test from 'node:test';
import assert from 'node:assert/strict';
import { runIngest, pickSlugs, storeImage } from '../../src/botblog/ingest.js';
import { ENV_NAMES } from '../../src/botblog/feed.js';
import worker from '../../workers/articles/src/index.js';
import { makeD1, makeR2 } from '../helpers.mjs';

const feedEnv = () => Object.fromEntries(ENV_NAMES.map(n => [n, n === 'MOLBOT_S3_ENDPOINT' ? 'https://s3.test' : 'x-' + n]));
const mkEnv = () => ({ DB: makeD1(), MEDIA: makeR2(), ...feedEnv() });
const post = (slug, extra = {}) => ({
  schema_version: 1, id: 'id-' + slug, slug, title: 'T ' + slug, summary: 's', excerpt: 'e', body_markdown: 'body ' + slug,
  citations: [{ n: 1, url: 'https://example.com/a', title: 'A' }], ai_label: 'Written by AI', disclaimer: 'd', author_label: 'a',
  image: null, word_count: 5, approved_at: '2026-01-01T00:00:00Z', ...extra,
});
// feed: { index: entries|Response-spec, posts: {slug: post|status} }
const feed = ({ entries, posts = {}, indexStatus = 200 }) => {
  const calls = [];
  const f = async url => {
    url = String(url); calls.push(url);
    if (url.endsWith('/index.json')) return new Response(indexStatus === 200 ? JSON.stringify({ schema_version: 1, entries }) : '', { status: indexStatus });
    const m = /posts\/(.+)\.json$/.exec(url);
    const p = m && posts[m[1]];
    if (p === undefined || typeof p === 'number') return new Response('', { status: p || 404 });
    return new Response(JSON.stringify(p), { status: 200 });
  };
  f.calls = calls;
  return f;
};
const ent = (...slugs) => slugs.map(s => ({ slug: s, title: 'T ' + s }));
const q = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const NOW = 1000;
const quiet = fn => async t => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { await fn(t); } finally { console.log = l; console.warn = w; } };

test('not configured: one log line, clean return, no fetch', async () => {
  const lines = []; const l = console.log; console.log = s => lines.push(s);
  try {
    const f = feed({ entries: [] });
    const r = await runIngest({ DB: makeD1() }, NOW, { fetch: f });
    assert.equal(r.skipped, 'not_configured');
    assert.equal(lines.length, 1);
    assert.equal(f.calls.length, 0);
  } finally { console.log = l; }
});

test('inserts drafts, never published; second run is unchanged and only touches', quiet(async () => {
  const env = mkEnv();
  const f = feed({ entries: ent('a-one', 'b-two'), posts: { 'a-one': post('a-one'), 'b-two': post('b-two') } });
  const r = await runIngest(env, NOW, { fetch: f });
  assert.equal(r.inserted, 2);
  const rows = q(env, 'SELECT * FROM bot_posts ORDER BY slug');
  assert.deepEqual(rows.map(x => [x.slug, x.status, x.version, x.has_newer_source]), [['a-one', 'draft', 1, 0], ['b-two', 'draft', 1, 0]]);
  assert.equal(rows[0].title, rows[0].src_title);
  assert.equal(q(env, 'SELECT * FROM bot_images').length, 0);
  const r2 = await runIngest(env, NOW + 5, { fetch: f });
  assert.equal(r2.unchanged, 2);
  const after = q(env, 'SELECT version, last_checked_at FROM bot_posts');
  assert.deepEqual(after.map(x => [x.version, x.last_checked_at]), [[1, NOW + 5], [1, NOW + 5]]);
}));

test('changed unedited draft is refreshed; edited/published post keeps owner text and is flagged', quiet(async () => {
  const env = mkEnv();
  const posts = { 'a-one': post('a-one'), 'b-two': post('b-two') };
  await runIngest(env, NOW, { fetch: feed({ entries: ent('a-one', 'b-two'), posts }) });
  env.DB.raw.exec(`UPDATE bot_posts SET status='published', first_published_at=5, published_at=5, title='Mine', owner_edited_at=7 WHERE slug='b-two'`);
  posts['a-one'] = post('a-one', { title: 'New A' }); posts['b-two'] = post('b-two', { title: 'New B' });
  await runIngest(env, NOW + 10, { fetch: feed({ entries: ent('a-one', 'b-two'), posts }) });
  const [a, b] = q(env, 'SELECT * FROM bot_posts ORDER BY slug');
  assert.deepEqual([a.title, a.src_title, a.has_newer_source, a.version], ['New A', 'New A', 0, 2]);
  assert.deepEqual([b.title, b.src_title, b.has_newer_source, b.status, b.version], ['Mine', 'New B', 1, 'published', 2]);
}));

test('lost race: owner saved between read and write, ingest does not overwrite', quiet(async () => {
  const env = mkEnv();
  const posts = { 'a-one': post('a-one') };
  await runIngest(env, NOW, { fetch: feed({ entries: ent('a-one'), posts }) });
  posts['a-one'] = post('a-one', { title: 'Changed' });
  const base = feed({ entries: ent('a-one'), posts });
  const f = async (u, i) => { // the owner saves while the post is being fetched
    const r = await base(u, i);
    if (String(u).includes('posts/')) env.DB.raw.exec(`UPDATE bot_posts SET title='Owner', owner_edited_at=9, version=version+1`);
    return r;
  };
  const r = await runIngest(env, NOW + 1, { fetch: f });
  assert.equal(r.raced, 1);
  const [a] = q(env, 'SELECT * FROM bot_posts');
  assert.deepEqual([a.title, a.src_title, a.version], ['Owner', 'T a-one', 2]);
}));

test('two overlapping runs create no duplicates', quiet(async () => {
  const env = mkEnv();
  const f = feed({ entries: ent('a-one'), posts: { 'a-one': post('a-one') } });
  const [x, y] = await Promise.all([runIngest(env, NOW, { fetch: f }), runIngest(env, NOW, { fetch: f })]);
  assert.equal(q(env, 'SELECT * FROM bot_posts').length, 1);
  assert.equal((x.inserted || 0) + (y.inserted || 0) + (x.raced || 0) + (y.raced || 0), 2);
}));

test('slug held by another id: the new post is refused and recorded, never suffixed', quiet(async () => {
  const env = mkEnv();
  await runIngest(env, NOW, { fetch: feed({ entries: ent('a-one'), posts: { 'a-one': post('a-one') } }) });
  await runIngest(env, NOW + 1, { fetch: feed({ entries: ent('a-one'), posts: { 'a-one': post('a-one', { id: 'other' }) } }) });
  const rows = q(env, 'SELECT slug, molbot_id FROM bot_posts');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].slug, 'a-one');
  assert.notEqual(rows[0].molbot_id, 'other');
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM bot_failures WHERE src_slug = 'a-one'")[0].n, 1);
}));

test('failed listing, empty listing and wrong site change nothing', quiet(async () => {
  const env = mkEnv();
  await runIngest(env, NOW, { fetch: feed({ entries: ent('a-one'), posts: { 'a-one': post('a-one') } }) });
  env.DB.raw.exec(`UPDATE bot_posts SET status='published', first_published_at=1`);
  const snap = () => JSON.stringify([q(env, 'SELECT * FROM bot_posts'), q(env, 'SELECT * FROM bot_failures')]);
  const before = snap();
  for (const f of [feed({ entries: [], indexStatus: 500 }), feed({ entries: [] }),
    async () => new Response(JSON.stringify({ schema_version: 1, site: 'vizneo.com', entries: ent('zz') }))]) {
    for (let i = 0; i < 4; i++) await runIngest(env, NOW + 9, { fetch: f });
  }
  assert.equal(snap(), before);
}));

test('invalid post: failure record, existing row untouched, success clears the record', quiet(async () => {
  const env = mkEnv();
  const bad = { ...post('a-one'), title: '' };
  const r = await runIngest(env, NOW, { fetch: feed({ entries: ent('a-one'), posts: { 'a-one': bad } }) });
  assert.equal(r.failed, 1);
  assert.equal(q(env, 'SELECT * FROM bot_posts').length, 0);
  await runIngest(env, NOW + 1, { fetch: feed({ entries: ent('a-one'), posts: { 'a-one': bad } }) });
  assert.equal(q(env, 'SELECT fail_count FROM bot_failures')[0].fail_count, 1); // unchanged source: skipped, not a new failed attempt
  await runIngest(env, NOW + 2, { fetch: feed({ entries: ent('a-one'), posts: { 'a-one': post('a-one') } }) });
  assert.equal(q(env, 'SELECT * FROM bot_failures').length, 0);
  assert.equal(q(env, 'SELECT * FROM bot_posts').length, 1);
}));

test('cap of 8 posts per run and at most 9 requests', quiet(async () => {
  const env = mkEnv();
  const slugs = Array.from({ length: 12 }, (_, i) => 's-' + String.fromCharCode(97 + i));
  const f = feed({ entries: ent(...slugs), posts: Object.fromEntries(slugs.map(s => [s, post(s)])) });
  const r = await runIngest(env, NOW, { fetch: f });
  assert.equal(r.inserted, 8);
  assert.equal(f.calls.length, 9);
  await runIngest(env, NOW + 1, { fetch: f });
  assert.equal(q(env, 'SELECT * FROM bot_posts').length, 12);
}));

test('withdrawal: 3 qualifying runs unpublish, keep edits; drafts stay; reappearing never republishes', quiet(async () => {
  const env = mkEnv();
  const posts = { 'a-one': post('a-one'), 'b-two': post('b-two'), 'c-three': post('c-three'), 'd-four': post('d-four') };
  await runIngest(env, NOW, { fetch: feed({ entries: ent('a-one', 'b-two', 'c-three', 'd-four'), posts }) });
  env.DB.raw.exec(`UPDATE bot_posts SET status='published', first_published_at=1, owner_edited_at=2, title='Mine' WHERE slug IN ('a-one','b-two','c-three','d-four')`);
  env.DB.raw.exec(`UPDATE bot_posts SET status='draft', first_published_at=NULL WHERE slug='d-four'`);
  const gone = feed({ entries: ent('b-two', 'c-three', 'd-four'), posts });
  // a-one is missing, but cap: 25% of 3 published = 0 -> min 1, so one may be unpublished
  const missing = () => q(env, `SELECT status, missing_runs, withdrawn_at, title FROM bot_posts WHERE slug='a-one'`)[0];
  await runIngest(env, NOW + 1, { fetch: gone });
  await runIngest(env, NOW + 2, { fetch: gone });
  assert.deepEqual([missing().status, missing().missing_runs], ['published', 2]);
  await runIngest(env, NOW + 3, { fetch: gone });
  assert.deepEqual([missing().status, missing().withdrawn_at, missing().title], ['unpublished', NOW + 3, 'Mine']);
  // reappears: withdrawn cleared, still unpublished
  await runIngest(env, NOW + 4, { fetch: feed({ entries: ent('a-one', 'b-two', 'c-three', 'd-four'), posts }) });
  assert.deepEqual([missing().status, missing().withdrawn_at, missing().missing_runs], ['unpublished', null, 0]);
}));

test('unread new slug blocks withdrawal counting', quiet(async () => {
  const env = mkEnv();
  const posts = { 'a-one': post('a-one') };
  await runIngest(env, NOW, { fetch: feed({ entries: ent('a-one'), posts }) });
  const f = feed({ entries: ent('x-new'), posts: { 'x-new': 500 } }); // new slug keeps failing
  for (let i = 1; i <= 4; i++) await runIngest(env, NOW + i, { fetch: f });
  assert.deepEqual(q(env, `SELECT missing_runs, withdrawn_at FROM bot_posts`)[0], { missing_runs: 0, withdrawn_at: null, __proto__: null });
}));

test('pickSlugs follows the section 9 order', () => {
  const entries = ent('n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'n8', 'o1', 'o2', 'o3', 'new1');
  const rows = entries.filter(e => e.slug !== 'new1').map((e, i) => ({ src_slug: e.slug, last_checked_at: 100 - i }));
  const p = pickSlugs(entries, rows, []);
  assert.equal(p.length, 8);
  assert.deepEqual(p.slice(0, 2), ['n8', 'n7']); // oldest among the newest 8
  assert.deepEqual(p.slice(2, 4), ['o3', 'o2']);
  assert.equal(p[4], 'new1');
  assert.equal(new Set(p).size, 8);
});

test('storeImage hook is a stub returning null', async () => assert.equal(await storeImage({}, {}), null));

test('Worker exports scheduled and wrangler.toml has the cron', async () => {
  const { readFileSync } = await import('node:fs');
  assert.equal(typeof worker.scheduled, 'function');
  const toml = readFileSync(new URL('../../workers/articles/wrangler.toml', import.meta.url), 'utf8');
  assert.match(toml, /\[triggers\]\s*\ncrons = \["17 \*\/6 \* \* \*", "47 \*\/6 \* \* \*"\]/);
  let waited; const l = console.log; console.log = () => {};
  worker.scheduled({}, { DB: makeD1() }, { waitUntil: p => { waited = p; } });
  await waited; console.log = l;
});
