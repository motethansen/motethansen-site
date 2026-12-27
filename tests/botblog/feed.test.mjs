import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { getIndex, getPost, getImage, planBudget, PREFIX, IMAGE_CAP_BYTES, MAX_OBJECT_STORE_REQUESTS, ENV_NAMES } from '../../src/botblog/feed.js';
import { signGet } from '../../src/botblog/sigv4.js';

// Fake values only. No live network: fetch is always a hand-written mock.
const env = Object.fromEntries(ENV_NAMES.map((n) => [n, n === 'MOLBOT_S3_ENDPOINT' ? 'https://s3.test' : 'test-' + n.toLowerCase()]));
// Budget table in docs/bot-blog.md section 9, worst-case row.
const TABLE = { index: 1, posts: 8, images: 8, objectStore: 17 };

const mk = (...answers) => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), method: init?.method, headers: init?.headers });
    const a = answers.shift();
    if (!a) throw new Error('unexpected extra request');
    if (a instanceof Error) throw a;
    return new Response(a.body ?? '', { status: a.status ?? 200, headers: a.headers });
  };
  f.calls = calls;
  return f;
};
const idx = (entries, extra = {}) => JSON.stringify({ schema_version: 1, entries, ...extra });
const E = (slug, extra = {}) => ({ slug, title: 'T ' + slug, approved_at: '2026-01-01T00:00:00Z', ...extra });

test('index happy path: one GET of index.json, unknown fields dropped, draft without approved_at ok', async () => {
  const f = mk({ body: idx([E('a', { future: 1 }), { slug: 'b-two', title: 'Draft' }], { generated: 'x' }) });
  const r = await getIndex(env, { fetch: f });
  assert.deepEqual(r, { complete: true, empty: false, entries: [{ slug: 'a', title: 'T a', approved_at: '2026-01-01T00:00:00Z' }, { slug: 'b-two', title: 'Draft' }] });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].method, 'GET');
  assert.ok(f.calls[0].url.startsWith('https://s3.test/'));
  assert.ok(f.calls[0].url.endsWith('/' + PREFIX + 'index.json'));
  assert.ok(!f.calls[0].url.includes('?'), 'no listing query');
  assert.match(JSON.stringify(f.calls[0].headers), /AWS4-HMAC-SHA256/);
  assert.ok(!JSON.stringify(f.calls[0].headers).includes(env.MOLBOT_S3_SECRET_ACCESS_KEY));
});

test('empty index is complete and empty, distinct from errors', async () => {
  const r = await getIndex(env, { fetch: mk({ body: idx([]) }) });
  assert.deepEqual(r, { complete: true, empty: true, entries: [] });
});

test('index failures are incomplete with a typed error and no entries', async () => {
  const cases = [
    [{ status: 201, body: idx([E('a')]) }, 'http_error'],
    [{ body: '{"schema_version":1,"entries":[{"slug":"a"' }, 'parse'], // truncated body
    [{ body: 'nope' }, 'parse'],
    [{ body: JSON.stringify({ schema_version: 2, entries: [] }) }, 'invalid'],
    [{ body: JSON.stringify({ schema_version: 1 }) }, 'invalid'],
    [{ body: idx([{ slug: 'a' }]) }, 'invalid'], // no title
    [{ body: idx([E('Bad_Slug')]) }, 'invalid'],
    [{ body: idx([E('a', { approved_at: '2026-13-01T00:00:00Z' })]) }, 'invalid'],
    [{ body: idx([E('a', { approved_at: 'yesterday' })]) }, 'invalid'],
    [{ body: idx([E('a'), E('a')]) }, 'invalid'],
    [{ body: '[]' }, 'invalid'],
    [new Error('boom'), 'network'],
    [{ status: 403, body: '<Error><Code>AccessDenied</Code></Error>' }, 'forbidden'],
    [{ status: 403, body: '<Error><Code>RequestTimeTooSkewed</Code></Error>' }, 'clock_skew'],
    [{ status: 500 }, 'server_error'],
    [{ status: 503 }, 'server_error'],
    [{ status: 404 }, 'not_found'],
  ];
  for (const [a, type] of cases) {
    const r = await getIndex(env, { fetch: mk(a) });
    assert.equal(r.complete, false, type);
    assert.equal(r.error.type, type);
    assert.equal(r.entries, undefined);
    assert.ok(!JSON.stringify(r).includes(env.MOLBOT_S3_SECRET_ACCESS_KEY));
  }
  const s = await getIndex(env, { fetch: mk({ status: 503 }) });
  assert.equal(s.error.status, 503);
});

test('a hung request times out as a typed error', async () => {
  // The 10 ms timer can fire before fetch is called, and then 'abort' never fires again.
  const f = (url, init) => new Promise((_, rej) => {
    if (init.signal.aborted) return rej(init.signal.reason);
    init.signal.addEventListener('abort', () => rej(init.signal.reason));
  });
  const r = await getIndex(env, { fetch: f, timeoutMs: 10 });
  assert.deepEqual([r.complete, r.error.type], [false, 'timeout']);
});

test('getPost: one GET, JSON parsed; errors typed', async () => {
  const f = mk({ body: '{"slug":"a-b","title":"x"}' });
  const r = await getPost(env, 'a-b', { fetch: f });
  assert.deepEqual(r, { ok: true, post: { slug: 'a-b', title: 'x' } });
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].url.endsWith('/' + PREFIX + 'posts/a-b.json'));
  assert.equal((await getPost(env, 'x', { fetch: mk({ status: 404 }) })).error.type, 'not_found');
  assert.equal((await getPost(env, 'x', { fetch: mk({ body: '{bad' }) })).error.type, 'parse');
  assert.equal((await getPost(env, 'x', { fetch: mk({ body: '[1]' }) })).error.type, 'invalid');
  assert.equal((await getPost(env, 'x', { fetch: mk({ status: 403 }) })).error.type, 'forbidden');
  assert.equal((await getPost(env, 'x', { fetch: mk({ status: 502 }) })).error.type, 'server_error');
  assert.equal((await getPost(env, 'x', { fetch: mk(new Error('x')) })).error.type, 'network');
  assert.equal((await getPost(env, 'x', { fetch: mk({ status: 403, body: '<Code>RequestTimeTooSkewed</Code>' }) })).error.type, 'clock_skew');
});

test('slug traversal is refused with no fetch', async () => {
  const f = mk();
  for (const s of ['', '..', '../x', 'a/b', 'a/../b', 'A', 'a_b', 'a b', 'a.json', '-a', 'a-', 'a--b', 'a\n', '%2e%2e', undefined, null, 5]) {
    const r = await getPost(env, s, { fetch: f });
    assert.equal(r.ok, false, String(s));
    assert.equal(r.error.type, 'invalid');
  }
  assert.equal(f.calls.length, 0);
});

test('getImage: bytes returned, GET of the image path under the prefix', async () => {
  const f = mk({ body: new Uint8Array([137, 80, 78, 71]) });
  const r = await getImage(env, 'images/a-b.png', { fetch: f });
  assert.equal(r.ok, true);
  assert.deepEqual([...r.bytes], [137, 80, 78, 71]);
  assert.equal(r.size, 4);
  assert.ok(f.calls[0].url.endsWith('/' + PREFIX + 'images/a-b.png'));
  assert.equal((await getImage(env, 'images/a.png', { fetch: mk({ status: 404 }) })).error.type, 'not_found');
  assert.equal((await getImage(env, 'images/a.png', { fetch: mk({ body: new Uint8Array(IMAGE_CAP_BYTES) }) })).ok, true);
});

test('image path traversal or outside the prefix is refused with no fetch', async () => {
  const f = mk();
  for (const p of ['', '../x.png', 'images/../x.png', '/images/a.png', 'posts/a.json', 'images/a.jpg', 'images/a/b.png', 'molbot/exports/sites/other/images/a.png', PREFIX + 'images/a.png', 'https://x.test/images/a.png', 'images/A.png', null]) {
    const r = await getImage(env, p, { fetch: f });
    assert.equal(r.ok, false, String(p));
    assert.equal(r.error.type, 'invalid');
  }
  assert.equal(f.calls.length, 0);
});

test('image over the cap by Content-Length is refused without reading the body', async () => {
  let read = false;
  const body = new ReadableStream({ pull(c) { read = true; c.enqueue(new Uint8Array(10)); } }, { highWaterMark: 0 });
  const f = async () => new Response(body, { status: 200, headers: { 'content-length': String(IMAGE_CAP_BYTES + 1) } });
  const r = await getImage(env, 'images/a.png', { fetch: f });
  assert.deepEqual([r.ok, r.error.type, r.error.size], [false, 'too_large', IMAGE_CAP_BYTES + 1]);
  assert.equal(read, false);
});

test('image over the cap by body stops reading near the cap', async () => {
  let pulled = 0;
  const chunk = new Uint8Array(65536);
  const body = new ReadableStream({ pull(c) { pulled += chunk.length; c.enqueue(chunk); } }, { highWaterMark: 0 });
  const f = async () => new Response(body, { status: 200 }); // no Content-Length
  const r = await getImage(env, 'images/a.png', { fetch: f });
  assert.deepEqual([r.ok, r.error.type, r.error.size], [false, 'too_large', IMAGE_CAP_BYTES + 1]);
  assert.ok(pulled <= IMAGE_CAP_BYTES + 2 * chunk.length, 'pulled ' + pulled);
});

test('wrong_site on an index or a post, with no extra fetch', async () => {
  const f = mk({ body: idx([E('a')], { site: 'example' }) });
  const r = await getIndex(env, { fetch: f });
  assert.deepEqual([r.complete, r.error.type], [false, 'wrong_site']);
  assert.equal(f.calls.length, 1);
  const g = mk({ body: '{"slug":"a","site":"example"}' });
  const p = await getPost(env, 'a', { fetch: g });
  assert.deepEqual([p.ok, p.error.type], [false, 'wrong_site']);
  assert.equal(g.calls.length, 1);
  const ok = await getIndex(env, { fetch: mk({ body: idx([E('a')], { site: 'motethansen.com' }) }) });
  assert.equal(ok.complete, true);
});

test('each missing or empty binding gives not_configured and no fetch', async () => {
  for (const n of ENV_NAMES) {
    for (const bad of [undefined, '', '  ']) {
      const f = mk();
      const e = { ...env, [n]: bad };
      assert.equal((await getIndex(e, { fetch: f })).error.type, 'not_configured', n);
      assert.equal((await getPost(e, 'a', { fetch: f })).error.type, 'not_configured');
      assert.equal((await getImage(e, 'images/a.png', { fetch: f })).error.type, 'not_configured');
      assert.equal(f.calls.length, 0, n);
    }
  }
  assert.equal((await getIndex(undefined, { fetch: mk() })).error.type, 'not_configured');
});

test('worst case: 1 index + 8 posts + 8 images = 17 requests, all GET, within the note table', async () => {
  assert.equal(TABLE.index + TABLE.posts + TABLE.images, TABLE.objectStore);
  assert.equal(MAX_OBJECT_STORE_REQUESTS, TABLE.objectStore);
  assert.deepEqual(planBudget({ index: 1, posts: 8, images: 8 }), { requests: 17, cap: 17, withinBudget: true });
  assert.equal(planBudget({ index: 1, posts: 9, images: 8 }).withinBudget, false);
  const slugs = Array.from({ length: 8 }, (_, i) => 'p' + i);
  const answers = [{ body: idx(slugs.map((s) => E(s))) }];
  for (const s of slugs) answers.push({ body: JSON.stringify({ slug: s }) });
  for (const s of slugs) answers.push({ body: new Uint8Array([1]) });
  const f = mk(...answers);
  const budget = { used: 0 };
  const r = await getIndex(env, { fetch: f, budget });
  for (const e of r.entries) await getPost(env, e.slug, { fetch: f, budget });
  for (const s of slugs) await getImage(env, `images/${s}.png`, { fetch: f, budget });
  assert.equal(f.calls.length, 17);
  for (const c of f.calls) assert.equal(c.method, 'GET');
  const extra = await getPost(env, 'extra', { fetch: f, budget });
  assert.deepEqual([extra.ok, extra.error.type], [false, 'budget_exceeded']);
  assert.equal(f.calls.length, 17);
});

// SigV4 correctness against the public AWS documentation example "GET Object" (Range header), not just header presence.
test('SigV4 matches the AWS documentation GET example vector', async () => {
  const accessKeyId = 'AK' + 'IAIOSFODNN7EXAMPLE';
  // AWS's public documentation example secret, built from fragments so the repo secret scan stays strict.
  const secretAccessKey = 'wJalrXUtnFEMI/K7MDENG/' + 'bPxRfiCYEXAMPLEKEY';
  const url = 'https://examplebucket.s3.amazonaws.com/test.txt';
  const h = await signGet({ url, region: 'us-east-1', accessKeyId, secretAccessKey, now: new Date('2013-05-24T00:00:00Z'), extraHeaders: { Range: 'bytes=0-9' } });
  assert.equal(h['x-amz-date'], '20130524T000000Z');
  assert.equal(h['x-amz-content-sha256'], 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  assert.equal(
    h.authorization,
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41`,
  );
  // Independent recomputation with node:crypto from the documented canonical request.
  const canonical = ['GET', '/test.txt', '', 'host:examplebucket.s3.amazonaws.com\nrange:bytes=0-9\nx-amz-content-sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855\nx-amz-date:20130524T000000Z\n', 'host;range;x-amz-content-sha256;x-amz-date', 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'].join('\n');
  assert.equal(createHash('sha256').update(canonical).digest('hex'), '7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972');
  const toSign = ['AWS4-HMAC-SHA256', '20130524T000000Z', '20130524/us-east-1/s3/aws4_request', '7344ae5b7ee6c3e7e6b0fe0640412a37625d1fbfff95c48bbb2dc43964946972'].join('\n');
  let k = 'AWS4' + secretAccessKey;
  for (const part of ['20130524', 'us-east-1', 's3', 'aws4_request']) k = createHmac('sha256', k).update(part).digest();
  assert.equal(createHmac('sha256', k).update(toSign).digest('hex'), 'f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41');
});

// --- redirects and real-byte size caps (MH-038 S-8 review fixes) ---
import { MAX_POST_BYTES, MAX_INDEX_BYTES } from '../../src/botblog/feed.js';

const mkInit = (...answers) => {
  const inits = [];
  const f = async (url, init) => { inits.push(init); const a = answers.shift(); return new Response(a.body ?? '', { status: a.status ?? 200, headers: a.headers }); };
  f.inits = inits;
  return f;
};
const streamOf = (n, chunk = 65536) => {
  let sent = 0;
  return new ReadableStream({
    pull(c) {
      if (sent >= n) return c.close();
      const k = Math.min(chunk, n - sent); sent += k; c.enqueue(new Uint8Array(k).fill(32));
    },
  });
};

test('every feed request is redirect manual; a 3xx is the typed error redirect', async () => {
  const loc = { Location: 'https://elsewhere.test/x' };
  const f1 = mkInit({ status: 301, headers: loc }); const f2 = mkInit({ status: 301, headers: loc }); const f3 = mkInit({ status: 302, headers: loc });
  const a = await getIndex(env, { fetch: f1 });
  const b = await getPost(env, 'a-b', { fetch: f2 });
  const c = await getImage(env, 'images/a.png', { fetch: f3 });
  assert.equal(a.error.type, 'redirect'); assert.equal(a.error.status, 301);
  assert.equal(b.error.type, 'redirect');
  assert.equal(c.error.type, 'redirect');
  for (const f of [f1, f2, f3]) { assert.equal(f.inits.length, 1); assert.equal(f.inits[0].redirect, 'manual'); }
});

test('oversized post: by Content-Length (body never read) and by streamed body without Content-Length', async () => {
  const byLen = new Response('x', { status: 200, headers: { 'content-length': String(MAX_POST_BYTES + 1) } });
  let read = false;
  Object.defineProperty(byLen, 'text', { value: () => { read = true; } });
  const r1 = await getPost(env, 'a-b', { fetch: async () => byLen });
  assert.deepEqual([r1.ok, r1.error.type, r1.error.size], [false, 'too_large', MAX_POST_BYTES + 1]);
  assert.equal(read, false);
  const r2 = await getPost(env, 'a-b', { fetch: async () => new Response(streamOf(MAX_POST_BYTES + 10), { status: 200 }) });
  assert.deepEqual([r2.ok, r2.error.type], [false, 'too_large']);
  const ok = await getPost(env, 'a-b', { fetch: async () => new Response(JSON.stringify({ pad: 'x'.repeat(1000) }), { status: 200 }) });
  assert.equal(ok.ok, true);
});

test('oversized index: by Content-Length and by streamed body without Content-Length', async () => {
  const r1 = await getIndex(env, { fetch: async () => new Response('{}', { status: 200, headers: { 'content-length': String(MAX_INDEX_BYTES + 1) } }) });
  assert.deepEqual([r1.complete, r1.error.type], [false, 'too_large']);
  let pulled = 0;
  const body = new ReadableStream({ pull(c) { pulled += 65536; c.enqueue(new Uint8Array(65536).fill(32)); } }); // endless
  const r2 = await getIndex(env, { fetch: async () => new Response(body, { status: 200 }) });
  assert.deepEqual([r2.complete, r2.error.type], [false, 'too_large']);
  assert.ok(pulled <= MAX_INDEX_BYTES + 4 * 65536, 'reading stopped near the cap');
});
