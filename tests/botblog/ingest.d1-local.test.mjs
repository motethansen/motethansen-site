// MH-038 S-6: runIngest against REAL local D1 and R2 (workerd/Miniflare through wrangler's getPlatformProxy), not node:sqlite and an in-memory fake.
// Migrations are applied with `wrangler d1 migrations apply --local --persist-to <tmp>`; the proxy reads the same directory.
// Local only: no network, no Cloudflare login. Skips (with the reason) when wrangler cannot be found or started.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { runIngest } from '../../src/botblog/ingest.js';
import { ENV_NAMES } from '../../src/botblog/feed.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const WORKER_DIR = join(ROOT, 'workers', 'articles');
const FX = new URL('../fixtures/site-feed/', import.meta.url);
const fxJson = p => JSON.parse(readFileSync(new URL(p, FX), 'utf8'));
const PNG = new Uint8Array(readFileSync(new URL('images/central-bank-tour-example.png', FX)));
const ENVV = { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false', CLOUDFLARE_API_TOKEN: '', CLOUDFLARE_ACCOUNT_ID: '' };

let tmp, proxy, skipReason = null, DB, MEDIA;

const wranglerDir = () => { // the wrangler package behind the `wrangler` command on PATH
  const bin = execFileSync('sh', ['-c', 'command -v wrangler'], { encoding: 'utf8', env: ENVV }).trim();
  let d = dirname(realpathSync(bin));
  while (d !== dirname(d)) { try { if (JSON.parse(readFileSync(join(d, 'package.json'), 'utf8')).name === 'wrangler') return d; } catch {} d = dirname(d); }
  throw new Error('wrangler package not found');
};

before(async () => {
  try {
    tmp = mkdtempSync(join(tmpdir(), 'ingest-d1-local-'));
    execFileSync('wrangler', ['d1', 'migrations', 'apply', 'motethansen-articles', '--local', '--persist-to', tmp],
      { cwd: WORKER_DIR, env: ENVV, stdio: ['ignore', 'pipe', 'pipe'], timeout: 90000 });
    const dir = wranglerDir();
    const { getPlatformProxy } = await import(pathToFileURL(join(dir, 'wrangler-dist', 'cli.js')).href);
    proxy = await getPlatformProxy({ configPath: join(WORKER_DIR, 'wrangler.toml'), persist: { path: join(tmp, 'v3') } }); // wrangler d1 writes <dir>/v3/d1; the proxy takes the v3 directory itself;
    DB = proxy.env.DB; MEDIA = proxy.env.MEDIA;
    assert.ok(DB && MEDIA, 'DB and MEDIA bindings');
  } catch (e) {
    skipReason = `local wrangler D1/R2 unavailable: ${String(e && e.message).split('\n')[0]}`;
  }
});
after(async () => { try { await proxy?.dispose(); } catch {} if (tmp) rmSync(tmp, { recursive: true, force: true }); });

const reset = async () => {
  await DB.batch(['bot_images', 'bot_failures', 'bot_posts'].map(t => DB.prepare(`DELETE FROM ${t}`)));
  for (let l = await MEDIA.list(); l.objects.length; l = await MEDIA.list()) await MEDIA.delete(l.objects.map(o => o.key));
};
beforeEach(async () => { if (!skipReason) await reset(); });
const t = (name, fn) => test(name, async c => { if (skipReason) return c.skip(skipReason); return fn(c); });

const mkEnv = (db = DB) => ({ DB: db, MEDIA, ...Object.fromEntries(ENV_NAMES.map(n => [n, n.endsWith('ENDPOINT') ? 'https://s3.test' : 'x'])) });
const good = (slug, id, extra = {}) => ({ ...fxJson('posts/synthetic-valid-draft.json'), id, slug, ...extra });
const withImg = (slug, id, extra = {}) => good(slug, id, { image: { path: `images/${slug}.png`, alt: 'Synthetic image' }, ...extra });
const mkFeed = posts => async url => {
  url = String(url);
  if (url.endsWith('/index.json')) return new Response(JSON.stringify({ schema_version: 1, entries: Object.keys(posts).map(slug => ({ slug, title: slug })) }));
  const m = /posts\/(.+)\.json$/.exec(url);
  if (m) return posts[m[1]] ? new Response(JSON.stringify(posts[m[1]])) : new Response('', { status: 404 });
  return /images\/.+\.png$/.test(url) ? new Response(PNG) : new Response('', { status: 404 });
};
const mute = { n: 0, log: console.log, warn: console.warn }; // counted, so overlapping runs restore the console only once
const run = async (env, now, posts) => {
  if (!mute.n++) { console.log = () => {}; console.warn = () => {}; }
  try { return await runIngest(env, now, { fetch: mkFeed(posts) }); } finally { if (!--mute.n) { console.log = mute.log; console.warn = mute.warn; } }
};
const rows = async sql => (await DB.prepare(sql).all()).results;
const keys = async () => (await MEDIA.list()).objects.map(o => o.key).sort();
const spyPuts = env => { const puts = []; const put = MEDIA.put.bind(MEDIA); env.MEDIA = { put: (k, ...r) => { puts.push(k); return put(k, ...r); }, get: k => MEDIA.get(k) }; return puts; };

t('1. first run inserts drafts and stores images under bot-images/ in the real R2', async () => {
  const posts = { a: good('a', 'id-a'), b: withImg('b', 'id-b'), c: withImg('c', 'id-c') };
  const out = await run(mkEnv(), 1000, posts);
  assert.equal(out.inserted, 3);
  const ps = await rows('SELECT src_slug, status, version, first_published_at FROM bot_posts ORDER BY src_slug');
  assert.deepEqual(ps.map(p => [p.src_slug, p.status, p.version, p.first_published_at]), [['a', 'draft', 1, null], ['b', 'draft', 1, null], ['c', 'draft', 1, null]]);
  const imgs = await rows('SELECT molbot_id, key, src_key FROM bot_images ORDER BY molbot_id');
  assert.equal(imgs.length, 2);
  const ks = await keys();
  assert.equal(ks.length, 2);
  assert.ok(ks.every(k => /^bot-images\/[0-9a-f]{16}\/[0-9a-f]{64}\.png$/.test(k)));
  assert.deepEqual(imgs.map(i => i.key).sort(), ks);
  const o = await MEDIA.get(ks[0]);
  assert.equal(o.httpMetadata.contentType, 'image/png');
  assert.deepEqual(new Uint8Array(await o.arrayBuffer()), PNG);
});

t('2. a second run with the same feed writes no R2 object and changes no post row except last_checked_at', async () => {
  const posts = { a: good('a', 'id-a'), b: withImg('b', 'id-b') };
  await run(mkEnv(), 1000, posts);
  const before = await rows('SELECT * FROM bot_posts ORDER BY molbot_id'); const imgBefore = await rows('SELECT * FROM bot_images'); const kb = await keys();
  const env = mkEnv(); const puts = spyPuts(env);
  const out = await run(env, 2000, posts);
  assert.equal(out.unchanged, 2); assert.equal(out.raced, 0);
  assert.equal(puts.length, 0);
  assert.deepEqual(await keys(), kb);
  assert.deepEqual(await rows('SELECT * FROM bot_images'), imgBefore);
  const after = await rows('SELECT * FROM bot_posts ORDER BY molbot_id');
  assert.ok(after.every(r => r.last_checked_at === 2000));
  const strip = rs => rs.map(({ last_checked_at, ...r }) => r);
  assert.deepEqual(strip(after), strip(before));
});

// An owner save lands after the cron read the rows and before its first batch.
const ownerBeforeBatch = (sql) => {
  let fired = false;
  const fire = async () => { if (!fired) { fired = true; await DB.exec(sql); } };
  const db = { // fires on the first write, whether it is a db.batch or a single statement's run(); the bound statements are plain wrappers
    prepare: sql => ({ all: () => DB.prepare(sql).all(), first: () => DB.prepare(sql).first(), bind: (...a) => { const b = DB.prepare(sql).bind(...a);
      return { real: b, run: async () => { await fire(); return b.run(); }, all: () => b.all(), first: () => b.first() }; } }),
    batch: async st => { await fire(); return DB.batch(st.map(x => x.real || x)); } };
  return { db, fired: () => fired };
};

t('3a. owner wins: an owner UPDATE bumping version before the cron post write makes the conditional upsert change 0 rows', async () => {
  const posts = { b: withImg('b', 'id-b') };
  await run(mkEnv(), 1000, posts);
  const keyBefore = (await rows('SELECT key, src_key FROM bot_images'))[0];
  posts.b = withImg('b', 'id-b', { title: 'Source moved on', body_markdown: 'New source body text' });
  const { db, fired } = ownerBeforeBatch(`UPDATE bot_posts SET title = 'Owner title', owner_edited_at = 7, version = version + 1 WHERE molbot_id = 'id-b'`);
  const out = await run(mkEnv(db), 2000, posts);
  assert.ok(fired());
  assert.equal(out.raced, 1); assert.equal(out.updated, 0);
  const [p] = await rows('SELECT title, owner_edited_at, version, last_checked_at, has_newer_source FROM bot_posts');
  assert.deepEqual({ ...p }, { title: 'Owner title', owner_edited_at: 7, version: 2, last_checked_at: 1000, has_newer_source: 0 });
  assert.deepEqual({ ...(await rows('SELECT key, src_key FROM bot_images'))[0] }, { ...keyBefore }); // the image row was not touched either
});

t('3b. owner wins: unchanged-item bookkeeping after an owner save changes 0 rows and the owner data stays', async () => {
  const posts = { a: good('a', 'id-a') };
  await run(mkEnv(), 100, posts);
  const { db, fired } = ownerBeforeBatch(`UPDATE bot_posts SET title = 'Owner title', owner_edited_at = 7, status = 'published', version = version + 1 WHERE molbot_id = 'id-a'`);
  const out = await run(mkEnv(db), 200, posts);
  assert.ok(fired()); assert.ok(out.raced >= 1);
  const [a] = await rows('SELECT title, owner_edited_at, status, version, last_checked_at FROM bot_posts');
  assert.deepEqual({ ...a }, { title: 'Owner title', owner_edited_at: 7, status: 'published', version: 2, last_checked_at: 100 });
});

t('4. D1 meta.changes: conditional upsert with WHERE false is 0, true is 1; per statement after db.batch', async () => {
  await run(mkEnv(), 1000, { a: good('a', 'id-a') }); // bot_posts row id-a at version 1
  const COLS = ['molbot_id', 'src_schema_version', 'src_slug', 'src_title', 'src_summary', 'src_excerpt', 'src_body_md', 'src_citations', 'src_ai_label',
    'src_disclaimer', 'src_author_label', 'src_word_count', 'slug', 'title', 'summary', 'excerpt', 'body_md', 'citations', 'source_hash', 'created_at',
    'updated_at', 'last_checked_at'];
  const up = (expected, title) => DB.prepare(`INSERT INTO bot_posts (${COLS.join(', ')}) VALUES ('id-a', 1, 'a', 'x', 'x', 'x', 'x', '[]', 'x', 'x', 'x', 1, 'a', ?2, 'x', 'x', 'x', '[]', 'h', 1, 1, 1)
    ON CONFLICT(molbot_id) DO UPDATE SET title = excluded.title, version = bot_posts.version + 1 WHERE bot_posts.version = ?1`).bind(expected, title);
  const no = await up(99, 'never').run();
  assert.equal(no.meta.changes, 0);
  assert.notEqual((await rows('SELECT title FROM bot_posts'))[0].title, 'never');
  const yes = await up(1, 'changed').run();
  assert.equal(yes.meta.changes, 1);
  assert.deepEqual({ ...(await rows('SELECT title, version FROM bot_posts'))[0] }, { title: 'changed', version: 2 });
  // db.batch: meta.changes is reported per statement (0 for the false WHERE, 1 for the true one, 2 for a two-row update, 1 for INSERT ... SELECT ... ON CONFLICT)
  const ins = (n) => DB.prepare(`INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, src_sha256, key, content_type, status, has_newer_source, skip_reason, created_at, updated_at)
    SELECT 'id-a', 'p', ?1, 1, 's', ?1, 'image/png', p.status, 0, NULL, 1, 1 FROM bot_posts p WHERE p.molbot_id = 'id-a' AND p.version = 3
    ON CONFLICT(molbot_id) DO UPDATE SET src_key = excluded.src_key, key = excluded.src_key`).bind(n);
  const rs = await DB.batch([up(99, 'never'), up(2, 'again'), ins('bot-images/x/y.png'), ins('bot-images/x/z.png'),
    DB.prepare(`UPDATE bot_posts SET last_checked_at = 5 WHERE molbot_id = 'nope'`)]);
  assert.deepEqual(rs.map(r => r.meta.changes), [0, 1, 1, 1, 0]);
  assert.deepEqual({ ...(await rows('SELECT title, version FROM bot_posts'))[0] }, { title: 'again', version: 3 });
  assert.equal((await rows('SELECT src_key FROM bot_images'))[0].src_key, 'bot-images/x/z.png');
});

t('5. a JSON list bound as ONE parameter and expanded with json_each returns the right rows', async () => {
  await run(mkEnv(), 1000, { a: good('a', 'id-a'), b: good('b', 'id-b'), c: good('c', 'id-c') });
  const list = JSON.stringify(['b', 'c', 'zzz']);
  const r = await DB.prepare('SELECT src_slug FROM bot_posts WHERE src_slug IN (SELECT value FROM json_each(?1)) ORDER BY src_slug').bind(list).all();
  assert.deepEqual(r.results.map(x => x.src_slug), ['b', 'c']);
  const objs = JSON.stringify([{ id: 'id-a', v: 1 }, { id: 'id-b', v: 9 }]); // the object form the bookkeeping updates use
  const u = await DB.prepare(`UPDATE bot_posts SET last_checked_at = 77 WHERE EXISTS (SELECT 1 FROM json_each(?1) j
    WHERE json_extract(j.value, '$.id') = bot_posts.molbot_id AND json_extract(j.value, '$.v') = bot_posts.version)`).bind(objs).run();
  assert.equal(u.meta.changes, 1);
  assert.deepEqual((await rows('SELECT molbot_id FROM bot_posts WHERE last_checked_at = 77')).map(x => x.molbot_id), ['id-a']);
});

t('6. two overlapping runIngest calls create no duplicate rows', async () => {
  const posts = { a: good('a', 'id-a'), b: withImg('b', 'id-b'), c: good('c', 'id-c') };
  const [x, y] = await Promise.all([run(mkEnv(), 1000, posts), run(mkEnv(), 1001, posts)]);
  assert.equal((await rows('SELECT COUNT(*) AS n FROM bot_posts'))[0].n, 3);
  assert.equal((await rows('SELECT COUNT(DISTINCT molbot_id) AS n FROM bot_posts'))[0].n, 3);
  assert.equal((await rows('SELECT COUNT(*) AS n FROM bot_images'))[0].n, 1);
  assert.equal((await keys()).length, 1);
  assert.equal(x.inserted + y.inserted, 3, JSON.stringify([x, y]));
  assert.equal((await rows('SELECT COUNT(*) AS n FROM bot_failures'))[0].n, 0);
});
