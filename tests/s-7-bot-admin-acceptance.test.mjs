// S-7 acceptance: bot-post admin against the real /api/admin routes, with D1 on node:sqlite and R2 in memory.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { route } from "../workers/articles/src/index.js";
import { signSession, SESSION_COOKIE } from "../shared/admin-core.js";
import { makeEnv } from "./helpers.mjs";

const SNAP = new URL("./snapshots/owner-article-list.txt", import.meta.url);
const SHA = "a".repeat(64), SHA2 = "c".repeat(64), POST = "b".repeat(16);
const KEY = `bot-images/${POST}/${SHA}.png`, KEY2 = `bot-images/${POST}/${SHA2}.png`;

const cookie = async () => `${SESSION_COOKIE}=${await signSession(makeEnv().ADMIN_SESSION_SECRET, "michael", Math.floor(Date.now() / 1000))}`;
const get = async (env, path, auth = true) => route(new Request(`https://motethansen.com${path}`, { headers: auth ? { cookie: await cookie() } : {} }), env);
const post = async (env, path, fields) => route(new Request(`https://motethansen.com${path}`, {
  method: "POST", body: new URLSearchParams(fields), headers: { origin: "https://motethansen.com", cookie: await cookie() },
}), env);
const row = (env, id) => env.DB.raw.prepare("SELECT * FROM bot_posts WHERE molbot_id = ?").get(id);

function addBot(env, id, slug, o = {}) {
  env.DB.raw.prepare(`INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations,
    src_ai_label, src_disclaimer, src_author_label, src_image_path, src_word_count, slug, title, summary, excerpt, body_md, citations, status, source_hash,
    has_newer_source, created_at, updated_at, last_checked_at) VALUES (?,1,?,?,?,?,?,'[]','a','d','l',?,1,?,?,'s','e','Mine body','[]',?,'h',?,?,?,1)`)
    .run(id, o.src || slug, "Molbot title", "s", "e", "Molbot body", o.imgPath ?? null, slug, o.title || `Title ${slug}`, o.status || "draft",
      o.newer ? 1 : 0, o.at ?? 1000, 1);
}
const addImage = (env, o) => env.DB.raw.prepare(`INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, has_newer_source, created_at, updated_at)
  VALUES (?, 'x.png', ?, 1, ?, 'draft', ?, 1, 1)`).run(POST, o.srcKey ?? null, o.key ?? null, o.newer ? 1 : 0);

function ownerEnv() {
  const env = makeEnv();
  [["alpha-post", "Alpha post", 300], ["beta-post", "Beta post", 200]].forEach(([slug, title, at], i) =>
    env.DB.raw.prepare(`INSERT INTO articles (id, slug, title, description, body_md, sites, status, published_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, '["motethansen"]', ?, ?, ?, ?)`).run(`00000000-0000-4000-8000-00000000000${i}`, slug, title, `About ${title}`, `Body ${i}`,
      i ? "draft" : "published", i ? null : at, at, at));
  return env;
}
const ownerList = async env => { const r = await get(env, "/api/admin/articles"); return `${r.status}\n${await r.text()}\n`; };

test("1. list: 20 per page (docs/bot-blog.md), status, from-molbot marker, newer flag, failures link", async () => {
  const env = makeEnv();
  for (let i = 0; i < 21; i++) addBot(env, `id${String(i).padStart(3, "0")}`, `post-${i}`, { at: 1000 + i, status: i === 5 ? "published" : "draft", newer: i === 20 });
  env.DB.raw.prepare("INSERT INTO bot_failures (src_slug, fail_count, last_checked_at) VALUES ('post-3', 1, 1)").run();
  const t = await (await get(env, "/api/admin/bot-posts")).text();
  assert.equal((t.match(/<tr><td>/g) || []).length, 20);
  assert.match(t, /published/); assert.match(t, /draft/); assert.match(t, /from molbot/); assert.match(t, /newer from molbot/);
  assert.match(t, /\?page=2/);
  const p2 = await (await get(env, "/api/admin/bot-posts?page=2")).text();
  assert.equal((p2.match(/<tr><td>/g) || []).length, 1);
  const failing = t.match(/href="([^"]*\/failures)"/);
  assert.ok(failing, "failures link on the page holding post-3");
  assert.equal((await get(env, failing[1])).status, 200);
});

test("2. the owner's article list is unchanged by the bot-post additions (snapshot from before them)", async () => {
  const before = await ownerList(ownerEnv());
  if (process.env.UPDATE_SNAPSHOTS === "1" && !existsSync(SNAP)) writeFileSync(SNAP, before);
  assert.equal(before, readFileSync(SNAP, "utf8"), "owner list snapshot changed");
  const env = ownerEnv();
  addBot(env, "m1", "bot-one", { status: "published" }); addBot(env, "m2", "bot-two", { newer: 1 });
  assert.equal(await ownerList(env), readFileSync(SNAP, "utf8"), "bot posts leaked into the owner list");
});

test("3. two saves with one version: second is 409 with a clear message, first save's data stays", async () => {
  const env = makeEnv(); addBot(env, "m1", "bot-one");
  assert.equal((await post(env, "/api/admin/bot-posts/m1/save", { version: "1", title: "First", slug: "first-slug", body: "First body" })).status, 303);
  const r = await post(env, "/api/admin/bot-posts/m1/save", { version: "1", title: "Second", slug: "second-slug", body: "Second body" });
  assert.equal(r.status, 409);
  assert.match(await r.text(), /changed since you opened it/);
  const p = row(env, "m1");
  assert.deepEqual([p.title, p.slug, p.body_md, p.version], ["First", "first-slug", "First body", 2]);
});

test("4. title-only save works with a 1-character or reserved slug; changed address follows the rule; invalid is rejected", async () => {
  const env = makeEnv(); addBot(env, "s1", "a"); addBot(env, "s2", "page");
  for (const [id, slug] of [["s1", "a"], ["s2", "page"]]) {
    const r = await post(env, `/api/admin/bot-posts/${id}/save`, { version: "1", title: "Only title", slug, body: "Mine body" });
    assert.equal(r.status, 303);
    assert.deepEqual([row(env, id).title, row(env, id).slug], ["Only title", slug]);
  }
  for (const bad of ["zz", "_img", "Bad Slug", "has_underscore"]) {
    assert.equal((await post(env, "/api/admin/bot-posts/s1/save", { version: "2", title: "t", slug: bad, body: "b" })).status, 400, bad);
  }
  assert.equal(row(env, "s1").slug, "a");
  assert.equal((await post(env, "/api/admin/bot-posts/s1/save", { version: "2", title: "t", slug: "new-address", body: "b" })).status, 303);
  assert.equal(row(env, "s1").slug, "new-address");
});

test("5. after a rename src_slug (molbot's original address) is kept and the old address redirects", async () => {
  const env = makeEnv(); addBot(env, "m1", "molbot-address");
  await post(env, "/api/admin/bot-posts/m1/publish", { version: "1", title: "Title molbot-address", slug: "molbot-address", body: "Mine body" });
  await post(env, "/api/admin/bot-posts/m1/save", { version: "2", title: "T", slug: "my-address", body: "b" });
  assert.equal(row(env, "m1").src_slug, "molbot-address");
  const r = await route(new Request("https://motethansen.com/blog/molbot-address"), env);
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog/my-address");
});

test("6. use molbot's version: image removed -> old R2 object deleted after D1 write; added -> live; delete failure logged, no rollback", async () => {
  const events = [];
  const env = makeEnv(); addBot(env, POST, "has-img", { newer: 1 }); addImage(env, { key: KEY, newer: true });
  env.MEDIA.delete = async k => { events.push(["r2", k, row(env, POST).has_newer_source]); };
  assert.equal((await post(env, `/api/admin/bot-posts/${POST}/use-molbot`, { version: "5" })).status, 409);
  assert.deepEqual(events, []);
  assert.equal((await post(env, `/api/admin/bot-posts/${POST}/use-molbot`, { version: "1" })).status, 303);
  assert.deepEqual(events, [["r2", KEY, 0]], "deleted only after D1 changed");
  const p = row(env, POST);
  assert.deepEqual([p.title, p.body_md, p.has_newer_source, p.version], ["Molbot title", "Molbot body", 0, 2]);
  assert.equal(env.DB.raw.prepare("SELECT key FROM bot_images").get().key, null);

  const e2 = makeEnv(); addBot(e2, POST, "no-img", { newer: 1, imgPath: "x.png" }); addImage(e2, { srcKey: KEY2, newer: true });
  e2.MEDIA.delete = async () => { throw new Error("never"); };
  assert.equal((await post(e2, `/api/admin/bot-posts/${POST}/use-molbot`, { version: "1" })).status, 303);
  assert.equal(e2.DB.raw.prepare("SELECT key FROM bot_images").get().key, KEY2);

  const e3 = makeEnv(); addBot(e3, POST, "fail-del", { newer: 1 }); addImage(e3, { key: KEY, newer: true });
  e3.MEDIA.delete = async () => { throw new Error("r2 down"); };
  const logged = []; const orig = console.error; console.error = (...a) => logged.push(a.join(" "));
  let r; try { r = await post(e3, `/api/admin/bot-posts/${POST}/use-molbot`, { version: "1" }); } finally { console.error = orig; }
  assert.equal(r.status, 303);
  assert.equal(row(e3, POST).body_md, "Molbot body"); assert.equal(row(e3, POST).has_newer_source, 0);
  assert.ok(logged.some(l => /r2-delete-failed/.test(l)), "failure logged");
});

test("7. keep mine clears the flag, owner fields and image unchanged", async () => {
  const env = makeEnv(); addBot(env, POST, "keep", { newer: 1, imgPath: "x.png" }); addImage(env, { key: KEY, srcKey: KEY2, newer: true });
  assert.equal((await post(env, `/api/admin/bot-posts/${POST}/keep-mine`, { version: "1" })).status, 303);
  const p = row(env, POST);
  assert.deepEqual([p.has_newer_source, p.title, p.body_md], [0, "Title keep", "Mine body"]);
  assert.equal(env.DB.raw.prepare("SELECT key FROM bot_images").get().key, KEY);
});

test("8. publishing with has_newer_source set publishes the owner's version", async () => {
  const env = makeEnv(); addBot(env, "m1", "flagged", { newer: 1 });
  assert.equal((await post(env, "/api/admin/bot-posts/m1/publish", { version: "1", title: "Title flagged", slug: "flagged", body: "Mine body" })).status, 303);
  const p = row(env, "m1");
  assert.deepEqual([p.status, p.title, p.body_md], ["published", "Title flagged", "Mine body"]);
  const t = await (await route(new Request("https://motethansen.com/blog/flagged"), env)).text();
  assert.match(t, /Title flagged/); assert.doesNotMatch(t, /Molbot title/);
});

test("9. unauthenticated bot routes match other admin routes; public pages show nothing unpublished", async () => {
  const env = makeEnv(); addBot(env, "m1", "secret-draft", { title: "Secret draft title" }); addBot(env, "m2", "gone-post", { status: "unpublished", title: "Gone title" });
  const other = await get(env, "/api/admin/articles", false);
  for (const p of ["/api/admin/bot-posts", "/api/admin/bot-posts/m1", "/api/admin/bot-posts/m1/image", "/api/admin/bot-posts/m1/image?src=1", "/api/admin/bot-posts/m1/failures"]) {
    const r = await get(env, p, false);
    assert.equal(r.status, other.status, p); assert.equal(await r.text(), await other.clone().text(), p);
  }
  for (const p of ["/blog", "/blog/secret-draft", "/blog/gone-post", "/writing/", "/writing/secret-draft/", "/writing/index.json", "/feed.xml", "/sitemap.xml"]) {
    const r = await route(new Request(`https://motethansen.com${p}`), env);
    assert.doesNotMatch(await r.text(), /Secret draft title|Gone title|secret-draft|gone-post/, p);
  }
});

test("10. cron race: a snapshot write between the read and 'Use molbot's version' gives 409 and keeps the owner's data", async () => {
  const env = makeEnv(); addBot(env, "m1", "race", { newer: 1 });
  await post(env, "/api/admin/bot-posts/m1/save", { version: "1", title: "Owner title", slug: "race", body: "Owner body" });
  const prepare = env.DB.prepare;
  let fired = false;
  env.DB.prepare = sql => {
    const st = prepare(sql);
    if (!fired && /AS src_image_path/.test(sql)) {
      const first = st.first;
      st.first = async () => {
        const out = await first();
        fired = true; // the importer's snapshot write lands right after the accept read the post
        env.DB.raw.prepare("UPDATE bot_posts SET src_title = 'Newer molbot', version = version + 1, has_newer_source = 1 WHERE molbot_id = 'm1'").run();
        return out;
      };
    }
    return st;
  };
  const r = await post(env, "/api/admin/bot-posts/m1/use-molbot", { version: "2" });
  assert.ok(fired);
  assert.equal(r.status, 409);
  const p = row(env, "m1");
  assert.deepEqual([p.title, p.body_md, p.version, p.has_newer_source], ["Owner title", "Owner body", 3, 1]);
});

test("11. preview uses the strict renderer (raw HTML and inline images inert); image is served only through the authenticated admin route", async () => {
  const env = makeEnv();
  addBot(env, POST, "strict-post");
  env.DB.raw.prepare("UPDATE bot_posts SET body_md = ? WHERE molbot_id = ?")
    .run("Hi <script>alert(1)</script> ![x](https://evil.example/p.png) <img src=x onerror=alert(2)>", POST);
  addImage(env, { key: KEY });
  await env.MEDIA.put(KEY, new Uint8Array([1, 2, 3]), { httpMetadata: { contentType: "image/png" } });
  const html = await (await get(env, `/api/admin/bot-posts/${POST}`)).text();
  const preview = html.slice(html.indexOf("<h2>Preview</h2>"));
  assert.doesNotMatch(preview, /<script|<img src="?x|evil\.example/);
  assert.match(html, /\/api\/admin\/bot-posts\/[^"]+\/image/);
  assert.equal((await get(env, `/api/admin/bot-posts/${POST}/image`)).status, 200);
  assert.notEqual((await get(env, `/api/admin/bot-posts/${POST}/image`, false)).status, 200);
  assert.notEqual((await route(new Request(`https://motethansen.com/media/${KEY}`), env)).status, 200);
});
