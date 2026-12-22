// Independent acceptance tests for S-5 (MH-038 read-only feed client). Written from the criteria and the exported interface only.
// Fake values only; fetch is always a mock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { getIndex, getPost, getImage, ENV_NAMES, PREFIX } from '../src/botblog/feed.js';

const env = Object.fromEntries(ENV_NAMES.map((n) => [n, n.endsWith('ENDPOINT') ? 'https://s3.example.test' : 'fake-' + n.toLowerCase()]));
const mk = (...answers) => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET' });
    const a = answers.shift();
    if (!a) throw new Error('unexpected extra request');
    if (a instanceof Error) throw a;
    return new Response(a.body ?? '', { status: a.status ?? 200, headers: a.headers });
  };
  f.calls = calls;
  return f;
};
const good = JSON.stringify({ schema_version: 1, entries: [{ slug: 'a-post', title: 'A', approved_at: '2026-01-01T00:00:00Z' }] });

test('S5-AC1 env names are the five documented binding names; URL uses only env values and the motethansen.com prefix', async () => {
  assert.deepEqual([...ENV_NAMES].sort(), ['MOLBOT_S3_ACCESS_KEY_ID', 'MOLBOT_S3_BUCKET', 'MOLBOT_S3_ENDPOINT', 'MOLBOT_S3_REGION', 'MOLBOT_S3_SECRET_ACCESS_KEY']);
  assert.match(PREFIX, /motethansen\.com\/$/);
  const f = mk({ body: good });
  const r = await getIndex(env, { fetch: f });
  assert.equal(r.complete, true);
  assert.ok(f.calls[0].url.startsWith('https://s3.example.test/'));
  assert.ok(f.calls[0].url.includes('fake-molbot_s3_bucket'));
  assert.ok(f.calls[0].url.includes('/molbot/exports/sites/motethansen.com/index.json'));
});

test('S5-AC2 truncated/invalid body is {complete:false}, never partial', async () => {
  const r = await getIndex(env, { fetch: mk({ body: good.slice(0, 40) }) });
  assert.equal(r.complete, false);
  assert.equal(r.entries, undefined);
});

test('S5-AC2 network failure is {complete:false}', async () => {
  const r = await getIndex(env, { fetch: mk(new Error('boom')) });
  assert.equal(r.complete, false);
  assert.ok(r.error?.type);
});

test('S5-AC2 403, 500, 503 and clock-skew come back as distinct typed errors', async () => {
  const types = [];
  for (const a of [
    { status: 403, body: '<Error><Code>AccessDenied</Code></Error>' },
    { status: 500 }, { status: 503 },
    { status: 403, body: '<Error><Code>RequestTimeTooSkewed</Code></Error>' },
  ]) {
    const r = await getIndex(env, { fetch: mk(a) });
    assert.equal(r.complete, false);
    assert.equal(typeof r.error.type, 'string');
    types.push(r.error.type);
  }
  assert.equal(types[1], types[2]);
  assert.equal(new Set([types[0], types[1], types[3]]).size, 3, JSON.stringify(types));
});

test('S5-AC2 keys outside the prefix are never requested (path traversal / foreign keys rejected without a request)', async () => {
  const f = mk({ body: '{}' }, { body: '{}' }, { body: '{}' });
  for (const s of ['../other-site/x', 'a/b', '/abs']) assert.equal((await getPost(env, s, { fetch: f })).ok, false);
  for (const p of ['../x.png', '/images/x.png', 'other/x.png']) assert.equal((await getImage(env, p, { fetch: f })).ok, false);
  assert.equal(f.calls.length, 0);
  const g = mk({ body: JSON.stringify({ schema_version: 1, entries: [{ slug: 'ok', title: 'T' }] }) }, { body: '{"slug":"ok"}' });
  await getIndex(env, { fetch: g }); await getPost(env, 'ok', { fetch: g });
  for (const c of g.calls) assert.ok(c.url.includes('/' + PREFIX), c.url);
});

test('S5-AC3 wrong site -> typed error, complete:false, no extra request', async () => {
  const f = mk({ body: JSON.stringify({ schema_version: 1, site: 'vizneo.com', entries: [] }) });
  const r = await getIndex(env, { fetch: f });
  assert.equal(r.complete, false);
  assert.match(r.error.type, /wrong.?site/);
  assert.equal(f.calls.length, 1);
});

test('S5-AC4 only GET requests across every operation and failure', async () => {
  const f = mk({ body: good }, { status: 500 }, { body: '{"slug":"a-post"}' }, { status: 403 }, { body: 'x' }, { status: 404 });
  await getIndex(env, { fetch: f }); await getIndex(env, { fetch: f });
  await getPost(env, 'a-post', { fetch: f }); await getPost(env, 'a-post', { fetch: f });
  await getImage(env, 'images/a.png', { fetch: f }); await getImage(env, 'images/b.png', { fetch: f });
  assert.equal(f.calls.length, 6);
  for (const c of f.calls) assert.equal(c.method, 'GET');
});

test('S5-AC5 worst-case run (1 index + 8 posts + 8 images) stays within the 17 object-store requests of the note', async () => {
  const slugs = Array.from({ length: 8 }, (_, i) => 'post-' + (i + 1));
  const f = async (url, init) => {
    f.calls.push({ url: String(url), method: init.method });
    if (String(url).endsWith('index.json')) return new Response(JSON.stringify({ schema_version: 1, entries: slugs.map((s) => ({ slug: s, title: s })) }));
    if (String(url).endsWith('.json')) return new Response('{"slug":"x"}');
    return new Response(new Uint8Array([137, 80, 78, 71]));
  };
  f.calls = [];
  const idx = await getIndex(env, { fetch: f });
  for (const s of idx.entries) { await getPost(env, s.slug, { fetch: f }); await getImage(env, `images/${s.slug}.png`, { fetch: f }); }
  assert.equal(f.calls.length, 17);
  assert.ok(f.calls.length <= 17);
});

test('S5-AC6 missing config -> not configured, no network call', async () => {
  for (const e of [{}, undefined, { ...env, MOLBOT_S3_BUCKET: '' }, { ...env, MOLBOT_S3_SECRET_ACCESS_KEY: undefined }]) {
    const f = mk({ body: good });
    for (const r of [await getIndex(e, { fetch: f }), await getPost(e, 'a-post', { fetch: f }), await getImage(e, 'images/a.png', { fetch: f })]) {
      assert.match(r.error.type, /not.?configured/);
      assert.ok(r.complete === false || r.ok === false);
    }
    assert.equal(f.calls.length, 0);
  }
});
