import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { makeEnv } from "./helpers.mjs";

const SHA = "a".repeat(64), POST = "b".repeat(16), KEY = `bot-images/${POST}/${SHA}.png`;
const SHA2 = "c".repeat(64), KEY2 = `bot-images/${POST}/${SHA2}.png`;

function seed(n = 0) {
  const env = makeEnv();
  const add = (id, slug, status, o = {}) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label, src_disclaimer, src_author_label,
      src_word_count, slug, title, summary, excerpt, body_md, citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,1,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,'h',?,1,1,1)`).run(
    id, o.src || slug, "t", "s", "e", "b", "[]", "a", "d", "au", slug, o.title || `Title ${slug}`, "sum", "ex",
    o.body || "Hello **world** <script>x</script>", o.cites || "[]", status, o.at ?? 1000);
  const img = (id, key, status) => env.DB.raw.prepare(
    "INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, created_at, updated_at) VALUES (?,?,?,?,?,?,1,1)").run(id, "p", key, 1, key, status);
  for (let i = 0; i < n; i++) add(`id${String(i).padStart(3, "0")}`, `post-${i}`, "published", { at: 1000 + i });
  return { env, add, img };
}
const get = (env, path, host = "motethansen.com") => route(new Request(`https://${host}${path}`), env);
const CSP = "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

test("list: empty state, newest first, 10 per page, pager links", async () => {
  let { env } = seed(0);
  let r = await get(env, "/blog");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /text\/html/);
  let t = await r.text();
  assert.match(t, /<h1>Bot blog<\/h1>/); assert.match(t, /No posts have been published/); assert.doesNotMatch(t, /class="pager"/);
  ({ env } = seed(25));
  r = await get(env, "/blog"); t = await r.text();
  assert.equal((t.match(/ data-post>/g) || []).length, 10);
  assert.ok(t.indexOf("/blog/post-24") < t.indexOf("/blog/post-23"));
  assert.match(t, /Older/); assert.doesNotMatch(t, />Newer</);
  t = await (await get(env, "/blog/page/3")).text();
  assert.equal((t.match(/ data-post>/g) || []).length, 5);
  assert.match(t, /Newer/); assert.doesNotMatch(t, />Older</);
  assert.equal(r.headers.get("content-security-policy"), CSP);
});

test("pages: 1 redirects, bad/out-of-range/page are real 404s", async () => {
  const { env } = seed(12);
  const r1 = await get(env, "/blog/page/1");
  assert.equal(r1.status, 301); assert.equal(r1.headers.get("location"), "/blog");
  for (const p of ["/blog/page/0", "/blog/page/abc", "/blog/page/3", "/blog/page/02", "/blog/page", "/blog/page/"]) {
    const r = await get(env, p);
    assert.equal(r.status, 404, p); assert.match(r.headers.get("content-type"), /text\/html/); assert.equal(r.headers.get("content-security-policy"), CSP);
  }
  assert.equal((await get(env, "/blog/page/2")).status, 200);
});

test("post page: labels, strict body, sources, 404s, redirects", async () => {
  const { env, add } = seed(0);
  add("p1", "hello-post", "published", { src: "orig-slug", cites: JSON.stringify([{ n: 2, url: "https://e.com/2", title: "Two" }, { n: 1, url: "javascript:x", title: "One" }]) });
  add("p2", "no-sources", "published");
  add("d1", "draft-post", "draft", { src: "draft-orig" });
  add("u1", "unpub-post", "unpublished", { src: "unpub-orig" });
  let r = await get(env, "/blog/hello-post"); let t = await r.text();
  assert.equal(r.status, 200);
  assert.ok(t.includes("Written by AI") && t.includes("molbot, an AI writer"));
  assert.ok(t.includes("This post was drafted by an AI bot and reviewed by the site owner before publishing. It is context, not investment advice."));
  assert.ok(!t.includes("<script>x"));
  assert.doesNotMatch(t, /<script/);
  assert.match(t, /<h2>Sources<\/h2><ol><li>One<\/li><li><a href="https:\/\/e.com\/2"/);
  assert.doesNotMatch(await (await get(env, "/blog/no-sources")).text(), /Sources/);
  for (const s of ["nope", "draft-post", "unpub-post", "draft-orig", "unpub-orig", "page", "_img"]) {
    r = await get(env, `/blog/${s}`);
    assert.equal(r.status, 404, s); assert.match(r.headers.get("content-type"), /text\/html/); assert.equal(r.headers.get("content-security-policy"), CSP);
  }
  r = await get(env, "/blog/orig-slug");
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog/hello-post");
  r = await get(env, "/blog/Hello-Post"); assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog/hello-post");
  r = await get(env, "/blog/hello-post/"); assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog/hello-post");
  env.DB.raw.prepare("UPDATE bot_posts SET status='unpublished' WHERE molbot_id='p1'").run();
  assert.equal((await get(env, "/blog/hello-post")).status, 404);
  assert.equal((await get(env, "/blog/orig-slug")).status, 404);
});

test("image route serves only the live image of a published post", async () => {
  const { env, add, img } = seed(0);
  add("p1", "with-img", "published"); img("p1", KEY, "published");
  add("d1", "draft-img", "draft"); const DK = `bot-images/${"d".repeat(16)}/${SHA}.png`; img("d1", DK, "draft");
  env.DB.raw.prepare("UPDATE bot_images SET src_key=? WHERE molbot_id='p1'").run(KEY2);
  for (const k of [KEY, KEY2, DK]) await env.MEDIA.put(k, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  const ok = await get(env, `/blog/_img/${POST}/${SHA}.png`);
  assert.equal(ok.status, 200); assert.equal(ok.headers.get("content-type"), "image/png");
  assert.equal(ok.headers.get("x-content-type-options"), "nosniff"); assert.ok(ok.headers.get("cache-control"));
  assert.match(await (await get(env, "/blog/with-img")).text(), new RegExp(`src="/blog/_img/${POST}/${SHA}.png"`));
  for (const p of [`/blog/_img/${POST}/${SHA2}.png`, `/blog/_img/${"d".repeat(16)}/${SHA}.png`, `/blog/_img/${POST}/${"e".repeat(64)}.png`, "/blog/_img/../media/x.png", `/blog/_img/%2e%2e/${SHA}.png`]) {
    assert.equal((await get(env, p)).status, 404, p);
  }
  env.DB.raw.prepare("UPDATE bot_posts SET status='unpublished' WHERE molbot_id='p1'").run();
  assert.equal((await get(env, `/blog/_img/${POST}/${SHA}.png`)).status, 404);
  env.DB.raw.prepare("UPDATE bot_posts SET status='published' WHERE molbot_id='p1'").run();
  await env.MEDIA.put(KEY, new Uint8Array([1]), { httpMetadata: { contentType: "image/svg+xml" } });
  assert.equal((await get(env, `/blog/_img/${POST}/${SHA}.png`)).status, 404);
});

test("a host that has no blog does not get the blog routes", async () => {
  const { env, add } = seed(0); add("p1", "hello-post", "published");
  const viz = await get(env, "/blog/hello-post", "example.test");
  const other = await get(env, "/nothing-here", "example.test");
  assert.equal(viz.status, 404); assert.equal(await viz.text(), await other.text());
  assert.equal(viz.headers.get("content-type"), other.headers.get("content-type"));
  assert.equal((await get(env, "/blog", "example.test")).status, 404);
});
