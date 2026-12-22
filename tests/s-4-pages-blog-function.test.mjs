/** functions/blog/[[path]].js: the Pages function that forwards /blog to the articles Worker (docs/bot-blog.md, top). */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { onRequest } from "../functions/blog/[[path]].js";

const FILE = new URL("../functions/blog/[[path]].js", import.meta.url);
function ctx(url, workerReply, method = "GET") {
  const seen = [];
  const env = { ARTICLES: { fetch: async req => { seen.push(req); return workerReply(req); } } };
  return { seen, context: { request: new Request(url, { method }), env, params: {}, next: () => { throw new Error("must not fall through to static"); } } };
}

test("the function file exists and never falls through to static", () => {
  assert.ok(existsSync(FILE));
  assert.doesNotMatch(readFileSync(FILE, "utf8"), /context\.next\(\)/);
});

test("forwards /blog, pages, slugs and images to the Worker with the request intact", async () => {
  for (const p of ["/blog", "/blog/page/2", "/blog/some-post", "/blog/_img/" + "a".repeat(16) + "/" + "b".repeat(64) + ".png"]) {
    const { seen, context } = ctx("https://motethansen.com" + p, () => new Response("worker says hi", { status: 200, headers: { "Content-Type": "text/html" } }));
    const res = await onRequest(context);
    assert.equal(res.status, 200, p);
    assert.equal(await res.text(), "worker says hi");
    assert.equal(seen.length, 1);
    assert.equal(new URL(seen[0].url).pathname, p);
    assert.equal(seen[0].method, "GET");
  }
});

test("a redirect from the Worker reaches the visitor unfollowed", async () => {
  const { seen, context } = ctx("https://motethansen.com/blog/page/1", () => new Response(null, { status: 301, headers: { Location: "/blog" } }));
  const res = await onRequest(context);
  assert.equal(res.status, 301);
  assert.equal(res.headers.get("location"), "/blog");
  assert.equal(seen.length, 1, "exactly one subrequest: the redirect was not followed");
  assert.equal(seen[0].redirect, "manual");
});

test("a Worker 404 stays a 404 text/html page (never the home page)", async () => {
  for (const method of ["GET", "HEAD"]) {
    const { context } = ctx("https://motethansen.com/blog/nope", () => new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain" } }), method);
    const res = await onRequest(context);
    assert.equal(res.status, 404);
    assert.match(res.headers.get("content-type"), /^text\/html/);
    if (method === "GET") assert.match(await res.text(), /Not found/);
  }
});
