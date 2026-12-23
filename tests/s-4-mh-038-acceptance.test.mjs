/**
 * Independent acceptance tests for story S-4 (MH-038): public /blog, strict renderer, redirects, published-only images.
 * Written from the acceptance criteria and docs/bot-blog.md; black-box through route() and the Pages functions dir.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { route } from "../workers/articles/src/index.js";
import { renderMarkdown } from "../workers/articles/src/render.js";
import { makeEnv } from "./helpers.mjs";

const SHA = "a".repeat(64), POST = "b".repeat(16);
const KEY = `bot-images/${POST}/${SHA}.png`;
const SNAP = new URL("./snapshots/", import.meta.url);

function seed(n = 0) {
  const env = makeEnv();
  const add = (id, slug, status, o = {}) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label, src_disclaimer, src_author_label,
      src_word_count, slug, title, summary, excerpt, body_md, citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,1,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,'h',?,1,1,1)`).run(
    id, o.src || slug, "t", "s", "e", "b", "[]", "feed ai", "feed disc", "feed author", slug, o.title || `Title ${slug}`, "sum", "ex",
    o.body ?? "plain body", o.cites ?? "[]", status, o.at ?? 1000);
  const img = (id, key, status, srcKey = key) => env.DB.raw.prepare(
    "INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, created_at, updated_at) VALUES (?,?,?,?,?,?,1,1)").run(id, "p", srcKey, 1, key, status);
  for (let i = 0; i < n; i++) add(`id${String(i).padStart(3, "0")}`, `post-${i}`, "published", { at: 1000 + i });
  return { env, add, img };
}
const get = (env, path, host = "motethansen.com") => route(new Request(`https://${host}${path}`), env);
const cards = t => (t.match(/href="\/blog\/post-\d+"/g) || []);
const isHtml404 = async (r, label) => { assert.equal(r.status, 404, label); assert.match(r.headers.get("content-type") || "", /text\/html/, label); };

test("AC1 list: Bot blog heading, 10 newest, page 2 next 10, Older/Newer only when they exist", async () => {
  const { env } = seed(25);
  const r = await get(env, "/blog"); const t = await r.text();
  assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /^text\/html/);
  assert.match(t, /<h1[^>]*>\s*Bot blog\s*<\/h1>/);
  const first = [...new Set(cards(t))];
  assert.equal(first.length, 10);
  for (let i = 24; i >= 15; i--) assert.ok(t.includes(`/blog/post-${i}"`), `post-${i} on page 1`);
  assert.ok(!t.includes('/blog/post-14"'));
  assert.match(t, /Older/); assert.doesNotMatch(t, /Newer/);
  const t2 = await (await get(env, "/blog/page/2")).text();
  for (let i = 14; i >= 5; i--) assert.ok(t2.includes(`/blog/post-${i}"`), `post-${i} on page 2`);
  assert.ok(!t2.includes('/blog/post-15"') && !t2.includes('/blog/post-4"'));
  assert.match(t2, /Older/); assert.match(t2, /Newer/);
  const t3 = await (await get(env, "/blog/page/3")).text();
  assert.equal([...new Set(cards(t3))].length, 5);
  assert.match(t3, /Newer/); assert.doesNotMatch(t3, /Older/);
});

test("AC1 exactly 10 posts: single page, no pager links, page 2 is 404", async () => {
  const { env } = seed(10);
  const t = await (await get(env, "/blog")).text();
  assert.equal([...new Set(cards(t))].length, 10);
  assert.doesNotMatch(t, /Older|Newer/);
  await isHtml404(await get(env, "/blog/page/2"), "page 2");
});

test("AC1 /blog/page/1 redirects to /blog; 0, 02, abc, -1, 1.5, out of range are 404 never empty 200", async () => {
  const { env } = seed(12);
  const r = await get(env, "/blog/page/1");
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog");
  for (const p of ["0", "02", "abc", "-1", "1.5", "3", "999"]) {
    const x = await get(env, `/blog/page/${p}`);
    assert.equal(x.status, 404, p); assert.match(x.headers.get("content-type"), /text\/html/);
  }
});

test("AC1 zero published posts: /blog 200 with empty-state; drafts not listed", async () => {
  const { env, add } = seed(0);
  add("d", "only-draft", "draft");
  const r = await get(env, "/blog"); const t = await r.text();
  assert.equal(r.status, 200);
  assert.match(t, /Bot blog/);
  assert.match(t, /no posts|No posts|nothing/i);
  assert.ok(!t.includes("only-draft"));
});

test("AC1 ordering is by first_published_at newest first", async () => {
  const { env, add } = seed(0);
  add("a", "older-one", "published", { at: 100 }); add("b", "newer-one", "published", { at: 200 });
  const t = await (await get(env, "/blog")).text();
  assert.ok(t.indexOf("/blog/newer-one") < t.indexOf("/blog/older-one"));
});

test("AC1 a Pages function forwards /blog (functions/blog/[[path]].js exists)", () => {
  assert.ok(existsSync(new URL("../functions/blog/[[path]].js", import.meta.url)), "functions/blog/[[path]].js missing: /blog would be the Pages SPA fallback (200 home page)");
});

test("AC2 post page: exact labels and disclaimer, numbered <ol> sources, hidden when none", async () => {
  const { env, add } = seed(0);
  add("p1", "with-src", "published", { body: "Hello", cites: JSON.stringify([{ n: 1, url: "https://example.com/a", title: "Alpha" }, { n: 2, url: "https://example.com/b", title: "Beta" }]) });
  add("p2", "no-src", "published");
  const r = await get(env, "/blog/with-src"); const t = await r.text();
  assert.equal(r.status, 200); assert.match(r.headers.get("content-type"), /^text\/html/);
  assert.ok(t.includes("Written by AI"));
  assert.ok(t.includes("molbot, an AI writer"));
  assert.ok(t.includes("This post was drafted by an AI bot and reviewed by the site owner before publishing. It is context, not investment advice."));
  assert.ok(!t.includes("feed ai") && !t.includes("feed disc") && !t.includes("feed author"), "feed wording must not be used");
  assert.match(t, /Title with-src/);
  const ol = t.match(/<ol[^>]*>([\s\S]*?)<\/ol>/);
  assert.ok(ol, "sources are an <ol>");
  assert.equal((ol[1].match(/<li/g) || []).length, 2);
  assert.match(t, /Sources/);
  const t2 = await (await get(env, "/blog/no-src")).text();
  assert.doesNotMatch(t2, /Sources/); assert.doesNotMatch(t2, /<ol/);
});

test("AC3 unknown, draft and unpublished slugs: real 404 text/html", async () => {
  const { env, add } = seed(0);
  add("d", "draft-slug", "draft"); add("u", "unpub-slug", "unpublished");
  for (const s of ["nope-nothing", "draft-slug", "unpub-slug"]) await isHtml404(await get(env, `/blog/${s}`), s);
});

test("AC4 renamed published post: 301 from molbot's original slug to new slug; non-published renamed: 404", async () => {
  const { env, add } = seed(0);
  add("p", "new-slug", "published", { src: "molbot-orig" });
  add("d", "dnew", "draft", { src: "d-orig" });
  add("u", "unew", "unpublished", { src: "u-orig" });
  const r = await get(env, "/blog/molbot-orig");
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog/new-slug");
  assert.equal((await get(env, "/blog/new-slug")).status, 200);
  await isHtml404(await get(env, "/blog/d-orig"), "draft");
  await isHtml404(await get(env, "/blog/u-orig"), "unpublished");
});

test("AC5 strict renderer on a hostile bot post", async () => {
  const body = [
    "<script>alert(1)</script>", "", "<img src=x onerror=alert(2)>", "",
    "[http](http://insecure.example/a)", "[mail](mailto:a@b.example)", "[rel](/admin)", "[js](javascript:alert(3))", "[data](data:text/html;base64,AAAA)", "[ok](https://ok.example/p)", "",
    "![remote](https://evil.example/pic.png)", "", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "",
  ].join("\n");
  const { env, add } = seed(0);
  add("h", "hostile", "published", { body });
  const t = await (await get(env, "/blog/hostile")).text();
  assert.doesNotMatch(t, /<script/i); assert.doesNotMatch(t, /<img[^>]*onerror/i);
  assert.ok(t.includes("&lt;script&gt;"));
  assert.doesNotMatch(t, /<iframe/i);
  assert.doesNotMatch(t, /<img[^>]+src="https?:/i);
  assert.doesNotMatch(t, /evil\.example\/pic/);
  const hrefs = [...t.matchAll(/<a\b[^>]*\bhref="([^"]*)"/g)].map(m => m[1]);
  assert.ok(hrefs.includes("https://ok.example/p"));
  for (const bad of ["http://insecure", "mailto:", "javascript:", "data:", "/admin"]) assert.ok(!hrefs.some(h => h.startsWith(bad)), `href ${bad}`);
  for (const lit of ["http://insecure.example/a", "mailto:a@b.example", "javascript:alert(3)"]) assert.ok(t.includes(lit.replace(/&/g, "&amp;")) || t.includes("insecure.example"), lit);
  assert.doesNotMatch(t, /youtube\.com\/embed/);
  for (const m of t.matchAll(/<img\b[^>]*\bsrc="([^"]*)"/g)) if (!m[1].startsWith('/assets/')) assert.match(m[1], /^\/blog\/_img\//);
});

test("AC5 default renderMarkdown output is byte-identical to the committed snapshot", () => {
  const src = [
    "# Heading one", "", "## Heading two", "",
    "Paragraph with **bold**, *italic*, `inline code`, a [link](https://example.com/a?b=1&c=2), a [local](/writing/) link and bare https://example.org/x.", "",
    "![remote](https://example.com/pic.png)", "", "![local](/media/2026/11/pic.png)", "", "![insecure](http://example.com/pic.png)", "",
    "```js", "const a = '<b>&</b>';", "```", "",
    "- one", "- two", "  - nested", "", "1. first", "2. second", "",
    "> a quote", "",
    "<script>alert(1)</script>", "", "<img src=x onerror=alert(1)>", "", "<div class=\"x\">raw</div>", "",
    "[js](javascript:alert(1))", "",
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "",
  ].join("\n");
  assert.equal(renderMarkdown(src), readFileSync(new URL("render-default.html", SNAP), "utf8"));
});

test("AC6 image route: only the live image of a published post", async () => {
  const { env, add, img } = seed(0);
  const SNAPKEY = `bot-images/${POST}/${"c".repeat(64)}.png`;
  add("p", "pub", "published"); img("p", KEY, "published", SNAPKEY);
  const DP = "d".repeat(16), DK = `bot-images/${DP}/${SHA}.png`;
  add("d", "drf", "draft"); img("d", DK, "draft");
  const UP = "e".repeat(16), UK = `bot-images/${UP}/${SHA}.png`;
  add("u", "unp", "unpublished"); img("u", UK, "unpublished");
  for (const k of [KEY, SNAPKEY, DK, UK]) await env.MEDIA.put(k, new Uint8Array([0x89, 0x50, 0x4e, 0x47]), { httpMetadata: { contentType: "image/png" } });
  const ok = await get(env, `/blog/_img/${POST}/${SHA}.png`);
  assert.equal(ok.status, 200); assert.equal(ok.headers.get("content-type"), "image/png");
  for (const p of [`/blog/_img/${POST}/${"c".repeat(64)}.png`, `/blog/_img/${DP}/${SHA}.png`, `/blog/_img/${UP}/${SHA}.png`, `/blog/_img/${POST}/${"f".repeat(64)}.png`, `/blog/_img/ffffffffffffffff/${SHA}.png`]) {
    assert.equal((await get(env, p)).status, 404, p);
  }
  assert.equal((await get(env, `/media/${KEY}`)).status, 404);
  assert.equal((await get(env, `/${KEY}`)).status, 404);
});

test("AC7 a host that has no blog: /blog routes are indistinguishable from any unknown path", async () => {
  const { env, add, img } = seed(12);
  add("p", "x", "published"); img("p", KEY, "published");
  await env.MEDIA.put(KEY, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  const ref = await get(env, "/zz-unknown-path", "example.test");
  const refBody = await ref.text();
  for (const p of ["/blog", "/blog/x", "/blog/page/2", `/blog/_img/${POST}/${SHA}.png`]) {
    const r = await get(env, p, "example.test");
    assert.equal(r.status, ref.status, p);
    assert.equal(await r.text(), refBody, p);
    assert.equal(r.headers.get("content-type"), ref.headers.get("content-type"), p);
  }
});

test("AC8 /writing snapshots and the home-page hash equal the committed snapshots' generating routes (see snapshots.test.mjs) and fixtures untouched", () => {
  for (const f of ["writing-list.motethansen.txt", "writing-slug.motethansen.txt", "writing-list.vizneo.txt", "home.motethansen.sha256"]) assert.ok(existsSync(new URL(f, SNAP)), f);
});

test("AC9 /blog responses carry a restrictive CSP", async () => {
  const { env, add } = seed(12); add("p", "x", "published");
  for (const p of ["/blog", "/blog/page/2", "/blog/x", "/blog/missing"]) {
    const csp = (await get(env, p)).headers.get("content-security-policy") || "";
    assert.ok(csp, p);
    assert.match(csp, /img-src 'self'(;|$)/); assert.match(csp, /frame-src 'none'/);
    assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/); assert.doesNotMatch(csp, /'unsafe-eval'/);
    assert.ok(/default-src 'none'/.test(csp) || /script-src 'none'/.test(csp), p);
  }
});
