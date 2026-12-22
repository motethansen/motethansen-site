import test from 'node:test';
import assert from 'node:assert/strict';
import { listFeed, getObject, planBudget, PREFIX, IMAGE_CAP_BYTES, MAX_OBJECT_STORE_REQUESTS } from '../src/botblog/feed.js';

const env = { MOLBOT_S3_ENDPOINT: 'https://s3.test', MOLBOT_S3_BUCKET: 'b', MOLBOT_S3_REGION: 'r', MOLBOT_S3_ACCESS_KEY_ID: 'AK', MOLBOT_S3_SECRET_ACCESS_KEY: 'SK' };
const xml = (keys, { trunc = false, token = '', prefix = PREFIX } = {}) =>
  `<ListBucketResult><Prefix>${prefix}</Prefix>${keys.map(([k, s]) => `<Contents><Key>${k}</Key><Size>${s}</Size></Contents>`).join('')}<IsTruncated>${trunc}</IsTruncated>${token ? `<NextContinuationToken>${token}</NextContinuationToken>` : ''}</ListBucketResult>`;
const mk = (...rs) => { const calls = []; const f = async (u, o) => { calls.push({ u, o }); const r = rs.shift(); if (r instanceof Error) throw r; return new Response(r.body, { status: r.status ?? 200 }); }; f.calls = calls; return f; };

test('lists, ignores foreign keys, skips oversize', async () => {
  const f = mk({ body: xml([[PREFIX + 'index.json', 10], [PREFIX + 'images/a.png', IMAGE_CAP_BYTES + 1], ['other/x', 1]]) });
  const r = await listFeed(env, { fetch: f });
  assert.equal(r.complete, true); assert.equal(r.empty, false);
  assert.deepEqual(r.objects.map((o) => o.key), [PREFIX + 'index.json']);
  assert.deepEqual(r.skipped, [{ key: PREFIX + 'images/a.png', reason: 'too_large', size: IMAGE_CAP_BYTES + 1 }]);
  assert.equal(f.calls.length, 1); assert.equal(f.calls[0].o.method, 'GET');
  assert.ok(!JSON.stringify(f.calls[0]).includes('SK"'));
});
test('empty listing', async () => {
  const r = await listFeed(env, { fetch: mk({ body: xml([]) }) });
  assert.deepEqual([r.complete, r.empty, r.objects], [true, true, []]);
});
test('pagination and page limit', async () => {
  const f = mk({ body: xml([[PREFIX + 'a', 1]], { trunc: true, token: 't1' }) }, { body: xml([[PREFIX + 'b', 1]]) });
  const r = await listFeed(env, { fetch: f, maxPages: 2 });
  assert.equal(r.objects.length, 2); assert.match(f.calls[1].u, /continuation-token=t1/);
  const r2 = await listFeed(env, { fetch: mk({ body: xml([], { trunc: true, token: 't' }) }) });
  assert.equal(r2.error.type, 'truncated');
  const r3 = await listFeed(env, { fetch: mk({ body: xml([], { trunc: true }) }) });
  assert.equal(r3.error.type, 'truncated');
});
test('wrong site, parse, errors', async () => {
  const w = await listFeed(env, { fetch: mk({ body: xml([], { prefix: 'molbot/exports/sites/example/' }) }) });
  assert.equal(w.error.type, 'wrong_site');
  assert.equal((await listFeed(env, { fetch: mk({ body: 'nope' }) })).error.type, 'parse');
  assert.equal((await listFeed(env, { fetch: mk({ status: 403, body: '<Error><Code>AccessDenied</Code></Error>' }) })).error.type, 'forbidden');
  assert.equal((await listFeed(env, { fetch: mk({ status: 403, body: '<Error><Code>RequestTimeTooSkewed</Code></Error>' }) })).error.type, 'clock_skew');
  const s = await listFeed(env, { fetch: mk({ status: 503, body: '' }) });
  assert.deepEqual([s.error.type, s.error.status], ['server_error', 503]);
  assert.equal((await listFeed(env, { fetch: mk(new Error('x')) })).error.type, 'network');
});
test('not configured makes no fetch', async () => {
  const f = mk();
  assert.equal((await listFeed({ ...env, MOLBOT_S3_REGION: '' }, { fetch: f })).error.type, 'not_configured');
  assert.equal((await getObject({}, PREFIX + 'x', { fetch: f })).error.type, 'not_configured');
  assert.equal(f.calls.length, 0);
});
test('getObject', async () => {
  const f = mk({ body: '{"a":1}' }, { body: new Uint8Array([1, 2]) });
  assert.deepEqual((await getObject(env, PREFIX + 'posts/x.json', { as: 'json', fetch: f })).value, { a: 1 });
  assert.deepEqual([...(await getObject(env, PREFIX + 'images/x.png', { as: 'bytes', fetch: f })).value], [1, 2]);
  assert.equal((await getObject(env, 'other/x', { fetch: f })).error.type, 'outside_prefix');
  const sk = [{ key: PREFIX + 'images/big.png' }];
  assert.equal((await getObject(env, PREFIX + 'images/big.png', { fetch: f, skipped: sk })).error.type, 'too_large');
  assert.equal(f.calls.length, 2);
});
test('budget', async () => {
  assert.equal(planBudget({ pages: 1, posts: 8, images: 8 }).requests, 17);
  assert.equal(planBudget({ pages: 2, posts: 8, images: 8 }).withinBudget, false);
  const f = mk({ body: '{}' });
  const r = await getObject(env, PREFIX + 'a', { fetch: f, budget: { used: MAX_OBJECT_STORE_REQUESTS } });
  assert.equal(r.error.type, 'budget_exceeded'); assert.equal(f.calls.length, 0);
});
