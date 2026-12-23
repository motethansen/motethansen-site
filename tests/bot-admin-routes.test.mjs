// Bot-post owner routes: auth, list paging, editor, version-checked writes, authenticated image route, no public leak.
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { signSession, SESSION_COOKIE } from "../shared/admin-core.js";
import { makeEnv } from "./helpers.mjs";

const POST = "b".repeat(16), SHA = "a".repeat(64), KEY = `bot-images/${POST}/${SHA}.png`;
const SHA2 = "c".repeat(64), KEY2 = `bot-images/${POST}/${SHA2}.png`;

function seed(n = 1) {
  const env = makeEnv();
  const add = (id, slug, o = {}) => env.DB.raw.prepare(`INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt,
    src_body_md, src_citations, src_ai_label, src_disclaimer, src_author_label, src_image_path, src_word_count, slug, title, summary, excerpt, body_md,
    citations, status, source_hash, has_newer_source, created_at, updated_at, last_checked_at)
    VALUES (?,1,?,?,?,?,?,'[]','a','d','l',?,1,?,?,'s','e','Mine body','[]',?,'h',?,?,?,1)`)
    .run(id, o.src || slug, "Molbot title", "s", "e", "Molbot body", o.imgPath ?? null, slug, o.title || `Title ${slug}`, o.status || "draft", o.newer ? 1 : 0, o.at ?? 1000, 1);
  for (let i = 0; i < n; i++) add(`id${String(i).padStart(3, "0")}`, `post-${i}`, { at: 1000 + i });
  return { env, add };
}
const cookie = async () => `${SESSION_COOKIE}=${await signSession(makeEnv().ADMIN_SESSION_SECRET, "michael", Math.floor(Date.now() / 1000))}`;
const get = async (env, path, auth = true) => route(new Request(`https://motethansen.com${path}`, { headers: auth ? { cookie: await cookie() } : {} }), env);
const post = async (env, path, fields, auth = true) => route(new Request(`https://motethansen.com${path}`, {
  method: "POST", body: new URLSearchParams(fields),
  headers: { origin: "https://motethansen.com", ...(auth ? { cookie: await cookie() } : {}) },
}), env);
const row = (env, id) => env.DB.raw.prepare("SELECT * FROM bot_posts WHERE molbot_id = ?").get(id);

test("unauthenticated requests get the same response as other admin routes", async () => {
  const { env } = seed();
  const other = await get(env, "/api/admin/articles", false);
  for (const [m, p] of [["GET", "/api/admin/bot-posts"], ["GET", "/api/admin/bot-posts/id000"], ["GET", "/api/admin/bot-posts/id000/image"],
    ["GET", "/api/admin/bot-posts/id000/failures"], ["POST", "/api/admin/bot-posts/id000/save"]]) {
    const r = m === "GET" ? await get(env, p, false) : await post(env, p, { version: "1" }, false);
    assert.equal(r.status, other.status);
    assert.equal(await r.text(), await other.clone().text());
  }
  assert.equal(row(env, "id000").version, 1);
});

test("list: 20 per page, newest first, pager and flags", async () => {
  const { env, add } = seed(25);
  add("zzz", "flagged", { newer: 1, at: 5000 });
  env.DB.raw.prepare("INSERT INTO bot_failures (src_slug, fail_count, last_checked_at) VALUES ('post-3', 2, 1)").run();
  let t = await (await get(env, "/api/admin/bot-posts")).text();
  assert.equal((t.match(/<tr><td>/g) || []).length, 20);
  assert.ok(t.indexOf("flagged") < t.indexOf("Title post-24"));
  assert.match(t, /newer from molbot/); assert.match(t, /from molbot/); assert.match(t, /\?page=2/); assert.doesNotMatch(t, />Newer</);
  t = await (await get(env, "/api/admin/bot-posts?page=2")).text();
  assert.equal((t.match(/<tr><td>/g) || []).length, 6);
  assert.match(t, /1 failure|2 failures/); assert.match(t, />Newer</); assert.doesNotMatch(t, />Older</);
  assert.equal((await get(env, "/api/admin/bot-posts?page=3")).status, 404);
  assert.equal((await get(env, "/api/admin/bot-posts?page=0")).status, 404);
});

test("save: version checked; 409 re-renders stored values plus the typed text", async () => {
  const { env } = seed();
  let r = await post(env, "/api/admin/bot-posts/id000/save", { version: "1", title: "New", slug: "new-slug", body: "New body" });
  assert.equal(r.status, 303);
  assert.equal(row(env, "id000").title, "New"); assert.equal(row(env, "id000").version, 2);
  r = await post(env, "/api/admin/bot-posts/id000/save", { version: "1", title: "Lost?", slug: "lost-slug", body: "Typed text" });
  assert.equal(r.status, 409);
  const t = await r.text();
  assert.match(t, /This post changed since you opened it/); assert.match(t, /<h1>New<\/h1>/); assert.match(t, /name="title" value="Lost\?"/); assert.match(t, /<textarea[^>]*>Typed text<\/textarea>/); assert.match(t, /Your unsaved text/);
  assert.equal(row(env, "id000").title, "New");
  r = await post(env, "/api/admin/bot-posts/id000/save", { version: "2", title: "", slug: "x", body: "b" });
  assert.equal(r.status, 400);
  assert.equal(row(env, "id000").version, 2);
});

test("publish, unpublish; publish needs the current version", async () => {
  const { env } = seed();
  assert.equal((await post(env, "/api/admin/bot-posts/id000/publish", { version: "9", title: "T", slug: "post-0", body: "Mine body" })).status, 409);
  assert.equal(row(env, "id000").status, "draft");
  assert.equal((await post(env, "/api/admin/bot-posts/id000/publish", { version: "1", title: "Title post-0", slug: "post-0", body: "Mine body" })).status, 303);
  assert.equal(row(env, "id000").status, "published");
  assert.equal((await post(env, "/api/admin/bot-posts/id000/unpublish", {})).status, 303);
  assert.equal(row(env, "id000").status, "unpublished");
});

test("use molbot's version and keep mine; R2 delete happens in the request", async () => {
  const s = seed(0); s.add("m1", "m-one", { newer: 1, imgPath: "p.png" });
  const e = s.env;
  e.DB.raw.prepare("INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, has_newer_source, created_at, updated_at) VALUES ('m1','p',?,1,?,'draft',1,1,1)").run(KEY2, KEY);
  const deleted = [];
  e.MEDIA.delete = async k => { deleted.push(k); };
  assert.equal((await post(e, "/api/admin/bot-posts/m1/use-molbot", { version: "7" })).status, 409);
  assert.deepEqual(deleted, []);
  assert.equal((await post(e, "/api/admin/bot-posts/m1/use-molbot", { version: "1" })).status, 303);
  assert.equal(row(e, "m1").body_md, "Molbot body"); assert.equal(row(e, "m1").has_newer_source, 0);
  assert.deepEqual(deleted, [KEY]);
  assert.equal(e.DB.raw.prepare("SELECT key FROM bot_images").get().key, KEY2);
  e.DB.raw.prepare("UPDATE bot_posts SET has_newer_source = 1").run();
  assert.equal((await post(e, "/api/admin/bot-posts/m1/keep-mine", { version: "2" })).status, 303);
  assert.equal(row(e, "m1").has_newer_source, 0); assert.equal(row(e, "m1").body_md, "Molbot body");
});

test("editor shows both buttons while a newer flag is set", async () => {
  const { env, add } = seed(0);
  add("m1", "m-one", { newer: 1 });
  const t = await (await get(env, "/api/admin/bot-posts/m1")).text();
  assert.match(t, /Use molbot's version/); assert.match(t, /Keep mine/);
  assert.equal((await get(env, "/api/admin/bot-posts/nope")).status, 404);
});

test("image route streams only after auth, only bot keys; nothing public", async () => {
  const { env, add } = seed(0);
  add("m1", "m-one", { status: "draft", imgPath: "p.png" });
  env.DB.raw.prepare("INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, created_at, updated_at) VALUES ('m1','p',?,1,?,'draft',1,1)").run(KEY2, KEY);
  env.MEDIA.m.set(KEY, { bytes: new Uint8Array([1, 2, 3]), httpMetadata: { contentType: "image/png" } });
  env.MEDIA.m.set(KEY2, { bytes: new Uint8Array([4]), httpMetadata: { contentType: "image/png" } });
  let r = await get(env, "/api/admin/bot-posts/m1/image");
  assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "image/png");
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [1, 2, 3]);
  r = await get(env, "/api/admin/bot-posts/m1/image?src=1");
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [4]);
  assert.equal((await get(env, "/api/admin/bot-posts/m1/image", false)).status, 401);
  // a draft's image is not public in any path
  for (const p of [`/blog/_img/${POST}/${SHA}.png`, `/media/${KEY}`, `/${KEY}`, "/blog/m-one", "/blog", "/writing/index.json"]) {
    const x = await route(new Request(`https://motethansen.com${p}`), env);
    const t = await x.text();
    assert.ok(x.status !== 200 || !/Title m-one|m-one/.test(t), p);
    assert.ok(!(x.headers.get("content-type") || "").startsWith("image/"), p);
  }
});

test("hosts that are not a site get 404 after auth", async () => {
  const { env } = seed();
  const r = await route(new Request("https://example.test/api/admin/bot-posts", { headers: { cookie: await cookie() } }), env);
  assert.equal(r.status, 404);
});

const addImage = (env, o) => env.DB.raw.prepare(`INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, has_newer_source, created_at, updated_at)
  VALUES (?, 'x.png', ?, 1, ?, 'draft', ?, 1, 1)`).run(POST, o.srcKey ?? null, o.key ?? null, o.newer ? 1 : 0);
const imgs = t => (t.match(/<img [^>]*>/g) || []);

test("editor preview: removed image disappears and added image shows after 'Use molbot's version'", async () => {
  // molbot removed the image: src_image_path NULL, served key set
  let { env, add } = seed(0);
  add(POST, "has-img", { newer: 1 }); addImage(env, { key: KEY, newer: true });
  let t = await (await get(env, `/api/admin/bot-posts/${POST}`)).text();
  assert.ok(imgs(t).length >= 1); assert.match(t, /bot-posts\/b+\/image"/); assert.doesNotMatch(t, /style="/);
  assert.equal((await post(env, `/api/admin/bot-posts/${POST}/use-molbot`, { version: "1" })).status, 303);
  t = await (await get(env, `/api/admin/bot-posts/${POST}`)).text();
  assert.equal(imgs(t).length, 0);
  // molbot added an image: src_key set, served key empty
  ({ env, add } = seed(0));
  add(POST, "no-img", { newer: 1, imgPath: "x.png" }); addImage(env, { srcKey: KEY2, newer: true });
  t = await (await get(env, `/api/admin/bot-posts/${POST}`)).text();
  assert.match(t, /image\?src=1/);
  await post(env, `/api/admin/bot-posts/${POST}/use-molbot`, { version: "1" });
  t = await (await get(env, `/api/admin/bot-posts/${POST}`)).text();
  assert.equal(imgs(t).length, 1); assert.doesNotMatch(t, /src=1/);
});

test("title-only save keeps an unchanged short or reserved slug; a changed slug is checked", async () => {
  const { env, add } = seed(0);
  add("s1", "ab"); add("s2", "page");
  for (const [id, slug] of [["s1", "ab"], ["s2", "page"]]) {
    const r = await post(env, `/api/admin/bot-posts/${id}/save`, { version: "1", title: "Only title", slug, body: "Mine body" });
    assert.equal(r.status, 303); assert.equal(row(env, id).title, "Only title"); assert.equal(row(env, id).slug, slug);
  }
  assert.equal((await post(env, "/api/admin/bot-posts/s1/save", { version: "2", title: "t", slug: "zz", body: "b" })).status, 400);
  assert.equal((await post(env, "/api/admin/bot-posts/s1/save", { version: "2", title: "t", slug: "_img", body: "b" })).status, 400);
});

test("publish while the newer flag is set publishes the owner's version, flag left as is", async () => {
  const { env, add } = seed(0);
  add(POST, "flagged", { newer: 1 }); addImage(env, { key: KEY, newer: true });
  assert.equal((await post(env, `/api/admin/bot-posts/${POST}/publish`, { version: "1", title: "Title flagged", slug: "flagged", body: "Mine body" })).status, 303);
  const r = row(env, POST);
  assert.equal(r.status, "published"); assert.equal(r.has_newer_source, 1); assert.equal(r.body_md, "Mine body");
  const t = await (await get(env, `/api/admin/bot-posts/${POST}`)).text();
  assert.match(t, /Use molbot's version/); assert.match(t, /Keep mine/); assert.match(t, /name="version" value="2"/);
});

test("renamed address: the old (molbot) address redirects through the public route", async () => {
  const { env, add } = seed(0);
  add(POST, "molbot-address");
  await post(env, `/api/admin/bot-posts/${POST}/publish`, { version: "1", title: "Title molbot-address", slug: "molbot-address", body: "Mine body" });
  await post(env, `/api/admin/bot-posts/${POST}/save`, { version: "2", title: "T", slug: "my-address", body: "b" });
  assert.equal(row(env, POST).src_slug, "molbot-address");
  const pub = p => route(new Request(`https://motethansen.com${p}`), env);
  const r = await pub("/blog/molbot-address");
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog/my-address");
  assert.equal((await pub("/blog/my-address")).status, 200);
  await post(env, `/api/admin/bot-posts/${POST}/save`, { version: "3", title: "T", slug: "third-address", body: "b" });
  assert.equal((await pub("/blog/my-address")).status, 404);
  assert.equal((await pub("/blog/molbot-address")).headers.get("location"), "/blog/third-address");
});

// Regression: the pages are plain HTML forms. With Referrer-Policy "no-referrer" a browser sends "Origin: null" on a same-origin form POST,
// so the site's own same-origin check refused every Save and Publish ("Bad origin."). "same-origin" sends the real Origin and still leaks nothing.
test("pages that carry forms let the browser send Origin on a same-origin POST", async () => {
  const { env } = seed();
  for (const path of ["/api/admin/bot-posts", "/api/admin/bot-posts/id000"]) {
    const r = await get(env, path);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("referrer-policy"), "same-origin", path);
  }
  const r = await route(new Request("https://motethansen.com/api/admin/bot-posts/id000/publish", {
    method: "POST", body: new URLSearchParams({ version: "1" }), headers: { origin: "null", cookie: await cookie() },
  }), env);
  assert.equal(r.status, 403); // a null origin is still refused
  assert.equal(row(env, "id000").status, "draft");
});
