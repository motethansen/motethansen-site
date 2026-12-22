import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { runIngest, storeImage, imageKey } from '../../src/botblog/ingest.js';
import { ENV_NAMES } from '../../src/botblog/feed.js';
import { makeD1, makeR2, PNG } from '../helpers.mjs';

const feedEnv = () => Object.fromEntries(ENV_NAMES.map(n => [n, n === 'MOLBOT_S3_ENDPOINT' ? 'https://s3.test' : 'x-' + n]));
const mkEnv = () => ({ DB: makeD1(), MEDIA: makeR2(), ...feedEnv() });
const post = (slug, extra = {}) => ({
  schema_version: 1, id: 'id-' + slug, slug, title: 'T ' + slug, summary: 's', excerpt: 'e', body_markdown: 'body ' + slug,
  citations: [{ n: 1, url: 'https://example.com/a', title: 'A' }], ai_label: 'Written by AI', disclaimer: 'd', author_label: 'a',
  image: { path: `images/${slug}.png`, alt: 'alt' }, word_count: 5, approved_at: '2026-01-01T00:00:00Z', ...extra,
});
const png = n => { const b = new Uint8Array(PNG.length + n); b.set(PNG); b.fill(7, PNG.length); return b; };
const feed = ({ entries, posts = {}, images = {}, indexStatus = 200 }) => {
  const calls = [];
  const f = async url => {
    url = String(url); calls.push(url);
    if (url.endsWith('/index.json')) return new Response(indexStatus === 200 ? JSON.stringify({ schema_version: 1, entries }) : '', { status: indexStatus });
    const m = /posts\/(.+)\.json$/.exec(url);
    if (m) { const p = posts[m[1]]; return p === undefined ? new Response('', { status: 404 }) : new Response(JSON.stringify(p), { status: 200 }); }
    const im = /images\/(.+)\.png$/.exec(url);
    const b = im && images[im[1]];
    return b ? new Response(b, { status: 200 }) : new Response('', { status: 404 });
  };
  f.calls = calls;
  return f;
};
const ent = (...slugs) => slugs.map(s => ({ slug: s, title: 'T ' + s }));
const q = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const quiet = fn => async t => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { await fn(t); } finally { console.log = l; console.warn = w; } };
const countingR2 = env => { const puts = []; const put = env.MEDIA.put; env.MEDIA.put = async (k, ...r) => { puts.push(k); return put(k, ...r); }; return puts; };
const keyOf = async (id, bytes) => imageKey(id, createHash('sha256').update(bytes).digest('hex'));

test('new draft: put under bot-images/, live key and snapshot key set, nothing public', quiet(async () => {
  const env = mkEnv(); const puts = countingR2(env);
  const b = png(10);
  await runIngest(env, 1000, { fetch: feed({ entries: ent('a-one'), posts: { 'a-one': post('a-one') }, images: { 'a-one': b } }) });
  const k = await keyOf('id-a-one', b);
  assert.match(k, /^bot-images\/[0-9a-f]{16}\/[0-9a-f]{64}\.png$/);
  assert.deepEqual(puts, [k]);
  const [r] = q(env, 'SELECT * FROM bot_images');
  assert.deepEqual([r.src_key, r.key, r.status, r.has_newer_source, r.skip_reason], [k, k, 'draft', 0, null]);
  assert.equal(env.MEDIA.m.get(k).httpMetadata.contentType, 'image/png');
}));

test('unchanged source: second run writes nothing to R2 and does not touch the image row', quiet(async () => {
  const env = mkEnv(); const puts = countingR2(env);
  const f = feed({ entries: ent('a-one'), posts: { 'a-one': post('a-one') }, images: { 'a-one': png(10) } });
  await runIngest(env, 1000, { fetch: f });
  const before = q(env, 'SELECT * FROM bot_images');
  const r = await runIngest(env, 2000, { fetch: f });
  assert.equal(r.unchanged, 1);
  assert.equal(puts.length, 1);
  assert.deepEqual(q(env, 'SELECT * FROM bot_images'), before);
}));

test('edited draft with no image gains one: snapshot column only, live key stays NULL', quiet(async () => {
  const env = mkEnv();
  const posts = { 'a-one': post('a-one', { image: null }) };
  await runIngest(env, 1000, { fetch: feed({ entries: ent('a-one'), posts }) });
  env.DB.raw.exec(`UPDATE bot_posts SET owner_edited_at = 5, title = 'Mine'`);
  posts['a-one'] = post('a-one');
  const b = png(20);
  await runIngest(env, 2000, { fetch: feed({ entries: ent('a-one'), posts, images: { 'a-one': b } }) });
  const k = await keyOf('id-a-one', b);
  const [r] = q(env, 'SELECT * FROM bot_images');
  assert.deepEqual([r.src_key, r.key, r.has_newer_source], [k, null, 1]);
  assert.equal(env.MEDIA.m.has(k), true);
}));

test('published post with a live image keeps it; new image only in src_key', quiet(async () => {
  const env = mkEnv();
  const posts = { 'a-one': post('a-one') };
  const b1 = png(10), b2 = png(30);
  await runIngest(env, 1000, { fetch: feed({ entries: ent('a-one'), posts, images: { 'a-one': b1 } }) });
  env.DB.raw.exec(`UPDATE bot_posts SET status='published', first_published_at=5; UPDATE bot_images SET status='published'`);
  const live = q(env, 'SELECT key FROM bot_images')[0].key;
  posts['a-one'] = post('a-one', { title: 'New' });
  await runIngest(env, 2000, { fetch: feed({ entries: ent('a-one'), posts, images: { 'a-one': b2 } }) });
  const [r] = q(env, 'SELECT * FROM bot_images');
  assert.equal(r.key, live);
  assert.equal(r.src_key, await keyOf('id-a-one', b2));
  assert.equal(r.has_newer_source, 1);
  assert.equal(env.MEDIA.m.has(live), true); // nothing deleted
}));

test('R2 put fails: no D1 reference, failure recorded, other posts continue', quiet(async () => {
  const env = mkEnv();
  const put = env.MEDIA.put;
  env.MEDIA.put = async (k, ...r) => { if (k.includes('/')) { if (env.fail) throw new Error('boom'); } return put(k, ...r); };
  env.fail = true;
  const posts = { 'a-one': post('a-one'), 'b-two': post('b-two', { image: null }) };
  const r = await runIngest(env, 1000, { fetch: feed({ entries: ent('a-one', 'b-two'), posts, images: { 'a-one': png(5) } }) });
  assert.equal(r.failed, 1); assert.equal(r.inserted, 1);
  assert.equal(q(env, 'SELECT * FROM bot_images').length, 0);
  assert.deepEqual(q(env, 'SELECT molbot_id FROM bot_posts').map(x => x.molbot_id), ['id-b-two']);
  assert.deepEqual(q(env, 'SELECT src_slug, fail_count FROM bot_failures').map(x => [x.src_slug, x.fail_count]), [['a-one', 1]]);
}));

test('failed, empty or wrong-site listing: no R2 put at all', quiet(async () => {
  for (const mk of [() => feed({ entries: ent('a-one'), indexStatus: 500 }), () => feed({ entries: [] }),
    () => { const f = feed({ entries: ent('a-one'), posts: { 'a-one': post('a-one') }, images: { 'a-one': png(5) } });
      return async (u, i) => { const r = await f(u, i); return String(u).endsWith('index.json') ? new Response(JSON.stringify({ schema_version: 1, site: 'other.example', entries: ent('a-one') })) : r; }; }]) {
    const env = mkEnv(); const puts = countingR2(env);
    await runIngest(env, 1000, { fetch: mk() });
    assert.equal(puts.length, 0);
    assert.equal(q(env, 'SELECT * FROM bot_images').length, 0);
  }
  // the hook itself refuses without a complete listing
  const env = mkEnv(); const puts = countingR2(env);
  assert.equal(await storeImage(env, { molbot_id: 'x', image: { path: 'images/a.png' }, feedOpts: { fetch: async () => new Response(png(3)) } }), null);
  assert.equal(puts.length, 0);
}));

test('non-PNG and oversize images are skipped, post still ingested, no put', quiet(async () => {
  const env = mkEnv(); const puts = countingR2(env);
  const posts = { 'a-one': post('a-one'), 'b-two': post('b-two') };
  await runIngest(env, 1000, { fetch: feed({ entries: ent('a-one', 'b-two'), posts, images: { 'a-one': new Uint8Array(50).fill(1), 'b-two': png(524288) } }) });
  assert.equal(puts.length, 0);
  const rows = q(env, 'SELECT * FROM bot_images ORDER BY molbot_id');
  assert.deepEqual(rows.map(r => [r.skip_reason, r.src_key, r.key]), [['not_png', null, null], ['too_large', null, null]]);
  assert.equal(q(env, 'SELECT * FROM bot_posts').length, 2);
}));
