// Acceptance tests for S-11 (MH-038): scripts/smoke_botblog.py against local fake servers. No network, no secrets.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execFile } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';

const SCRIPT = new URL('../scripts/smoke_botblog.py', import.meta.url).pathname;
const HTML = 'text/html; charset=utf-8';

function serve(routes, log) {
  const srv = http.createServer((req, res) => {
    log.push({ method: req.method, url: req.url, headers: req.headers });
    const path = req.url.split('?')[0];
    let r = routes[path];
    if (!r) r = routes['*'] || [404, HTML];
    res.writeHead(r[0], { 'content-type': r[1] });
    res.end(req.method === 'HEAD' ? undefined : '<html><title>Bot blog</title><h1>Bot blog</h1><span>Written by AI</span></html>');
  });
  return new Promise((ok) => srv.listen(0, '127.0.0.1', () => ok(srv)));
}
const url = (s) => `http://127.0.0.1:${s.address().port}`;

async function run(site, viz) {
  const siteLog = [], vizLog = [];
  const a = await serve(site, siteLog), b = await serve(viz, vizLog);
  try {
    const r = await new Promise((ok) => execFile('python3', ['-I', SCRIPT, url(a), '--vizneo-url', url(b)],
      { env: { PATH: process.env.PATH }, timeout: 60000 }, (err, stdout, stderr) => ok({ code: err ? (err.code ?? 1) : 0, stdout, stderr })));
    return { ...r, siteLog, vizLog };
  } finally { a.close(); b.close(); }
}
const goodSite = { '/blog': [200, HTML], '*': [404, HTML] };
const goodViz = { '/writing': [200, HTML], '/writing/': [200, HTML], '/blog': [200, HTML], '/blog/': [200, HTML], '*': [404, HTML] };

test('AC1: exits 0 when every response matches', async () => {
  const r = await run(goodSite, goodViz);
  assert.equal(r.code, 0, r.stdout + r.stderr);
});
test('AC1: it requests /blog, a missing slug, and vizneo /blog and /writing', async () => {
  const r = await run(goodSite, goodViz);
  assert.ok(r.siteLog.some((q) => q.url.startsWith('/blog')), 'site /blog');
  assert.ok(r.siteLog.some((q) => /^\/blog\/.+/.test(q.url)), 'site 404 slug');
  assert.ok(r.vizLog.some((q) => q.url.startsWith('/blog')), 'vizneo /blog');
  assert.ok(r.vizLog.some((q) => q.url.startsWith('/writing')), 'vizneo /writing');
});
test('AC1: /blog returning 500 fails', async () => {
  assert.notEqual((await run({ ...goodSite, '/blog': [500, HTML], '/blog/': [500, HTML] }, goodViz)).code, 0);
});
test('AC1: /blog with wrong content-type fails', async () => {
  assert.notEqual((await run({ '/blog': [200, 'application/json'], '/blog/': [200, 'application/json'], '*': [404, HTML] }, goodViz)).code, 0);
});
test('AC1: unknown slug answering 200 text/html (Pages fallback) fails', async () => {
  assert.notEqual((await run({ '/blog': [200, HTML], '/blog/': [200, HTML], '*': [200, HTML] }, goodViz)).code, 0);
});
test('AC1: vizneo /writing 500 fails', async () => {
  assert.notEqual((await run(goodSite, { ...goodViz, '/writing': [500, HTML], '/writing/': [500, HTML] })).code, 0);
});
test('AC1: vizneo /writing with wrong content-type fails', async () => {
  assert.notEqual((await run(goodSite, { ...goodViz, '/writing': [200, 'text/plain'], '/writing/': [200, 'text/plain'] })).code, 0);
});
test('AC1: vizneo /blog not served (VZ-026: vizneo has its own blog) fails', async () => {
  assert.notEqual((await run(goodSite, { ...goodViz, '/blog': [404, HTML], '/blog/': [404, HTML] })).code, 0);
});
test('AC1: unreachable base URL fails', async () => {
  const b = await serve(goodViz, []);
  const r = await new Promise((ok) => execFile('python3', ['-I', SCRIPT, 'http://127.0.0.1:1', '--vizneo-url', url(b)],
    { env: { PATH: process.env.PATH }, timeout: 60000 }, (err) => ok(err ? 1 : 0)));
  b.close();
  assert.notEqual(r, 0);
});
test('AC2: only GET, no auth headers, runs with an empty environment', async () => {
  const r = await run(goodSite, goodViz);
  const all = [...r.siteLog, ...r.vizLog];
  assert.ok(all.length >= 4);
  assert.deepEqual([...new Set(all.map((q) => q.method))], ['GET']);
  for (const q of all) for (const h of ['authorization', 'cookie', 'x-api-key']) assert.equal(q.headers[h], undefined, h);
  assert.equal(r.code, 0);
});
test('AC2: deploy notes reference the script', () => {
  const f = new URL('../docs/bot-blog-deploy.md', import.meta.url);
  assert.ok(existsSync(f));
  assert.match(readFileSync(f, 'utf8'), /smoke_botblog/);
});
test('AC2: script source has no write verbs or secret reads', () => {
  const src = readFileSync(SCRIPT, 'utf8');
  assert.doesNotMatch(src, /\b(POST|PUT|DELETE|PATCH)\b/);
  assert.doesNotMatch(src, /os\.environ|getenv|Authorization/i);
});
