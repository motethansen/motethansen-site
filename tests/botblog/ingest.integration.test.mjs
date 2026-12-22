// Integration tests for runIngest over the S-5 fixture feed (tests/fixtures/site-feed), with node:sqlite as D1 and an in-memory R2.
// docs/bot-blog.md and migrations 0004 and 0005 win over the brief: bot_failures holds src_slug, fail_count, last_checked_at, source_hash and
// last_error, so a post that fails validation is recorded with its reason and retried only when its content changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runIngest } from '../../src/botblog/ingest.js';
import { ENV_NAMES, MAX_POSTS_PER_RUN } from '../../src/botblog/feed.js';
import { route } from '../../workers/articles/src/index.js';
import { makeD1, makeR2 } from '../helpers.mjs';

const FX = new URL('../fixtures/site-feed/', import.meta.url);
const fx = p => readFileSync(new URL(p, FX));
const fxJson = p => JSON.parse(fx(p).toString('utf8'));
const CENTRAL = 'central-bank-tour-example';
const PNG_BYTES = new Uint8Array(fx(`images/${CENTRAL}.png`));

const feedEnv = () => Object.fromEntries(ENV_NAMES.map(n => [n, n === 'MOLBOT_S3_ENDPOINT' ? 'https://s3.test' : 'x-' + n]));
const mkEnv = () => ({ DB: makeD1(), MEDIA: makeR2(), ...feedEnv() });
const q = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a);
const spyPuts = env => { const puts = []; const put = env.MEDIA.put; env.MEDIA.put = async (k, ...r) => { puts.push(k); return put(k, ...r); }; return puts; };

// Samples built from the fixtures: the real example post (with its PNG), the synthetic valid posts under their own ids and slugs,
// and an image-less variant. withImage posts all point at a fixture PNG.
const sample = (slug, id, base = 'posts/synthetic-valid-approved.json', extra = {}) => ({ ...fxJson(base), id, slug, ...extra });
const withImg = (slug, id) => sample(slug, id, 'posts/synthetic-valid-draft.json', { image: { path: `images/${slug}.png`, alt: 'Synthetic image' } });
const samples = () => ({
  [CENTRAL]: fxJson(`posts/${CENTRAL}.json`),
  'synthetic-draft-one': sample('synthetic-draft-one', 'syn-draft-1', 'posts/synthetic-valid-draft.json'),
  'synthetic-approved-two': sample('synthetic-approved-two', 'syn-approved-2'),
  'synthetic-image-three': withImg('synthetic-image-three', 'syn-image-3'),
});
const imagesFor = posts => Object.fromEntries(Object.values(posts).filter(p => p.image).map(p => [p.image.path, PNG_BYTES]));
const ent = posts => Object.keys(posts).map(slug => ({ slug, title: 'T ' + slug }));

// A fake feed. posts: slug -> object | status number. images: path -> bytes. index: override of the listing document.
const feed = ({ posts, images = imagesFor(posts), entries = ent(posts), index, indexStatus = 200 }) => {
  const f = async url => {
    url = String(url);
    if (url.endsWith('/index.json')) {
      return indexStatus === 200 ? new Response(JSON.stringify(index ?? { schema_version: 1, entries }), { status: 200 }) : new Response('', { status: indexStatus });
    }
    const m = /posts\/(.+)\.json$/.exec(url);
    if (m) { const p = posts[m[1]]; return p === undefined || typeof p === 'number' ? new Response('', { status: p || 404 }) : new Response(JSON.stringify(p), { status: 200 }); }
    const im = /(images\/.+\.png)$/.exec(url);
    const b = im && images[im[1]];
    return b ? new Response(b, { status: 200 }) : new Response('', { status: 404 });
  };
  return f;
};

const logs = async fn => { // run fn with console captured
  const out = { log: [], warn: [] }; const l = console.log, w = console.warn;
  console.log = (...a) => out.log.push(a.join(' ')); console.warn = (...a) => out.warn.push(a.join(' '));
  try { out.result = await fn(); } finally { console.log = l; console.warn = w; }
  return out;
};
const run = (env, now, opts) => logs(() => runIngest(env, now, opts));
const state = env => ({
  posts: q(env, 'SELECT * FROM bot_posts ORDER BY molbot_id'), images: q(env, 'SELECT * FROM bot_images ORDER BY molbot_id'),
  failures: q(env, 'SELECT * FROM bot_failures ORDER BY src_slug'), r2: [...env.MEDIA.m.keys()].sort(),
});
const get = (env, path, host = 'motethansen.com') => route(new Request(`https://${host}${path}`), env);

test('1. first run inserts every valid sample as a draft, stores images under bot-images/, nothing is public', async () => {
  const env = mkEnv(); const puts = spyPuts(env);
  const posts = samples();
  const { result } = await run(env, 1000, { fetch: feed({ posts }) });
  assert.equal(result.inserted, 4);
  const rows = q(env, 'SELECT molbot_id, src_slug, status, first_published_at FROM bot_posts');
  assert.deepEqual(rows.map(r => r.src_slug).sort(), Object.keys(posts).sort());
  assert.ok(rows.every(r => r.status === 'draft' && r.first_published_at === null));
  const imgRows = q(env, 'SELECT * FROM bot_images ORDER BY molbot_id');
  assert.equal(imgRows.length, 2); // central-bank and synthetic-image-three
  assert.ok(imgRows.every(r => r.status === 'draft' && /^bot-images\/[0-9a-f]{16}\/[0-9a-f]{64}\.png$/.test(r.key)));
  assert.equal(puts.length, 2);
  assert.ok(puts.every(k => k.startsWith('bot-images/') && env.MEDIA.m.has(k)));
  assert.equal(env.MEDIA.m.size, 2);
  // nothing is visible: no /blog page, no image through the media route, no article row
  const list = await get(env, '/blog'); // the list is served and empty: no draft appears
  assert.equal(list.status, 200);
  const text = await list.text();
  for (const s of Object.keys(posts)) assert.ok(!text.includes(`/blog/${s}`), s);
  for (const p of [`/blog/${CENTRAL}`, `/blog/_img/${imgRows[0].key}`, '/blog/_img/' + imgRows[0].key.slice('bot-images/'.length), `/${imgRows[0].key}`,
    `/media/${imgRows[0].key}`, `/writing/${CENTRAL}`]) {
    assert.equal((await get(env, p)).status, 404, p);
  }
  assert.equal(q(env, "SELECT COUNT(*) AS n FROM bot_posts WHERE status <> 'draft'")[0].n, 0);
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM articles')[0].n, 0);
});

test('2a. invalid items are recorded in bot_failures (errors in the log), skipped, and do not stall the queue past the per-run cap', async () => {
  const env = mkEnv();
  const bad = Array.from({ length: MAX_POSTS_PER_RUN + 3 }, (_, i) => [`bad-${String(i).padStart(2, '0')}`, sample(`bad-${String(i).padStart(2, '0')}`, `bad-id-${i}`, 'posts/synthetic-invalid-missing-title.json')]);
  const good = samples();
  const posts = { ...Object.fromEntries(bad), ...good }; // failing items first in the index, valid ones behind them
  const f = feed({ posts });
  const first = await run(env, 1000, { fetch: f });
  assert.equal(first.result.picked, MAX_POSTS_PER_RUN);
  assert.equal(first.result.failed, MAX_POSTS_PER_RUN);
  assert.equal(first.result.inserted, 0);
  assert.ok(first.warn.some(l => /bad-00 invalid: .+/.test(l)), first.warn.join('\n')); // validator errors are logged
  assert.deepEqual(q(env, 'SELECT src_slug, fail_count, last_checked_at FROM bot_failures').map(r => [r.fail_count, r.last_checked_at]),
    Array(MAX_POSTS_PER_RUN).fill([1, 1000]));
  // the failing items go to the back: within three runs every valid item is in, and no failing item is picked twice before the others were tried
  for (let n = 2; n <= 4; n++) await run(env, 1000 * n, { fetch: f });
  assert.deepEqual(q(env, 'SELECT src_slug FROM bot_posts ORDER BY src_slug').map(r => r.src_slug), Object.keys(good).sort());
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_failures')[0].n, bad.length);
});

test('2b. a failing item is retried and cleared once its source is fixed; unchanged failures stay recorded and change no post', async () => {
  const env = mkEnv();
  const posts = { 'bad-one': sample('bad-one', 'bad-id-1', 'posts/synthetic-invalid-missing-title.json'), ...samples() };
  const f = feed({ posts });
  await run(env, 1000, { fetch: f });
  assert.deepEqual(q(env, 'SELECT src_slug, fail_count FROM bot_failures').map(r => [r.src_slug, r.fail_count]), [['bad-one', 1]]);
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_posts WHERE src_slug = ?1', 'bad-one')[0].n, 0);
  const rec = q(env, 'SELECT * FROM bot_failures')[0];
  assert.match(rec.source_hash, /^[0-9a-f]{64}$/); assert.match(rec.last_error, /^MISSING_TITLE/);
  await run(env, 2000, { fetch: f }); // same source: skipped, no new failed attempt, only last_checked_at moves, still no post
  assert.deepEqual(q(env, 'SELECT fail_count, last_checked_at, source_hash, last_error FROM bot_failures').map(r => ({ ...r })),
    [{ fail_count: 1, last_checked_at: 2000, source_hash: rec.source_hash, last_error: rec.last_error }]);
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_posts WHERE src_slug = ?1', 'bad-one')[0].n, 0);
  posts['bad-one'] = sample('bad-one', 'bad-id-1'); // source changed (hash changes) and now valid
  await run(env, 3000, { fetch: feed({ posts }) });
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_failures')[0].n, 0);
  assert.equal(q(env, "SELECT status FROM bot_posts WHERE src_slug = 'bad-one'")[0].status, 'draft');
});

test('3. a second run with the same feed changes no post or image row and writes no R2 object', async () => {
  const env = mkEnv(); const posts = samples(); const f = feed({ posts });
  await run(env, 1000, { fetch: f });
  const before = state(env); const puts = spyPuts(env);
  const { result } = await run(env, 2000, { fetch: f });
  assert.equal(result.unchanged, 4);
  assert.equal(puts.length, 0);
  const after = state(env);
  assert.deepEqual(after.images, before.images);
  assert.deepEqual(after.r2, before.r2);
  const strip = rs => rs.map(({ last_checked_at, ...r }) => r); // only last_checked_at may move
  assert.deepEqual(strip(after.posts), strip(before.posts));
});

test('4. an unedited draft whose source changed is refreshed (and an edited one keeps the owner text)', async () => {
  const env = mkEnv(); const posts = samples();
  await run(env, 1000, { fetch: feed({ posts }) });
  env.DB.raw.exec(`UPDATE bot_posts SET owner_edited_at = 5, title = 'Mine' WHERE src_slug = 'synthetic-approved-two'`);
  posts['synthetic-draft-one'] = { ...posts['synthetic-draft-one'], title: 'Changed title', body_markdown: 'Changed body text' };
  posts['synthetic-approved-two'] = { ...posts['synthetic-approved-two'], title: 'Source moved on' };
  const { result } = await run(env, 2000, { fetch: feed({ posts }) });
  assert.equal(result.updated, 2);
  const one = q(env, "SELECT * FROM bot_posts WHERE src_slug = 'synthetic-draft-one'")[0];
  assert.deepEqual([one.title, one.body_md, one.src_title, one.has_newer_source, one.version], ['Changed title', 'Changed body text', 'Changed title', 0, 2]);
  const two = q(env, "SELECT * FROM bot_posts WHERE src_slug = 'synthetic-approved-two'")[0];
  assert.deepEqual([two.title, two.src_title, two.has_newer_source], ['Mine', 'Source moved on', 1]);
});

test('5. two overlapping runs create no duplicates', async () => {
  const env = mkEnv(); const posts = samples(); const f = feed({ posts });
  await logs(() => Promise.all([runIngest(env, 1000, { fetch: f }), runIngest(env, 1000, { fetch: f })]));
  const rows = q(env, 'SELECT molbot_id, slug FROM bot_posts');
  assert.equal(rows.length, 4);
  assert.equal(new Set(rows.map(r => r.molbot_id)).size, 4);
  assert.equal(new Set(rows.map(r => r.slug)).size, 4);
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_images')[0].n, 2);
  assert.equal(env.MEDIA.m.size, 2);
  await run(env, 2000, { fetch: f }); // and a later run settles with nothing to do
  assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_posts')[0].n, 4);
});

test('6. not configured: exits cleanly with exactly one log line and touches nothing', async () => {
  let fetched = 0;
  for (const env of [{ DB: makeD1(), MEDIA: makeR2() }, { ...mkEnv(), MOLBOT_S3_ENDPOINT: '' }]) {
    const out = await run(env, 1000, { fetch: async () => { fetched++; return new Response(''); } });
    assert.equal(out.result.skipped, 'not_configured');
    assert.equal(out.log.length + out.warn.length, 1);
    assert.equal(env.MEDIA.m.size, 0);
    assert.equal(q(env, 'SELECT COUNT(*) AS n FROM bot_posts')[0].n, 0);
  }
  assert.equal(fetched, 0);
});

// 7: a bad listing after a good first run (one published post) changes no row and no R2 object, and unpublishes nothing.
const bad = {
  'failed listing': { indexStatus: 500 },
  'truncated listing': { index: '{"schema_version":1,"entries":[{"slug":"synthetic-dr' },
  'empty listing': { index: { schema_version: 1, entries: [] } },
  'wrong-site listing': { index: { schema_version: 1, site: 'other.example', entries: [] } },
};
for (const [name, mod] of Object.entries(bad)) {
  test(`7. ${name}: no row and no R2 object changes, published posts stay published`, async () => {
    const env = mkEnv(); const posts = samples();
    await run(env, 1000, { fetch: feed({ posts }) });
    env.DB.raw.exec(`UPDATE bot_posts SET status = 'published', first_published_at = 5 WHERE src_slug = '${CENTRAL}';
      UPDATE bot_images SET status = 'published' WHERE molbot_id = 'example-1'`);
    const before = state(env); const puts = spyPuts(env);
    const wrong = name === 'wrong-site listing' ? { index: { schema_version: 1, site: 'other.example', entries: ent(posts) } } : null;
    const opts = wrong || mod;
    const index = typeof opts.index === 'string' ? undefined : opts.index;
    let f = feed({ posts, ...opts, index });
    if (typeof opts.index === 'string') { const g = f; f = async u => (String(u).endsWith('/index.json') ? new Response(opts.index, { status: 200 }) : g(u)); }
    const out = await run(env, 5000, { fetch: f });
    assert.match(String(out.result.skipped), /^listing_/);
    assert.deepEqual(state(env), before);
    assert.equal(puts.length, 0);
    assert.equal(q(env, `SELECT status FROM bot_posts WHERE src_slug = '${CENTRAL}'`)[0].status, 'published');
  });
}
