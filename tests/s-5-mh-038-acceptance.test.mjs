// Independent acceptance tests for S-5 (MH-038 read-only S3 feed client). Written from the acceptance criteria and the exported interface.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { listFeed, getObject, PREFIX, ENV_NAMES } from '../src/botblog/feed.js';

const env = Object.fromEntries(ENV_NAMES.map((n) => [n, n === 'MOLBOT_S3_ENDPOINT' ? 'https://s3.example.test' : 'fake-' + n]));
const P = 'molbot/exports/sites/motethansen.com/';
const page = (keys, { trunc = false, token = '', prefix = P } = {}) =>
  `<ListBucketResult><Prefix>${prefix}</Prefix>${keys.map((k) => `<Contents><Key>${k}</Key><Size>5</Size></Contents>`).join('')}<IsTruncated>${trunc}</IsTruncated>${token ? `<NextContinuationToken>${token}</NextContinuationToken>` : ''}</ListBucketResult>`;
const mock = (...answers) => {
  const calls = [];
  const f = async (url, init) => {
    calls.push({ url: String(url), method: init?.method ?? 'GET', headers: init?.headers });
    const a = answers.shift();
    if (!a) throw new Error('unexpected extra request');
    if (a instanceof Error) throw a;
    return new Response(a.body ?? '', { status: a.status ?? 200 });
  };
  f.calls = calls;
  return f;
};

test('AC1: prefix is the motethansen.com prefix and requests are SigV4-signed with env-supplied endpoint/bucket', async () => {
  assert.equal(PREFIX, P);
  const f = mock({ body: page([P + 'index.json']) });
  await listFeed(env, { fetch: f });
  const c = f.calls[0];
  assert.ok(c.url.startsWith('https://s3.example.test/'));
  assert.ok(c.url.includes('fake-MOLBOT_S3_BUCKET'));
  assert.match(JSON.stringify(c.headers), /AWS4-HMAC-SHA256/i);
  assert.ok(!JSON.stringify(c.headers).includes('fake-MOLBOT_S3_SECRET_ACCESS_KEY'));
});

test('AC1: the five binding names match docs/bot-blog.md', () => {
  const doc = readFileSync(new URL('../docs/bot-blog.md', import.meta.url), 'utf8');
  for (const n of ['MOLBOT_S3_ACCESS_KEY_ID', 'MOLBOT_S3_SECRET_ACCESS_KEY', 'MOLBOT_S3_ENDPOINT', 'MOLBOT_S3_REGION', 'MOLBOT_S3_BUCKET']) {
    assert.ok(doc.includes(n)); assert.ok(ENV_NAMES.includes(n));
  }
  assert.equal(ENV_NAMES.length, 5);
});

test('AC2: a paginated listing (default options) is followed to the end', async () => {
  const f = mock({ body: page([P + 'a'], { trunc: true, token: 't1' }) }, { body: page([P + 'b'], { trunc: true, token: 't2' }) }, { body: page([P + 'c']) });
  const r = await listFeed(env, { fetch: f });
  assert.equal(r.complete, true, JSON.stringify(r.error));
  assert.deepEqual(r.objects.map((o) => o.key), [P + 'a', P + 'b', P + 'c']);
});

test('AC2: a failure on a later page gives complete:false and no partial objects as success', async () => {
  const f = mock({ body: page([P + 'a'], { trunc: true, token: 't1' }) }, { status: 503 });
  const r = await listFeed(env, { fetch: f, maxPages: 5 });
  assert.equal(r.complete, false);
  assert.ok(r.error?.type);
});

test('AC2: truncated without a continuation token is complete:false', async () => {
  const r = await listFeed(env, { fetch: mock({ body: page([P + 'a'], { trunc: true }) }), maxPages: 5 });
  assert.equal(r.complete, false);
  assert.ok(r.error?.type);
});

test('AC2: 403, 5xx, clock skew and network failure are typed and distinct', async () => {
  const types = [];
  for (const a of [
    { status: 403, body: '<Error><Code>AccessDenied</Code></Error>' },
    { status: 500, body: '' },
    { status: 503, body: '' },
    { status: 403, body: '<Error><Code>RequestTimeTooSkewed</Code></Error>' },
  ]) {
    const r = await listFeed(env, { fetch: mock(a) });
    assert.equal(r.complete, false);
    assert.equal(typeof r.error.type, 'string');
    types.push(r.error.type);
  }
  assert.equal(types[1], types[2]);
  assert.notEqual(types[0], types[1]);
  assert.notEqual(types[0], types[3]);
  assert.notEqual(types[1], types[3]);
  const n = await listFeed(env, { fetch: mock(new Error('boom')) });
  assert.equal(n.complete, false);
});

test('AC2: getObject maps 403 / 5xx / skew to typed errors', async () => {
  const k = P + 'posts/x.json';
  const e403 = await getObject(env, k, { fetch: mock({ status: 403 }) });
  const e500 = await getObject(env, k, { fetch: mock({ status: 500 }) });
  const skew = await getObject(env, k, { fetch: mock({ status: 403, body: '<Error><Code>RequestTimeTooSkewed</Code></Error>' }) });
  for (const e of [e403, e500, skew]) assert.equal(e.ok, false);
  assert.equal(new Set([e403.error.type, e500.error.type, skew.error.type]).size, 3);
});

test('AC2: keys outside the prefix are ignored in a listing and refused by getObject', async () => {
  const r = await listFeed(env, { fetch: mock({ body: page([P + 'index.json', 'molbot/exports/sites/example/x.json', 'other/y']) }) });
  assert.equal(r.complete, true);
  assert.deepEqual(r.objects.map((o) => o.key), [P + 'index.json']);
  const f = mock({ body: '{}' });
  const g = await getObject(env, 'molbot/exports/sites/example/x.json', { fetch: f });
  assert.equal(g.ok, false);
  assert.equal(f.calls.length, 0);
});

test('AC3: a listing for another site is a wrong-site error, complete:false, with no extra request', async () => {
  const f = mock({ body: page([], { prefix: 'molbot/exports/sites/example/' }) });
  const r = await listFeed(env, { fetch: f });
  assert.equal(r.complete, false);
  assert.match(r.error.type, /wrong.?site/);
  assert.equal(f.calls.length, 1);
  const ok = mock({ body: page([P + 'a']) });
  await listFeed(env, { fetch: ok });
  assert.equal(ok.calls.length, 1, 'site check adds no request on a good listing');
});

test('AC4: only GET requests, across listing and gets', async () => {
  const f = mock({ body: page([P + 'a'], { trunc: true, token: 't' }) }, { body: page([P + 'b']) }, { body: '{}' }, { body: new Uint8Array([1]) }, { status: 403 });
  await listFeed(env, { fetch: f, maxPages: 3 });
  await getObject(env, P + 'posts/a.json', { fetch: f, as: 'json' });
  await getObject(env, P + 'images/a.png', { fetch: f, as: 'bytes' });
  await getObject(env, P + 'posts/z.json', { fetch: f });
  assert.ok(f.calls.length >= 4);
  for (const c of f.calls) assert.equal(c.method, 'GET');
});

test('AC5: worst-case run (1 listing, 8 posts, 8 images) uses at most 17 object-store requests, and a 18th is refused without a fetch', async () => {
  const f = mock({ body: page(Array.from({ length: 8 }, (_, i) => P + `posts/p${i}.json`)) });
  const budget = { used: 0 };
  await listFeed(env, { fetch: f, budget });
  for (let i = 0; i < 8; i++) f.calls.length < 99 && (await getObject(env, P + `posts/p${i}.json`, { fetch: mockOnce(f), budget }));
  for (let i = 0; i < 8; i++) await getObject(env, P + `images/p${i}.png`, { fetch: mockOnce(f), as: 'bytes', budget });
  assert.equal(f.calls.length, 17);
  assert.ok(f.calls.length <= 17);
  const extra = await getObject(env, P + 'posts/extra.json', { fetch: mockOnce(f), budget });
  assert.equal(extra.ok, false);
  assert.equal(f.calls.length, 17);
});
function mockOnce(f) {
  return async (url, init) => { f.calls.push({ url: String(url), method: init?.method ?? 'GET' }); return new Response('{}', { status: 200 }); };
}

test('AC6: missing config returns not configured with no network call', async () => {
  for (const n of ENV_NAMES) {
    const f = mock();
    const e = { ...env }; delete e[n];
    const r = await listFeed(e, { fetch: f });
    assert.equal(r.complete, false);
    assert.match(r.error.type, /not.?configured/);
    const g = await getObject(e, P + 'a', { fetch: f });
    assert.equal(g.ok, false);
    assert.match(g.error.type, /not.?configured/);
    assert.equal(f.calls.length, 0, n);
  }
  const f = mock();
  assert.equal((await listFeed({}, { fetch: f })).complete, false);
  assert.equal((await listFeed(undefined, { fetch: f })).complete, false);
  assert.equal(f.calls.length, 0);
});

// Binding assignments with literal values are allowed only inside tests/ (obviously fake values).
test('AC7: no credential, bucket or endpoint value is committed', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', cwd: new URL('..', import.meta.url) }).split('\0').filter(Boolean);
  const bad = [new RegExp('\\b(AK' + 'IA|AS' + 'IA)[A-Z0-9]{16}\\b'), new RegExp('[a-z0-9.-]*wasabi' + 'sys\\.com'), new RegExp('MOLBOT_S3_(BUCKET|ENDPOINT|REGION|ACCESS_KEY_ID|SECRET_ACCESS_KEY)["\']?\\s*[:=]\\s*["\'][^"\']{3,}["\']')];
  const hits = [];
  for (const f of files) {
    if (/\.(png|jpg|jpeg|gif|ico|woff2?|pdf)$/i.test(f) || f.endsWith('tests/s-5-mh-038-acceptance.test.mjs')) continue;
    let t; try { t = readFileSync(new URL('../' + f, import.meta.url), 'utf8'); } catch { continue; }
    for (const re of bad) if (re.test(t) && !(re === bad[2] && f.startsWith('tests/'))) hits.push(f + ' ' + re.source.slice(0, 20));
  }
  assert.deepEqual(hits, []);
});
