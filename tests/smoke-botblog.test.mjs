import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(new URL("../scripts/smoke_botblog.py", import.meta.url));

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () =>
      resolve({ server, url: `http://127.0.0.1:${server.address().port}` }));
  });
}

function good(req, res) {
  const html = (code, body) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8" }); res.end(body); };
  if (req.method !== "GET") return html(405, "no");
  if (req.url === "/blog") return html(200, "<h1>Bot blog</h1>");
  if (req.url === "/writing") return html(200, "<h1>Writing</h1>");
  return html(404, "<h1>Not found</h1>");
}

// vizneo mimic: /blog is not specially served (404 like any unknown path), /writing is 200.
function vizneo(req, res) {
  const html = (code, body) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8" }); res.end(body); };
  if (req.url === "/writing") return html(200, "<h1>Writing</h1>");
  return html(404, "<h1>Not found</h1>");
}

// spawnSync would block this process's event loop and hang the in-process servers.
// Vizneo mimic: it has its own blog (VZ-026), an unknown post is 404.
function vizneoGood(req, res) {
  const html = (code, body) => { res.writeHead(code, { "content-type": "text/html; charset=utf-8" }); res.end(body); };
  if (req.url === "/blog") return html(200, "<h1>Blog</h1><span>Written by AI</span>");
  if (req.url === "/writing") return html(200, "<h1>Writing</h1>");
  return html(404, "<h1>Not found</h1>");
}

// Async spawn: spawnSync would block the event loop that serves the local test servers.
function run(...args) {
  return new Promise((resolve) => {
    const p = spawn("python3", [SCRIPT, ...args]);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (out += d));
    p.on("close", (status) => resolve({ status, out }));
  });
}

test("passes against a conforming server", async () => {
  const { server, url } = await serve(good);
  const viz = await serve(vizneoGood);
  try {
    const r = await run(url, "--vizneo-url", viz.url);
    assert.equal(r.status, 0, r.out);
    assert.equal((r.out.match(/^PASS /gm) || []).length, 5, r.out);
  } finally { server.close(); viz.server.close(); }
});

test("fails when vizneo has no blog", async () => {
  const { server, url } = await serve((req, res) => {
    if (req.url === "/blog") { res.writeHead(200, { "content-type": "text/html" }); return res.end("Bot blog"); }
    good(req, res);
  });
  const viz = await serve((req, res) => {
    res.writeHead(404, { "content-type": "text/html" }); res.end("x");
  });
  try {
    const r = await run(url, "--vizneo-url", viz.url);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL vizneo-blog /);
  } finally { server.close(); viz.server.close(); }
});

test("fails on wrong content-type", async () => {
  const { server, url } = await serve((req, res) => {
    if (req.url === "/blog") { res.writeHead(200, { "content-type": "application/json" }); return res.end("Bot blog"); }
    good(req, res);
  });
  const viz = await serve(vizneoGood);
  try {
    const r = await run(url, "--vizneo-url", viz.url);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL blog-index .*content-type=application\/json/);
  } finally { server.close(); viz.server.close(); }
});

test("does not follow redirects", async () => {
  const { server, url } = await serve((req, res) => {
    if (req.url === "/blog") { res.writeHead(301, { location: "/elsewhere", "content-type": "text/html" }); return res.end(); }
    good(req, res);
  });
  const viz = await serve(vizneoGood);
  try {
    const r = await run(url, "--vizneo-url", viz.url);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL blog-index .*status=301/);
  } finally { server.close(); viz.server.close(); }
});

test("network error is a FAIL, not a crash", async () => {
  const { server, url } = await serve(good);
  server.close();
  const r = await run(url, "--vizneo-url", url);
  assert.equal(r.status, 1, r.out);
  assert.match(r.out, /FAIL/);
});

test("bad usage exits 2", () => {
  const r = spawnSync("python3", [SCRIPT], { encoding: "utf8" });
  assert.equal(r.status, 2);
  const r2 = spawnSync("python3", [SCRIPT, "not-a-url"], { encoding: "utf8" });
  assert.equal(r2.status, 2);
});

test("a deceptive content-type prefix (text/html-not-html) fails", async () => {
  const bad = (req, res) => {
    const body = req.url === "/blog" ? "<h1>Bot blog</h1>" : "x";
    res.writeHead(req.url === "/blog" ? 200 : 404, { "content-type": "text/html-not-html" });
    res.end(body);
  };
  const { server, url } = await serve(bad);
  const viz = await serve(vizneoGood);
  try {
    const r = await run(url, "--vizneo-url", viz.url);
    assert.equal(r.status, 1, r.out);
    assert.match(r.out, /FAIL blog-index/, r.out);
  } finally { server.close(); viz.server.close(); }
});

test("sends a browser-like User-Agent, not Python's default", async () => {
  const seen = [];
  const spy = (req, res) => { seen.push(req.headers["user-agent"] || ""); good(req, res); };
  const { server, url } = await serve(spy);
  const viz = await serve(vizneoGood);
  try {
    const r = await run(url, "--vizneo-url", viz.url);
    assert.equal(r.status, 0, r.out);
    assert.ok(seen.length >= 2, "server saw requests");
    for (const ua of seen) assert.match(ua, /^Mozilla\/5\.0/, ua);
    assert.ok(!seen.some((ua) => /Python-urllib/.test(ua)));
  } finally { server.close(); viz.server.close(); }
});
