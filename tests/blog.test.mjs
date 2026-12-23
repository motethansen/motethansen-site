import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { makeEnv } from "./helpers.mjs";

const SHA = "a".repeat(64), P = "b".repeat(16), KEY = `bot-images/${P}/${SHA}.png`;
const SHA2 = "c".repeat(64), KEY2 = `bot-images/${P}/${SHA2}.png`;

function seed(n = 0) {
  const env = makeEnv();
  const add = (id, slug, status, o = {}) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label, src_disclaimer, src_author_label,
      src_word_count, slug, title, summary, excerpt, body_md, citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,1,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,'h',?,1,1,1)`).run(
    id, o.src || slug, "t", "s", "e", "b", "[]", "a", "d", "au", slug, o.title || `Title ${slug}`, "sum", "ex",
    o.body || "Hello", o.cites || "[]", status, o.at ?? 1000);
  const img = (id, key, status) => env.DB.raw.prepare(
    "INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, created_at, updated_at) VALUES (?,?,?,?,?,?,1,1)").run(id, "p", key, 1, key, status);
  for (let i = 0; i < n; i++) add(`id${String(i).padStart(3, "0")}`, `post-${i}`, "published", { at: 1000 + i });
  return { env, add, img };
}
const get = (env, path, host = "motethansen.com") => route(new Request(`https://${host}${path}`), env);
const isHtml = r => assert.match(r.headers.get("content-type"), /^text\/html/);
const cards = t => (t.match(/ data-post>/g) || []).length;

async function expectOk(env, path) { const r = await get(env, path); assert.equal(r.status, 200, path); isHtml(r); return r.text(); }
async function expect404(env, path) { const r = await get(env, path); assert.equal(r.status, 404, path); isHtml(r); return r; }

test("pagination boundaries", async () => {
  let { env } = seed(0);
  let t = await expectOk(env, "/blog");
  assert.match(t, /Bot blog/); assert.match(t, /No posts have been published/);
  assert.doesNotMatch(t, /Older/); assert.doesNotMatch(t, /Newer/);

  ({ env } = seed(10));
  t = await expectOk(env, "/blog");
  assert.equal(cards(t), 10); assert.doesNotMatch(t, /Older/); assert.doesNotMatch(t, /Newer/);

  ({ env } = seed(11));
  t = await expectOk(env, "/blog");
  assert.equal(cards(t), 10); assert.match(t, /Older/); assert.doesNotMatch(t, /Newer/);
  assert.ok(t.includes("/blog/post-10") && !t.includes("/blog/post-0\""));
  t = await expectOk(env, "/blog/page/2");
  assert.equal(cards(t), 1); assert.match(t, /Newer/); assert.doesNotMatch(t, /Older/);
  assert.ok(t.includes("/blog/post-0\""));

  ({ env } = seed(20));
  t = await expectOk(env, "/blog/page/2");
  assert.equal(cards(t), 10); assert.match(t, /Newer/); assert.doesNotMatch(t, /Older/);
  await expect404(env, "/blog/page/3");

  ({ env } = seed(21));
  t = await expectOk(env, "/blog/page/2");
  assert.equal(cards(t), 10); assert.match(t, /Newer/); assert.match(t, /Older/);
  t = await expectOk(env, "/blog/page/3");
  assert.equal(cards(t), 1); assert.doesNotMatch(t, /Older/);
});

test("page 1 redirects and bad page numbers are 404 html", async () => {
  const { env } = seed(11);
  const r = await get(env, "/blog/page/1");
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog");
  for (const p of ["/blog/page/0", "/blog/page/3", "/blog/page/abc", "/blog/page/-1", "/blog/page"]) await expect404(env, p);
});

test("list shows only published posts, newest first", async () => {
  const { env, add } = seed(0);
  add("a1", "old-one", "published", { at: 100 }); add("a2", "new-one", "published", { at: 200 });
  add("a3", "a-draft", "draft", { at: 300 }); add("a4", "gone", "unpublished", { at: 400 });
  const t = await expectOk(env, "/blog");
  assert.match(t, /<h1>Bot blog<\/h1>/);
  assert.ok(t.indexOf("/blog/new-one") > 0 && t.indexOf("/blog/new-one") < t.indexOf("/blog/old-one"));
  assert.ok(!t.includes("a-draft") && !t.includes("/blog/gone"));
});

test("post page and 404s", async () => {
  const { env, add } = seed(0);
  add("p1", "hello", "published", { cites: JSON.stringify([{ n: 1, url: "https://e.com/1", title: "One" }, { n: 2, url: "https://e.com/2", title: "Two" }]) });
  add("p2", "plain", "published");
  add("d1", "drafty", "draft"); add("u1", "withdrawn", "unpublished");
  const t = await expectOk(env, "/blog/hello");
  assert.ok(t.includes("Written by AI") && t.includes("molbot, an AI writer"));
  assert.ok(t.includes("This post was drafted by an AI bot and reviewed by the site owner before publishing. It is context, not investment advice."));
  assert.match(t, /<ol><li><a href="https:\/\/e.com\/1"[^>]*>One<\/a><\/li><li><a href="https:\/\/e.com\/2"/);
  assert.doesNotMatch(await expectOk(env, "/blog/plain"), /Sources/);
  for (const s of ["nope", "drafty", "withdrawn"]) await expect404(env, `/blog/${s}`);
});

test("redirects: renamed, unpublished, case and trailing slash", async () => {
  const { env, add } = seed(0);
  add("p1", "new-name", "published", { src: "molbot-name" });
  add("d1", "draft-new", "draft", { src: "molbot-draft" });
  add("u1", "unpub-new", "unpublished", { src: "molbot-unpub" });
  let r = await get(env, "/blog/molbot-name");
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog/new-name");
  await expect404(env, "/blog/molbot-draft");
  await expect404(env, "/blog/molbot-unpub");
  for (const p of ["/blog/New-Name", "/blog/new-name/", "/blog/NEW-NAME/"]) {
    r = await get(env, p);
    assert.equal(r.status, 301, p); assert.equal(r.headers.get("location"), "/blog/new-name");
  }
  await expectOk(env, "/blog/new-name");
  env.DB.raw.prepare("UPDATE bot_posts SET status='unpublished' WHERE molbot_id='p1'").run();
  await expect404(env, "/blog/new-name"); await expect404(env, "/blog/molbot-name");
});

test("reserved word: slug 'page' never shadows the pager", async () => {
  const { env, add } = seed(11);
  add("pg", "page", "published", { at: 5000 });
  const t = await expectOk(env, "/blog/page/2");
  assert.equal(cards(t), 2);
  await expect404(env, "/blog/page");
});

test("strict renderer end to end", async () => {
  const { env, add } = seed(0);
  const body = [
    "<script>alert(1)</script>", "", "<img src=x onerror=alert(2)>", "",
    "[http](http://example.com/a) [mail](mailto:a@b.co) [rel](/admin) [js](javascript:alert(3)) [data](data:text/html,x) [ok](https://example.com/ok)", "",
    "![remote](https://evil.example/p.png)", "", "https://www.youtube.com/watch?v=abc123", "",
  ].join("\n");
  add("p1", "strict", "published", { body });
  const t = await expectOk(env, "/blog/strict");
  const main = t.slice(t.indexOf('class="article__body '), t.indexOf('class="bb-end"')); // the post body only, not the site header or footer
  assert.ok(!/<script/i.test(t)); assert.ok(!main.includes("<img src=x"));
  assert.ok(main.includes("&lt;script&gt;"));
  const hrefs = [...main.matchAll(/<a [^>]*href="([^"]*)"/g)].map(m => m[1]);
  assert.deepEqual(hrefs, ["https://example.com/ok"]);
  assert.ok(!/<iframe/i.test(t));
  for (const m of t.matchAll(/<img[^>]*src="([^"]*)"/g)) assert.ok(m[1].startsWith("/blog/_img/") || m[1].startsWith("/assets/"), m[1]);
  assert.ok(!t.includes("evil.example/p.png\""));
});

test("image route", async () => {
  const { env, add, img } = seed(0);
  add("p1", "live", "published"); img("p1", KEY, "published");
  env.DB.raw.prepare("UPDATE bot_images SET src_key=? WHERE molbot_id='p1'").run(KEY2);
  add("d1", "dr", "draft"); const DK = `bot-images/${"d".repeat(16)}/${SHA}.png`; img("d1", DK, "draft");
  add("u1", "un", "unpublished"); const UK = `bot-images/${"e".repeat(16)}/${SHA}.png`; img("u1", UK, "published");
  for (const k of [KEY, KEY2, DK, UK]) await env.MEDIA.put(k, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  const ok = await get(env, `/blog/_img/${P}/${SHA}.png`);
  assert.equal(ok.status, 200); assert.equal(ok.headers.get("content-type"), "image/png");
  for (const p of [`/blog/_img/${P}/${SHA2}.png`, `/blog/_img/${"d".repeat(16)}/${SHA}.png`, `/blog/_img/${"e".repeat(16)}/${SHA}.png`,
    `/blog/_img/${P}/${"f".repeat(64)}.png`, "/blog/_img/../admin", `/blog/_img/%2e%2e/${SHA}.png`, `/blog/_img/${P}/..%2f${SHA}.png`]) await expect404(env, p);
});

test("a host that has no blog is byte-identical to an unknown path", async () => {
  const { env, add, img } = seed(3); add("p1", "x", "published"); img("p1", KEY, "published");
  await env.MEDIA.put(KEY, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  const base = await get(env, "/no-such-path-xyz", "example.test");
  const baseText = await base.text();
  for (const p of ["/blog", "/blog/x", "/blog/page/2", `/blog/_img/${P}/${SHA}.png`]) {
    const r = await get(env, p, "example.test");
    assert.equal(r.status, base.status, p);
    assert.equal(r.headers.get("content-type"), base.headers.get("content-type"), p);
    assert.equal(await r.text(), baseText, p);
  }
});

test("CSP on list, post and 404", async () => {
  const { env, add } = seed(0); add("p1", "hello", "published");
  for (const [p, status] of [["/blog", 200], ["/blog/hello", 200], ["/blog/missing", 404], ["/blog/page/9", 404]]) {
    const r = await get(env, p);
    assert.equal(r.status, status, p); isHtml(r);
    const csp = r.headers.get("content-security-policy");
    assert.ok(csp.includes("img-src 'self'") && csp.includes("frame-src 'none'"), p);
    assert.doesNotMatch(csp, /script-src/);
    assert.doesNotMatch(await r.text(), /<script/i);
  }
});
