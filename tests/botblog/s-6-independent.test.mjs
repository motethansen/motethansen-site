// S-6 (MH-038) independent acceptance tests: written from the acceptance criteria and the public interfaces (runIngest, scheduled, route, wrangler.toml).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runIngest } from '../../src/botblog/ingest.js';
import { ENV_NAMES } from '../../src/botblog/feed.js';
import worker, { route } from '../../workers/articles/src/index.js';
import { makeD1, makeR2 } from '../helpers.mjs';

const FX = new URL('../fixtures/site-feed/', import.meta.url);
const fxJson = p => JSON.parse(readFileSync(new URL(p, FX), 'utf8'));
const PNG = new Uint8Array(readFileSync(new URL('images/central-bank-tour-example.png', FX)));
const PNG2 = new Uint8Array([...PNG, 9, 9, 9]);

const mkEnv = () => ({ DB: makeD1(), MEDIA: makeR2(), ...Object.fromEntries(ENV_NAMES.map(n => [n, n.endsWith('ENDPOINT') ? 'https://s3.test' : 'x'])) });
const q = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const base = (slug, id, extra = {}) => ({ ...fxJson('posts/synthetic-valid-draft.json'), id, slug, ...extra });
const img = slug => ({ path: `images/${slug}.png`, alt: 'alt text' });
const mkFeed = ({ posts, bytes = PNG, listing }) => async url => {
  url = String(url);
  if (url.endsWith('/index.json')) {
    if (listing) return listing();
    return new Response(JSON.stringify({ schema_version: 1, entries: Object.keys(posts).map(slug => ({ slug, title: slug })) }));
  }
  const m = /posts\/(.+)\.json$/.exec(url);
  if (m) return posts[m[1]] ? new Response(JSON.stringify(posts[m[1]])) : new Response('', { status: 404 });
  return /images\//.test(url) ? new Response(bytes) : new Response('', { status: 404 });
};
const quiet = async fn => { const l = console.log, w = console.warn, o = { log: [], warn: [] }; console.log = (...a) => o.log.push(a.join(' ')); console.warn = (...a) => o.warn.push(a.join(' ')); try { o.r = await fn(); } finally { console.log = l; console.warn = w; } return o; };
const run = (env, now, fetch) => quiet(() => runIngest(env, now, { fetch }));
const snap = env => ({ p: q(env, 'SELECT * FROM bot_posts ORDER BY molbot_id'), i: q(env, 'SELECT * FROM bot_images ORDER BY molbot_id'), r2: [...env.MEDIA.m.entries()].map(([k, v]) => [k, [...v.bytes]]).sort() });
const spy = env => { const puts = []; const p = env.MEDIA.put; env.MEDIA.put = async (k, ...r) => { puts.push(k); return p(k, ...r); }; return puts; };
const get = (env, path) => route(new Request(`https://motethansen.com${path}`), env);

test('S6-1 scheduled() exists and wrangler.toml has the 6-hourly cron', () => {
  assert.equal(typeof worker.scheduled, 'function');
  assert.match(readFileSync(new URL('../../workers/articles/wrangler.toml', import.meta.url), 'utf8'), /\[triggers\][^\[]*crons\s*=\s*\[\s*"17 \*\/6 \* \* \*"\s*,\s*"47 \*\/6 \* \* \*"\s*\]/);
});

test('S6-2 first run: drafts only, images under bot-images/, nothing public', async () => {
  const env = mkEnv(); const posts = { a: base('a', 'id-a'), b: base('b', 'id-b', { image: img('b') }) };
  await run(env, 100, mkFeed({ posts }));
  assert.deepEqual(q(env, 'SELECT status FROM bot_posts').map(r => r.status), ['draft', 'draft']);
  const keys = [...env.MEDIA.m.keys()];
  assert.equal(keys.length, 1); assert.ok(keys[0].startsWith('bot-images/'));
  const list = await get(env, '/blog'); // the list is served and empty: no draft appears
  assert.equal(list.status, 200); const text = await list.text(); assert.ok(!text.includes('/blog/a') && !text.includes('/blog/b'));
  for (const p of ['/blog/a', '/blog/b', `/${keys[0]}`, `/media/${keys[0]}`, `/blog/_img/${keys[0]}`, '/blog/_img/' + keys[0].slice('bot-images/'.length)]) assert.equal((await get(env, p)).status, 404, p);
});

test('S6-3 failing item: next run passes over it and the queue gets past the cap; fixed source is retried', async () => {
  const env = mkEnv(); const posts = {};
  for (let i = 0; i < 10; i++) posts[`bad${i}`] = { ...base(`bad${i}`, `bid${i}`), title: undefined };
  for (let i = 0; i < 3; i++) posts[`ok${i}`] = base(`ok${i}`, `oid${i}`);
  const f = mkFeed({ posts });
  for (let n = 1; n <= 4; n++) await run(env, n * 100, f);
  assert.equal(q(env, "SELECT COUNT(*) n FROM bot_posts WHERE src_slug LIKE 'ok%'")[0].n, 3);
  assert.equal(q(env, 'SELECT COUNT(*) n FROM bot_failures')[0].n, 10);
  posts.bad0 = base('bad0', 'bid0');
  for (let n = 5; n <= 9; n++) await run(env, n * 100, mkFeed({ posts }));
  assert.equal(q(env, "SELECT COUNT(*) n FROM bot_posts WHERE src_slug = 'bad0'")[0].n, 1);
});

test('S6-3b failed-items table carries validator errors and source_hash', () => {
  const env = mkEnv();
  const cols = q(env, 'PRAGMA table_info(bot_failures)').map(c => c.name);
  assert.ok(cols.includes('source_hash'), `bot_failures columns: ${cols.join(',')}`);
  assert.ok(cols.some(c => /error/.test(c)), `bot_failures columns: ${cols.join(',')}`);
});

test('S6-4 idempotent second run: no row changes (except last_checked_at), no R2 write', async () => {
  const env = mkEnv(); const posts = { a: base('a', 'id-a'), b: base('b', 'id-b', { image: img('b') }) }; const f = mkFeed({ posts });
  await run(env, 100, f); const before = snap(env); const puts = spy(env);
  await run(env, 200, f);
  const strip = rs => rs.map(({ last_checked_at, ...r }) => r);
  assert.deepEqual(strip(snap(env).p), strip(before.p)); assert.deepEqual(snap(env).i, before.i); assert.deepEqual(snap(env).r2, before.r2);
  assert.equal(puts.length, 0);
});

test('S6-5 unedited draft whose source changed is refreshed', async () => {
  const env = mkEnv(); const posts = { a: base('a', 'id-a') };
  await run(env, 100, mkFeed({ posts }));
  posts.a = { ...posts.a, title: 'Brand new title' };
  await run(env, 200, mkFeed({ posts }));
  const r = q(env, 'SELECT * FROM bot_posts')[0];
  assert.equal(r.title, 'Brand new title'); assert.equal(r.src_title, 'Brand new title'); assert.equal(r.has_newer_source, 0);
});

for (const kind of ['edited draft', 'published']) {
  test(`S6-6 ${kind}: changed feed item leaves owner fields and live image identical`, async () => {
    const env = mkEnv(); const posts = { a: base('a', 'id-a', { image: img('a') }) };
    await run(env, 100, mkFeed({ posts }));
    if (kind === 'edited draft') env.DB.raw.exec(`UPDATE bot_posts SET title='Mine', owner_edited_at=5, version=version+1`);
    else env.DB.raw.exec(`UPDATE bot_posts SET status='published', first_published_at=5, published_at=5, version=version+1; UPDATE bot_images SET status='published'`);
    const b = snap(env); const liveKey = b.i[0].key;
    posts.a = { ...posts.a, title: 'Source says new', body_markdown: 'Fresh source body', image: { ...posts.a.image, alt: 'new alt' } };
    await run(env, 200, mkFeed({ posts, bytes: PNG2 }));
    const a = snap(env);
    for (const c of ['slug', 'title', 'summary', 'excerpt', 'body_md', 'citations', 'image_alt', 'status', 'owner_edited_at', 'first_published_at', 'published_at']) assert.equal(a.p[0][c], b.p[0][c], c);
    assert.equal(a.p[0].src_title, 'Source says new'); assert.equal(a.p[0].has_newer_source, 1);
    assert.equal(a.i[0].key, liveKey);
    assert.deepEqual(a.r2.find(([k]) => k === liveKey), b.r2.find(([k]) => k === liveKey));
  });

  test(`S6-7 ${kind} without image gains one: image only in snapshot, live page shows none`, async () => {
    const env = mkEnv(); const posts = { a: base('a', 'id-a') };
    await run(env, 100, mkFeed({ posts }));
    if (kind === 'edited draft') env.DB.raw.exec(`UPDATE bot_posts SET title='Mine', owner_edited_at=5, version=version+1`);
    else env.DB.raw.exec(`UPDATE bot_posts SET status='published', first_published_at=5, published_at=5, version=version+1`);
    posts.a = { ...posts.a, image: img('a') };
    await run(env, 200, mkFeed({ posts }));
    const keys = [...env.MEDIA.m.keys()];
    assert.equal(keys.length, 1); assert.ok(keys[0].startsWith('bot-images/'));
    const row = q(env, 'SELECT * FROM bot_images')[0];
    assert.equal(row.src_key, keys[0]); assert.equal(row.key, null);
    const res = await get(env, '/blog/a');
    if (kind === 'edited draft') assert.equal(res.status, 404); // a draft is not public
    else { // published: the page is served and shows no image for the snapshot-only one
      assert.equal(res.status, 200);
      const text = await res.text();
      assert.doesNotMatch(text, /<img\b[^>]*(?:_img|bot-images)/); assert.ok(!text.includes(keys[0].split('/').pop()));
    }
    assert.equal((await get(env, '/blog/_img/' + keys[0].slice('bot-images/'.length))).status, 404);
    assert.equal((await get(env, `/${keys[0]}`)).status, 404);
  });
}

test('S6-8 owner save between cron read and write wins', async () => {
  const env = mkEnv(); const posts = { a: base('a', 'id-a') };
  await run(env, 100, mkFeed({ posts }));
  posts.a = { ...posts.a, title: 'Cron title' };
  const db = env.DB; const prepare = db.prepare; let saved = false;
  const owner = () => { if (!saved) { saved = true; db.raw.exec(`UPDATE bot_posts SET title='Owner title', owner_edited_at=7, version=version+1`); } };
  env.DB = { ...db, prepare: sql => { const st = prepare(sql); if (/INSERT INTO bot_posts/.test(sql)) { const run = st.run, bind = st.bind; st.bind = (...a) => { bind(...a); return st; }; st.run = async () => { owner(); return run(); }; } return st; },
    batch: async stmts => { owner(); return db.batch(stmts); } };
  await run(env, 200, mkFeed({ posts }));
  const r = q(env, 'SELECT * FROM bot_posts')[0];
  assert.equal(saved, true); assert.equal(r.title, 'Owner title'); assert.equal(r.owner_edited_at, 7);
  env.DB = db;
  await run(env, 300, mkFeed({ posts })); // retry: owner fields still intact, snapshot caught up
  const r2 = q(env, 'SELECT * FROM bot_posts')[0];
  assert.equal(r2.title, 'Owner title'); assert.equal(r2.src_title, 'Cron title');
});

test('S6-9 withdrawn published post is unpublished, keeps owner edits, 404 at /blog/<slug>', async () => {
  const env = mkEnv(); const posts = { a: base('a', 'id-a'), b: base('b', 'id-b'), c: base('c', 'id-c'), d: base('d', 'id-d'), e: base('e', 'id-e') };
  await run(env, 100, mkFeed({ posts }));
  env.DB.raw.exec(`UPDATE bot_posts SET title='Owner edit', owner_edited_at=5, status='published', first_published_at=5, published_at=5, version=version+1 WHERE src_slug='a'`);
  assert.equal((await get(env, `/blog/${q(env, "SELECT slug FROM bot_posts WHERE src_slug='a'")[0].slug}`)).status, 200); // live first
  delete posts.a;
  for (let n = 2; n <= 8; n++) await run(env, n * 100, mkFeed({ posts }));
  const r = q(env, "SELECT * FROM bot_posts WHERE src_slug='a'")[0];
  assert.equal(r.status, 'unpublished'); assert.equal(r.title, 'Owner edit');
  assert.equal((await get(env, `/blog/${r.slug}`)).status, 404);
});

const badListings = {
  failed: () => new Response('', { status: 500 }),
  truncated: () => new Response('{"schema_version":1,"entries":[{"slug":"a","ti'),
  empty: () => new Response(JSON.stringify({ schema_version: 1, entries: [] })),
  'wrong-site': () => new Response(JSON.stringify({ schema_version: 1, site: 'other.example', entries: [{ slug: 'a', title: 'a' }] })),
};
for (const [name, listing] of Object.entries(badListings)) {
  test(`S6-10 ${name} listing changes no row and no R2 object`, async () => {
    const env = mkEnv(); const posts = { a: base('a', 'id-a', { image: img('a') }) };
    await run(env, 100, mkFeed({ posts }));
    env.DB.raw.exec(`UPDATE bot_posts SET status='published', first_published_at=5, version=version+1`);
    const b = snap(env); const puts = spy(env);
    await run(env, 900, mkFeed({ posts, listing }));
    assert.deepEqual(snap(env), b); assert.equal(puts.length, 0);
  });
}

test('S6-11 overlapping runs create no duplicates', async () => {
  const env = mkEnv(); const posts = { a: base('a', 'id-a', { image: img('a') }), b: base('b', 'id-b') }; const f = mkFeed({ posts });
  await quiet(() => Promise.all([runIngest(env, 100, { fetch: f }), runIngest(env, 100, { fetch: f })]));
  assert.equal(q(env, 'SELECT COUNT(*) n FROM bot_posts')[0].n, 2);
  assert.equal(q(env, 'SELECT COUNT(*) n FROM bot_images')[0].n, 1);
  assert.equal(env.MEDIA.m.size, 1);
});

test('S6-12 not configured: clean exit, one log line', async () => {
  const env = { DB: makeD1(), MEDIA: makeR2() };
  const o = await run(env, 100, async () => { throw new Error('must not fetch'); });
  assert.equal(o.log.length + o.warn.length, 1);
  assert.equal(q(env, 'SELECT COUNT(*) n FROM bot_posts')[0].n, 0);
});
