// Edited, published and withdrawn posts through runIngest (docs/bot-blog.md sections 4 to 6), same fixtures and doubles as
// ingest.integration.test.mjs. The note and migration 0004 win over the brief: bot_failures has only src_slug, fail_count and
// last_checked_at; "the live page" checks go through the Worker's /blog handler: a published post is 200 without the snapshot-only image, a draft is 404.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runIngest } from '../../src/botblog/ingest.js';
import { ENV_NAMES } from '../../src/botblog/feed.js';
import { route } from '../../workers/articles/src/index.js';
import { makeD1, makeR2 } from '../helpers.mjs';

const FX = new URL('../fixtures/site-feed/', import.meta.url);
const fx = p => readFileSync(new URL(p, FX));
const fxJson = p => JSON.parse(fx(p).toString('utf8'));
const CENTRAL = 'central-bank-tour-example';
const PNG_BYTES = new Uint8Array(fx(`images/${CENTRAL}.png`));
const PNG_V2 = new Uint8Array([...PNG_BYTES, 0, 1, 2, 3]); // still a PNG (signature), different sha256

const feedEnv = () => Object.fromEntries(ENV_NAMES.map(n => [n, n === 'MOLBOT_S3_ENDPOINT' ? 'https://s3.test' : 'x-' + n]));
const mkEnv = () => ({ DB: makeD1(), MEDIA: makeR2(), ...feedEnv() });
const q = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const one = (env, slug) => q(env, 'SELECT * FROM bot_posts WHERE src_slug = ?1', slug)[0];
const sha = async s => [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)))].map(b => b.toString(16).padStart(2, '0')).join('');

const sample = (slug, id, base = 'posts/synthetic-valid-approved.json', extra = {}) => ({ ...fxJson(base), id, slug, ...extra });
const withImg = (slug, id) => sample(slug, id, 'posts/synthetic-valid-draft.json', { image: { path: `images/${slug}.png`, alt: 'Synthetic image' } });
const samples = () => ({
  [CENTRAL]: fxJson(`posts/${CENTRAL}.json`),
  'synthetic-draft-one': sample('synthetic-draft-one', 'syn-draft-1', 'posts/synthetic-valid-draft.json'),
  'synthetic-approved-two': sample('synthetic-approved-two', 'syn-approved-2'),
  'synthetic-image-three': withImg('synthetic-image-three', 'syn-image-3'),
});
const imagesFor = (posts, bytes = PNG_BYTES) => Object.fromEntries(Object.values(posts).filter(p => p.image).map(p => [p.image.path, bytes]));
const ent = (posts, skip = []) => Object.keys(posts).filter(s => !skip.includes(s)).map(slug => ({ slug, title: 'T ' + slug }));
const feed = ({ posts, images = imagesFor(posts), entries = ent(posts) }) => async url => {
  url = String(url);
  if (url.endsWith('/index.json')) return new Response(JSON.stringify({ schema_version: 1, entries }), { status: 200 });
  const m = /posts\/(.+)\.json$/.exec(url);
  if (m) { const p = posts[m[1]]; return p === undefined ? new Response('', { status: 404 }) : new Response(JSON.stringify(p), { status: 200 }); }
  const im = /(images\/.+\.png)$/.exec(url);
  const b = im && images[im[1]];
  return b ? new Response(b, { status: 200 }) : new Response('', { status: 404 });
};
const logs = async fn => {
  const out = { log: [], warn: [] }; const l = console.log, w = console.warn;
  console.log = (...a) => out.log.push(a.join(' ')); console.warn = (...a) => out.warn.push(a.join(' '));
  try { out.result = await fn(); } finally { console.log = l; console.warn = w; }
  return out;
};
const run = (env, now, opts) => logs(() => runIngest(env, now, opts));
const get = (env, path) => route(new Request(`https://motethansen.com${path}`), env);
const publish = (env, slug) => env.DB.raw.exec(`UPDATE bot_posts SET status = 'published', first_published_at = 5, published_at = 5 WHERE src_slug = '${slug}';
  UPDATE bot_images SET status = 'published' WHERE molbot_id = (SELECT molbot_id FROM bot_posts WHERE src_slug = '${slug}')`);
const edit = (env, slug, title = 'Mine') => env.DB.raw.exec(`UPDATE bot_posts SET owner_edited_at = 5, title = '${title}', version = version + 1 WHERE src_slug = '${slug}'`);
const OWNER = ['slug', 'title', 'summary', 'excerpt', 'body_md', 'citations', 'image_alt', 'status', 'owner_edited_at', 'first_published_at', 'published_at'];
const pick = (row, cols) => Object.fromEntries(cols.map(c => [c, row[c]]));

test('1. changed feed item: owner fields and live image stay byte-identical for an edited draft and a published post', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  edit(env, 'synthetic-image-three'); // edited draft with an image
  publish(env, CENTRAL); // published post with an image
  const slugs = ['synthetic-image-three', CENTRAL];
  const before = Object.fromEntries(slugs.map(s => [s, { post: one(env, s), img: q(env, 'SELECT * FROM bot_images WHERE molbot_id = ?1', one(env, s).molbot_id)[0] }]));
  const bytesBefore = Object.fromEntries(slugs.map(s => [s, env.MEDIA.m.get(before[s].img.key).bytes]));
  for (const s of slugs) posts[s] = { ...posts[s], title: 'New source title', body_markdown: 'New source body', image: { ...posts[s].image, alt: 'New alt' } };
  const images = Object.fromEntries(slugs.map(s => [posts[s].image.path, PNG_V2]));
  const { result } = await run(env, 2000, { fetch: feed({ posts, images }) });
  assert.equal(result.updated, 2);
  for (const s of slugs) {
    const post = one(env, s); const img = q(env, 'SELECT * FROM bot_images WHERE molbot_id = ?1', post.molbot_id)[0];
    assert.deepEqual(pick(post, OWNER), pick(before[s].post, OWNER), s); // owner fields untouched
    assert.equal(post.src_title, 'New source title'); assert.equal(post.src_body_md, 'New source body'); assert.equal(post.src_image_alt, 'New alt');
    assert.equal(post.has_newer_source, 1);
    assert.equal(img.key, before[s].img.key); // the served image is unchanged
    assert.deepEqual(env.MEDIA.m.get(img.key).bytes, bytesBefore[s]);
    assert.notEqual(img.src_key, before[s].img.src_key); // the new image is only in the snapshot
    assert.ok(env.MEDIA.m.has(img.src_key)); assert.equal(img.has_newer_source, 1); assert.equal(img.status, post.status);
  }
});

test('2. an edited or published post that gains an image: R2 holds it, only the snapshot references it, the live page shows none', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  edit(env, 'synthetic-draft-one'); publish(env, 'synthetic-approved-two');
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_images WHERE molbot_id IN (\'syn-draft-1\', \'syn-approved-2\')')[0].n, 0);
  const slugs = ['synthetic-draft-one', 'synthetic-approved-two'];
  for (const s of slugs) posts[s] = { ...posts[s], image: { path: `images/${s}.png`, alt: 'Gained' } };
  const { result } = await run(env, 2000, { fetch: feed({ posts }) });
  assert.equal(result.updated, 2);
  for (const s of slugs) {
    const post = one(env, s); const img = q(env, 'SELECT * FROM bot_images WHERE molbot_id = ?1', post.molbot_id)[0];
    assert.match(img.src_key, /^bot-images\//); assert.ok(env.MEDIA.m.has(img.src_key));
    assert.equal(img.key, null); assert.equal(img.has_newer_source, 1); // referenced only from the snapshot
    assert.equal(post.image_alt, null); assert.equal(post.src_image_alt, 'Gained'); assert.equal(post.has_newer_source, 1);
    const res = await get(env, `/blog/${post.slug}`);
    if (post.status === 'published') { // the live page is served, and shows no image for a snapshot-only one
      assert.equal(res.status, 200, s);
      const text = await res.text();
      assert.doesNotMatch(text, /<img\b[^>]*(?:_img|bot-images)/, s); assert.ok(!text.includes('bot-images') && !text.includes(img.src_key.split('/').pop()), s);
    } else assert.equal(res.status, 404, s); // an edited draft is not public
    assert.equal((await get(env, '/blog/_img/' + img.src_key.slice('bot-images/'.length))).status, 404, s); // the snapshot-only image is not served
  }
});

test('3. the owner saving between the cron read and its write wins: the cron skips and never overwrites', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  const raw = env.DB; let fired = false;
  env.DB = { ...raw, prepare: sql => {
    const st = raw.prepare(sql);
    if (!/FROM bot_posts p LEFT JOIN bot_images/.test(sql)) return st;
    return { ...st, all: async () => { const r = await st.all(); if (!fired) { fired = true; edit(env, 'synthetic-draft-one', 'Owner save'); } return r; } };
  }, batch: raw.batch };
  posts['synthetic-draft-one'] = { ...posts['synthetic-draft-one'], title: 'Cron title' };
  const out = await run(env, 2000, { fetch: feed({ posts }) });
  assert.ok(fired);
  assert.equal(out.result.raced, 1);
  let row = one(env, 'synthetic-draft-one');
  assert.deepEqual([row.title, row.version, row.has_newer_source], ['Owner save', 2, 0]);
  assert.notEqual(row.src_title, 'Cron title'); // nothing of the cron write landed
  env.DB = raw; // next run: no race; the post is now edited, so only the snapshot moves
  const out2 = await run(env, 3000, { fetch: feed({ posts }) });
  assert.equal(out2.result.updated, 1);
  row = one(env, 'synthetic-draft-one');
  assert.deepEqual([row.title, row.src_title, row.has_newer_source], ['Owner save', 'Cron title', 1]);
});

test('4a. a published post missing from 3 complete listings in a row is unpublished, keeps edits, and is 404', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  edit(env, 'synthetic-approved-two'); publish(env, 'synthetic-approved-two');
  const gone = ['synthetic-approved-two'];
  assert.equal((await get(env, `/blog/${one(env, gone[0]).slug}`)).status, 200); // live before the withdrawal
  const f = feed({ posts, entries: ent(posts, gone) });
  for (const [n, expected] of [[2000, 'published'], [3000, 'published'], [4000, 'unpublished']]) {
    await run(env, n, { fetch: f });
    assert.equal(one(env, gone[0]).status, expected, `run ${n}`);
  }
  const row = one(env, gone[0]);
  assert.deepEqual([row.title, row.owner_edited_at, row.withdrawn_at, row.first_published_at], ['Mine', 5, 4000, 5]);
  assert.equal((await get(env, `/blog/${row.slug}`)).status, 404);
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM bot_posts WHERE status = 'published'")[0].n, 0);
});

test('4b. a withdrawn draft stays a draft and visible; a reappearing post is cleared and never republished', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  edit(env, 'synthetic-approved-two'); publish(env, 'synthetic-approved-two');
  const gone = ['synthetic-approved-two', 'synthetic-draft-one'];
  assert.equal((await get(env, `/blog/${one(env, 'synthetic-approved-two').slug}`)).status, 200);
  assert.equal((await get(env, `/blog/${one(env, 'synthetic-draft-one').slug}`)).status, 404); // a draft was never public
  const f = feed({ posts, entries: ent(posts, gone) });
  for (const n of [2000, 3000, 4000]) await run(env, n, { fetch: f });
  assert.deepEqual([one(env, 'synthetic-draft-one').status, one(env, 'synthetic-draft-one').withdrawn_at], ['draft', 4000]); // still in admin data
  assert.deepEqual([one(env, 'synthetic-approved-two').status, one(env, 'synthetic-approved-two').withdrawn_at], ['unpublished', 4000]);
  await run(env, 5000, { fetch: feed({ posts }) }); // both come back
  for (const [s, status] of [['synthetic-approved-two', 'unpublished'], ['synthetic-draft-one', 'draft']]) {
    const row = one(env, s);
    assert.deepEqual([row.status, row.withdrawn_at, row.missing_runs], [status, null, 0], s);
  }
  assert.equal((await get(env, `/blog/${one(env, 'synthetic-approved-two').slug}`)).status, 404);
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM bot_posts WHERE status = 'published'")[0].n, 0);
});

test('4c. guards: an incomplete listing or a run over the 25% share cap unpublishes nothing', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  for (const s of ['synthetic-approved-two', 'synthetic-draft-one']) publish(env, s);
  const f = feed({ posts, entries: ent(posts, ['synthetic-approved-two', 'synthetic-draft-one']) }); // 2 of 2 published are due: over the cap
  for (const n of [2000, 3000, 4000, 5000]) await run(env, n, { fetch: f });
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM bot_posts WHERE status = 'published'")[0].n, 2);
  const bad = async url => (String(url).endsWith('/index.json') ? new Response('', { status: 500 }) : f(url));
  for (const n of [6000, 7000, 8000]) await run(env, n, { fetch: bad });
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM bot_posts WHERE status = 'published'")[0].n, 2);
});

test('5a. a reserved slug is recorded as a failure and no row is made; the others are ingested', async () => {
  const env = mkEnv(); const posts = { page: sample('page', 'page-id'), ...samples() };
  const out = await run(env, 1000, { fetch: feed({ posts }) });
  assert.equal(out.result.inserted, 4); assert.equal(out.result.failed, 1);
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM bot_posts WHERE src_slug = 'page' OR slug = 'page'")[0].n, 0);
  assert.deepEqual(q(env, 'SELECT src_slug, fail_count FROM bot_failures').map(r => [r.src_slug, r.fail_count]), [['page', 1]]);
  assert.ok(out.warn.some(l => /page invalid: slug_reserved/.test(l)), out.warn.join('\n'));
  assert.equal(q(env, 'SELECT last_error FROM bot_failures')[0].last_error, 'slug_reserved');
});

test('5b. a new post whose slug another id holds is refused and recorded; the holder is untouched and the rest go on', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  env.DB.raw.exec(`UPDATE bot_posts SET slug = 'taken-slug', owner_edited_at = 5, version = version + 1 WHERE src_slug = 'synthetic-draft-one'`);
  const holder = one(env, 'synthetic-draft-one');
  posts['taken-slug'] = sample('taken-slug', 'newcomer-id');
  const { result } = await run(env, 2000, { fetch: feed({ posts }) });
  assert.equal(result.inserted, 0);
  assert.equal(env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM bot_posts WHERE molbot_id = 'newcomer-id'`).get().n, 0);
  assert.equal(env.DB.raw.prepare(`SELECT COUNT(*) AS n FROM bot_failures WHERE src_slug = 'taken-slug'`).get().n, 1);
  assert.deepEqual(pick(one(env, 'synthetic-draft-one'), ['slug', 'molbot_id', 'title']), pick(holder, ['slug', 'molbot_id', 'title']));
});

test('6a. a failed R2 put leaves no image reference and is recorded as a failure; other items go on', async () => {
  const env = mkEnv(); const posts = samples();
  const put = env.MEDIA.put; let n = 0;
  env.MEDIA.put = async (...a) => { if (n++ === 0) throw new Error('r2 down'); return put(...a); };
  const out = await run(env, 1000, { fetch: feed({ posts }) });
  assert.equal(out.result.inserted, 3); assert.equal(out.result.failed, 1);
  const fails = q(env, 'SELECT * FROM bot_failures');
  assert.equal(fails.length, 1); assert.equal(fails[0].fail_count, 1); assert.equal(fails[0].last_checked_at, 1000);
  assert.ok(['central-bank-tour-example', 'synthetic-image-three'].includes(fails[0].src_slug));
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_posts WHERE src_slug = ?1', fails[0].src_slug)[0].n, 0);
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_images')[0].n, 1); // the other image post got its row
  assert.equal(env.MEDIA.m.size, 1);
  assert.ok(out.warn.some(l => /r2 put failed: r2 down/.test(l)));
});

test('6b. a failed R2 put for an existing post keeps its image references and records the failure', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  edit(env, 'synthetic-image-three'); publish(env, CENTRAL);
  const imgs = () => q(env, 'SELECT * FROM bot_images ORDER BY molbot_id');
  const posts0 = q(env, 'SELECT * FROM bot_posts ORDER BY molbot_id'); const imgs0 = imgs();
  env.MEDIA.put = async () => { throw new Error('r2 down'); };
  for (const s of [CENTRAL, 'synthetic-image-three']) posts[s] = { ...posts[s], title: 'Changed ' + s };
  const out = await run(env, 2000, { fetch: feed({ posts, images: imagesFor(posts, PNG_V2) }) });
  assert.equal(out.result.failed, 2);
  assert.deepEqual(imgs(), imgs0);
  assert.deepEqual(q(env, 'SELECT * FROM bot_posts ORDER BY molbot_id').map(r => r.src_title), posts0.map(r => r.src_title)); // nothing written
  assert.deepEqual(q(env, 'SELECT src_slug, fail_count FROM bot_failures ORDER BY src_slug').map(r => r.fail_count), [1, 1]);
});
