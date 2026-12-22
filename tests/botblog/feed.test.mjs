import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { listFeed, getObject, planBudget, PREFIX, IMAGE_CAP_BYTES, MAX_OBJECT_STORE_REQUESTS, ENV_NAMES } from '../../src/botblog/feed.js';

// Fake values assembled from the binding names in docs/bot-blog.md section 9. No live network: fetch is always a hand-written mock.
const env = Object.fromEntries(ENV_NAMES.map((n) => [n, n === 'MOLBOT_S3_ENDPOINT' ? 'https://s3.test' : 'test-key']));

// Budget table in docs/bot-blog.md section 9 (worst case row).
const TABLE = { listing: 1, posts: 8, images: 8, objectStore: 17, d1: 23, r2: 9, limit: 50, total: 49 };

const allCalls = [];
const xml = (keys, { trunc = false, token = '', prefix = PREFIX } = {}) =>
  `<ListBucketResult><Prefix>${prefix}</Prefix>${keys.map(([k, s]) => `<Contents><Key>${k}</Key><Size>${s}</Size></Contents>`).join('')}<IsTruncated>${trunc}</IsTruncated>${token ? `<NextContinuationToken>${token}</NextContinuationToken>` : ''}</ListBucketResult>`;
// Mock fetch: answers come from a queue (or a function of the call); every request is recorded for the method audit.
const mk = (...answers) => {
  const calls = [];
  const f = async (url, init) => {
    const call = { url, method: init?.method };
    calls.push(call);
    allCalls.push(call);
    const a = typeof answers[0] === 'function' ? answers[0](call, calls.length) : answers.shift();
    if (a instanceof Error) throw a;
    return new Response(a.body, { status: a.status ?? 200 });
  };
  f.calls = calls;
  return f;
};

after(() => {
  assert.ok(allCalls.length > 0);
  for (const c of allCalls) assert.equal(c.method, 'GET', `unexpected ${c.method} to ${c.url}`);
});

test('three pages with continuation tokens are followed to the end', async () => {
  const f = mk(
    { body: xml([[PREFIX + 'a.json', 1], [PREFIX + 'b.json', 1]], { trunc: true, token: 'tok1' }) },
    { body: xml([[PREFIX + 'c.json', 1]], { trunc: true, token: 'tok2' }) },
    { body: xml([[PREFIX + 'd.json', 1]]) },
  );
  const r = await listFeed(env, { fetch: f, maxPages: 3 });
  assert.equal(r.complete, true);
  assert.equal(r.empty, false);
  assert.equal(f.calls.length, 3);
  assert.deepEqual(r.objects.map((o) => o.key), ['a.json', 'b.json', 'c.json', 'd.json'].map((k) => PREFIX + k));
  assert.doesNotMatch(f.calls[0].url, /continuation-token/);
  assert.match(f.calls[1].url, /continuation-token=tok1/);
  assert.match(f.calls[2].url, /continuation-token=tok2/);
});

test('truncated listing without a token is incomplete', async () => {
  const f = mk({ body: xml([[PREFIX + 'a.json', 1]], { trunc: true }) });
  const r = await listFeed(env, { fetch: f, maxPages: 3 });
  assert.equal(r.complete, false);
  assert.equal(r.error.type, 'truncated');
  assert.equal(r.objects, undefined);
  assert.equal(f.calls.length, 1);
});

test('failed middle page is incomplete with no partial objects', async () => {
  const f = mk(
    { body: xml([[PREFIX + 'a.json', 1]], { trunc: true, token: 't1' }) },
    { status: 500, body: '<Error><Code>InternalError</Code></Error>' },
    { body: xml([[PREFIX + 'c.json', 1]]) },
  );
  const r = await listFeed(env, { fetch: f, maxPages: 3 });
  assert.equal(r.complete, false);
  assert.equal(r.error.type, 'server_error');
  assert.equal(r.objects, undefined);
  assert.equal(f.calls.length, 2);
});

test('a thrown fetch is incomplete (network), also mid-listing', async () => {
  const first = await listFeed(env, { fetch: mk(new Error('boom')) });
  assert.equal(first.complete, false);
  assert.equal(first.error.type, 'network');
  assert.equal(first.objects, undefined);
  const mid = await listFeed(env, { fetch: mk({ body: xml([[PREFIX + 'a.json', 1]], { trunc: true, token: 't' }) }, new Error('boom')), maxPages: 3 });
  assert.equal(mid.complete, false);
  assert.equal(mid.error.type, 'network');
  assert.equal(mid.objects, undefined);
});

test('HTTP errors are typed', async () => {
  const cases = [
    [403, '<Error><Code>AccessDenied</Code></Error>', 'forbidden'],
    [500, '', 'server_error'],
    [503, '<Error><Code>SlowDown</Code></Error>', 'server_error'],
    [403, '<Error><Code>RequestTimeTooSkewed</Code></Error>', 'clock_skew'],
  ];
  for (const [status, body, type] of cases) {
    const r = await listFeed(env, { fetch: mk({ status, body }) });
    assert.equal(r.complete, false);
    assert.equal(r.error.type, type, `${status} ${body}`);
    assert.equal(r.error.status, status);
    const g = await getObject(env, PREFIX + 'posts/x.json', { as: 'json', fetch: mk({ status, body }) });
    assert.equal(g.ok, false);
    assert.equal(g.error.type, type);
  }
});

test('keys outside the motethansen.com prefix are ignored', async () => {
  const f = mk({ body: xml([
    [PREFIX + 'index.json', 5],
    ['molbot/exports/sites/example.org/index.json', 5],
    ['molbot/exports/sites/motethansen.com.evil/x.json', 5],
    ['other/y', 5],
  ]) });
  const r = await listFeed(env, { fetch: f });
  assert.equal(r.complete, true);
  assert.deepEqual(r.objects.map((o) => o.key), [PREFIX + 'index.json']);
  assert.deepEqual(r.skipped, []);
});

test('a listing for a different site is wrong_site and costs no extra request', async () => {
  const other = 'molbot/exports/sites/example.org/';
  const one = mk({ body: xml([[other + 'a.json', 1]], { prefix: other }) });
  const r1 = await listFeed(env, { fetch: one, maxPages: 3 });
  assert.equal(r1.complete, false);
  assert.equal(r1.error.type, 'wrong_site');
  assert.equal(one.calls.length, 1);
  // Wrong site on page 2: exactly two listing pages fetched, nothing else.
  const two = mk({ body: xml([[PREFIX + 'a.json', 1]], { trunc: true, token: 't' }) }, { body: xml([], { prefix: other }) });
  const r2 = await listFeed(env, { fetch: two, maxPages: 3 });
  assert.equal(r2.complete, false);
  assert.equal(r2.error.type, 'wrong_site');
  assert.equal(r2.objects, undefined);
  assert.equal(two.calls.length, 2);
  for (const c of two.calls) assert.match(c.url, /list-type=2/);
});

test('worst case run stays within the note budget', async () => {
  const keys = Array.from({ length: TABLE.posts }, (_, i) => PREFIX + `posts/p${i}.json`);
  const imgs = Array.from({ length: TABLE.images }, (_, i) => PREFIX + `images/i${i}.png`);
  const f = mk((call) => (call.url.includes('list-type=2')
    ? { body: xml([...keys, ...imgs].map((k) => [k, 10])) }
    : { body: call.url.includes('/images/') ? new Uint8Array([1]) : '{}' }));
  const budget = { used: 0 };
  const listing = await listFeed(env, { fetch: f, budget });
  assert.equal(listing.complete, true);
  for (const k of keys) assert.equal((await getObject(env, k, { as: 'json', fetch: f, budget })).ok, true);
  for (const k of imgs) assert.equal((await getObject(env, k, { as: 'bytes', fetch: f, budget })).ok, true);
  assert.equal(f.calls.length, TABLE.listing + TABLE.posts + TABLE.images);
  assert.equal(f.calls.length, TABLE.objectStore);
  assert.equal(f.calls.length, MAX_OBJECT_STORE_REQUESTS);
  // Object-store requests plus the table's D1 statements and R2 operations stay under the 50 limit.
  assert.ok(f.calls.length + TABLE.d1 + TABLE.r2 <= TABLE.total);
  assert.ok(TABLE.total < TABLE.limit);
  // One more request is refused without touching the network.
  const extra = await getObject(env, keys[0], { as: 'json', fetch: f, budget });
  assert.equal(extra.error.type, 'budget_exceeded');
  assert.equal(f.calls.length, TABLE.objectStore);
  assert.equal(planBudget({ pages: 1, posts: TABLE.posts, images: TABLE.images }).withinBudget, true);
});

test('each missing or empty binding gives not_configured and no fetch', async () => {
  const f = mk();
  for (const name of ENV_NAMES) {
    for (const bad of [undefined, '']) {
      const e = { ...env };
      if (bad === undefined) delete e[name]; else e[name] = bad;
      const l = await listFeed(e, { fetch: f });
      assert.equal(l.complete, false, name);
      assert.equal(l.error.type, 'not_configured', name);
      const g = await getObject(e, PREFIX + 'posts/x.json', { fetch: f });
      assert.equal(g.error.type, 'not_configured', name);
    }
  }
  assert.equal(f.calls.length, 0);
});

test('an over-cap image is skipped and never fetched', async () => {
  const big = PREFIX + 'images/big.png';
  const ok = PREFIX + 'images/ok.png';
  const f = mk({ body: xml([[big, IMAGE_CAP_BYTES + 1], [ok, IMAGE_CAP_BYTES]]) });
  const r = await listFeed(env, { fetch: f });
  assert.equal(r.complete, true);
  assert.deepEqual(r.skipped.map((s) => s.key), [big]);
  assert.deepEqual(r.objects.map((o) => o.key), [ok]);
  const g = await getObject(env, big, { as: 'bytes', fetch: f, skipped: r.skipped });
  assert.equal(g.ok, false);
  assert.equal(g.error.type, 'too_large');
  assert.equal(f.calls.length, 1); // the listing only: no GET for the big image
  assert.ok(!f.calls.some((c) => c.url.includes('big.png')));
});

test('an empty listing is complete and empty, unlike an error', async () => {
  const r = await listFeed(env, { fetch: mk({ body: xml([]) }) });
  assert.equal(r.complete, true);
  assert.equal(r.empty, true);
  assert.deepEqual(r.objects, []);
  assert.equal(r.error, undefined);
  const e = await listFeed(env, { fetch: mk({ status: 500, body: '' }) });
  assert.equal(e.complete, false);
  assert.notEqual(e.empty, true);
});
