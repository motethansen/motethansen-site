// Owner actions on bot posts. D1 is node:sqlite loaded with the real migrations; R2 is an in-memory stub.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import {
  validateBotPostSave, validateBotSlug, saveBotPost, setPublished, keepMine, useMolbotVersion, listBotPosts, BOT_SLUG_RULE,
} from "../src/lib/bot-post-admin.js";

const DIR = new URL("../workers/articles/migrations/", import.meta.url);
const RESERVED = ["admin", "api", "media"];

function d1() {
  const sqlite = new DatabaseSync(":memory:");
  for (const f of readdirSync(DIR).filter(f => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(new URL(f, DIR), "utf8"));
  const wrap = sql => {
    let args = [];
    const st = {
      bind: (...a) => { args = a; return st; },
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...args).changes) } }),
      first: async () => sqlite.prepare(sql).get(...args) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...args) }),
    };
    return st;
  };
  return {
    sqlite,
    prepare: wrap,
    batch: async stmts => {
      sqlite.exec("BEGIN");
      try { const out = []; for (const s of stmts) out.push(await s.run()); sqlite.exec("COMMIT"); return out; }
      catch (e) { sqlite.exec("ROLLBACK"); throw e; }
    },
  };
}

function r2(events, { failDelete = false } = {}) {
  return { async delete(key) { events.push(["r2-delete", key]); if (failDelete) throw new Error("boom"); } };
}

function seed(db, o = {}) {
  const p = {
    id: "m1", slug: "my-post", title: "Mine", body: "Mine body", src_title: "Molbot title", src_body: "Molbot body",
    src_image_path: "img.png", status: "draft", newer: 0, ...o,
  };
  db.sqlite.prepare(`INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md,
    src_citations, src_ai_label, src_disclaimer, src_author_label, src_image_path, src_image_alt, src_word_count, slug, title, summary,
    excerpt, body_md, citations, image_alt, status, source_hash, has_newer_source, created_at, updated_at, last_checked_at)
    VALUES (?, 1, ?, ?, 'ss', 'se', ?, '[]', 'a', 'd', 'l', ?, 'src alt', 1, ?, ?, 's', 'e', ?, '[]', 'my alt', ?, 'h', ?, 1, 1, 1)`)
    .run(p.id, p.src_slug ?? p.slug, p.src_title, p.src_body, p.src_image_path, p.slug, p.title, p.body, p.status, p.newer);
  if (o.key !== undefined || o.src_key !== undefined) {
    db.sqlite.prepare(`INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, has_newer_source, created_at, updated_at)
      VALUES (?, 'img.png', ?, 10, ?, ?, ?, 1, 1)`).run(p.id, o.src_key ?? null, o.key ?? null, p.status, p.newer);
  }
  return p;
}
const post = (db, id = "m1") => db.sqlite.prepare("SELECT * FROM bot_posts WHERE molbot_id = ?").get(id);
const image = (db, id = "m1") => db.sqlite.prepare("SELECT * FROM bot_images WHERE molbot_id = ?").get(id);

test("slug rule constant and validators", () => {
  assert.equal(BOT_SLUG_RULE.min, 3);
  assert.equal(validateBotSlug("ab", { reserved: [] }).ok, false);
  assert.equal(validateBotSlug("admin", { reserved: RESERVED }).ok, false);
  assert.equal(validateBotSlug("Bad_Slug", { reserved: [] }).ok, false);
  assert.equal(validateBotSlug("good-slug", { reserved: RESERVED }).ok, true);
  assert.equal(validateBotPostSave({ title: " ", body: "x" }, { slug: "abc" }).ok, false);
  assert.equal(validateBotPostSave({ title: "t", body: "" }, { slug: "abc" }).ok, false);
  assert.equal(validateBotPostSave({ title: "t", body: "b", slug: "zz" }, { slug: "abc" }).ok, false);
});

test("stale version gives 409 and the first save's data is intact", async () => {
  const db = d1(); seed(db);
  const a = await saveBotPost(db, { id: "m1", version: 1, title: "First", body: "First body" }, 10);
  assert.deepEqual(a, { ok: true, version: 2 });
  const b = await saveBotPost(db, { id: "m1", version: 1, title: "Second", body: "Second body" }, 11);
  assert.equal(b.ok, false);
  assert.equal(b.status, 409);
  assert.equal(post(db).title, "First");
  assert.equal(post(db).body_md, "First body");
  assert.equal(post(db).version, 2);
});

test("title-only save works with a stored 2-character slug and a reserved slug", () => {
  for (const stored of ["ab", "admin"]) {
    assert.deepEqual(validateBotPostSave({ title: "New", body: "b", slug: stored }, { slug: stored, title: "Old", body: "b" }, { reserved: RESERVED }), { ok: true });
    assert.deepEqual(validateBotPostSave({ title: "New", body: "b" }, { slug: stored }, { reserved: RESERVED }), { ok: true });
  }
});

test("save with a stored short slug applies", async () => {
  const db = d1(); seed(db, { slug: "ab" });
  const r = await saveBotPost(db, { id: "m1", version: 1, title: "New", body: "b", slug: "ab" }, 10);
  assert.equal(r.ok, true);
  assert.equal(post(db).slug, "ab");
  assert.equal(post(db).owner_edited_at, 10);
});

test("a renamed slug leaves src_slug (the redirect source) alone; collisions are 409", async () => {
  const db = d1(); seed(db); seed(db, { id: "m2", slug: "other", src_slug: "other-src", status: "published" });
  db.sqlite.prepare("UPDATE bot_posts SET first_published_at = 5 WHERE molbot_id = 'm2'").run();
  assert.equal((await saveBotPost(db, { id: "m1", version: 1, title: "t", body: "b", slug: "renamed" }, 10)).ok, true);
  assert.equal((await saveBotPost(db, { id: "m1", version: 2, title: "t", body: "b", slug: "renamed-again" }, 11)).ok, true);
  assert.equal(post(db).src_slug, "my-post");
  assert.equal(post(db).slug, "renamed-again");
  const taken = await saveBotPost(db, { id: "m1", version: 3, title: "t", body: "b", slug: "other" }, 12);
  assert.equal(taken.status, 409);
  const redirect = await saveBotPost(db, { id: "m1", version: 3, title: "t", body: "b", slug: "other-src" }, 12);
  assert.equal(redirect.status, 409);
  assert.equal(post(db).version, 3);
});

test("useMolbotVersion deletes the old key only after the D1 write", async () => {
  const db = d1(); seed(db, { newer: 1, key: "bot-images/p/old.png", src_key: "bot-images/p/new.png" });
  const events = [];
  const bucket = { async delete(key) { events.push(["r2-delete", key, image(db).key]); } };
  const r = await useMolbotVersion(db, bucket, { id: "m1", version: 1 }, 20);
  assert.deepEqual(r, { ok: true, version: 2 });
  assert.deepEqual(events, [["r2-delete", "bot-images/p/old.png", "bot-images/p/new.png"]]); // D1 already holds the new key
  const p = post(db);
  assert.equal(p.title, "Molbot title");
  assert.equal(p.body_md, "Molbot body");
  assert.equal(p.has_newer_source, 0);
  assert.equal(image(db).has_newer_source, 0);
  assert.equal(p.image_alt, "src alt");
});

test("useMolbotVersion with a stale version writes nothing and deletes nothing", async () => {
  const db = d1(); seed(db, { newer: 1, key: "bot-images/p/old.png", src_key: "bot-images/p/new.png" });
  const events = [];
  const r = await useMolbotVersion(db, r2(events), { id: "m1", version: 7 }, 20);
  assert.equal(r.status, 409);
  assert.deepEqual(events, []);
  assert.equal(post(db).title, "Mine");
  assert.equal(image(db).key, "bot-images/p/old.png");
});

test("an R2 delete failure is logged and still returns ok", async () => {
  const db = d1(); seed(db, { newer: 1, key: "bot-images/p/old.png", src_key: "bot-images/p/new.png" });
  const logs = [];
  const r = await useMolbotVersion(db, r2([], { failDelete: true }), { id: "m1", version: 1 }, 20, (...a) => logs.push(a));
  assert.equal(r.ok, true);
  assert.deepEqual(logs, [["r2-delete-failed", { key: "bot-images/p/old.png", id: "m1" }]]);
  assert.equal(image(db).key, "bot-images/p/new.png");
});

test("an image added by molbot becomes live and nothing is deleted", async () => {
  const db = d1(); seed(db, { newer: 1, key: null, src_key: "bot-images/p/new.png" });
  const events = [];
  assert.equal((await useMolbotVersion(db, r2(events), { id: "m1", version: 1 }, 20)).ok, true);
  assert.equal(image(db).key, "bot-images/p/new.png");
  assert.deepEqual(events, []);
});

test("molbot removing the image clears the served key and deletes the object", async () => {
  const db = d1(); seed(db, { newer: 1, key: "bot-images/p/old.png", src_key: null, src_image_path: null });
  db.sqlite.prepare("UPDATE bot_posts SET src_image_path = NULL WHERE molbot_id = 'm1'").run();
  const events = [];
  assert.equal((await useMolbotVersion(db, r2(events), { id: "m1", version: 1 }, 20)).ok, true);
  assert.equal(image(db).key, null);
  assert.equal(post(db).image_alt, null);
  assert.deepEqual(events, [["r2-delete", "bot-images/p/old.png"]]);
});

test("keepMine clears the flags and leaves owner fields and the image alone", async () => {
  const db = d1(); seed(db, { newer: 1, key: "bot-images/p/old.png", src_key: "bot-images/p/new.png" });
  const before = post(db);
  const r = await keepMine(db, { id: "m1", version: 1 }, 30);
  assert.deepEqual(r, { ok: true, version: 2 });
  const after = post(db);
  for (const k of ["title", "body_md", "summary", "excerpt", "citations", "image_alt", "slug", "status", "owner_edited_at"]) assert.equal(after[k], before[k], k);
  assert.equal(after.has_newer_source, 0);
  assert.equal(image(db).key, "bot-images/p/old.png");
  assert.equal(image(db).has_newer_source, 0);
  assert.equal((await keepMine(db, { id: "m1", version: 1 }, 31)).status, 409);
});

test("publish with has_newer_source=1 publishes the owner's version unchanged", async () => {
  const db = d1(); seed(db, { newer: 1, key: "bot-images/p/old.png", src_key: "bot-images/p/new.png" });
  const r = await setPublished(db, { id: "m1", version: 1, published: true }, 40);
  assert.deepEqual(r, { ok: true, version: 2 });
  const p = post(db);
  assert.equal(p.status, "published");
  assert.equal(p.title, "Mine");
  assert.equal(p.body_md, "Mine body");
  assert.equal(p.has_newer_source, 1);
  assert.equal(p.first_published_at, 40);
  assert.equal(image(db).key, "bot-images/p/old.png");
  assert.equal(image(db).status, "published");
  assert.equal((await setPublished(db, { id: "m1", version: 1, published: true }, 41)).status, 409);
});

test("unpublish is not version-checked", async () => {
  const db = d1(); seed(db, { status: "published", key: "bot-images/p/a.png" });
  assert.equal((await setPublished(db, { id: "m1", version: 99, published: false }, 50)).ok, true);
  assert.equal(post(db).status, "unpublished");
  assert.equal(image(db).status, "unpublished");
});

test("listBotPosts: newest first, 20 per page, failure count by src_slug, page clamped", async () => {
  const db = d1();
  for (let i = 1; i <= 21; i++) {
    seed(db, { id: `m${String(i).padStart(2, "0")}`, slug: `post-${i}` });
    db.sqlite.prepare("UPDATE bot_posts SET created_at = ? WHERE molbot_id = ?").run(i, `m${String(i).padStart(2, "0")}`);
  }
  db.sqlite.prepare("INSERT INTO bot_failures (src_slug, fail_count, last_checked_at) VALUES ('post-21', 3, 1)").run();
  const p1 = await listBotPosts(db, { page: 0 });
  assert.equal(p1.page, 1);
  assert.equal(p1.rows.length, 20);
  assert.equal(p1.rows[0].slug, "post-21");
  assert.equal(p1.rows[0].fail_count, 3);
  assert.equal(p1.hasOlder, true);
  const p2 = await listBotPosts(db, { page: 2 });
  assert.equal(p2.rows.length, 1);
  assert.equal(p2.hasOlder, false);
});

// ---- editor and handler: Publish carries the typed edits (docs/bot-blog.md section 4) ----
import { botAdminRoute } from "../workers/articles/src/bot-admin.js";

const HOST = "https://motethansen.com";
async function send(db, action, fields, now = 60) {
  const body = new URLSearchParams(fields);
  const req = new Request(`${HOST}/api/admin/bot-posts/m1/${action}`, { method: "POST", body });
  const res = await botAdminRoute(req, { DB: db, MEDIA: r2([]) }, `bot-posts/m1/${action}`, now);
  return { res, html: await res.text() };
}

test("editor: Publish is a button of the editor form, Unpublish stays a separate takedown form", async () => {
  const db = d1(); seed(db);
  const html = await (await botAdminRoute(new Request(`${HOST}/api/admin/bot-posts/m1`), { DB: db }, "bot-posts/m1")).text();
  const main = html.match(/<form method="post" action="[^"]*\/save">[\s\S]*?<\/form>/)[0];
  assert.match(main, /name="title"/);
  assert.match(main, /name="version"/);
  assert.match(main, /formaction="[^"]*\/m1\/publish"/);
  assert.doesNotMatch(html, /<form[^>]*\/publish"/);
  db.sqlite.prepare("UPDATE bot_posts SET status = 'published'").run();
  const pub = await (await botAdminRoute(new Request(`${HOST}/api/admin/bot-posts/m1`), { DB: db }, "bot-posts/m1")).text();
  assert.match(pub, /<form[^>]*\/unpublish"/);
});

test("publish with edited title, body and address saves and publishes together, version bumped once", async () => {
  const db = d1(); seed(db, { key: "bot-images/p/a.png" });
  const { res } = await send(db, "publish", { version: "1", title: " New title ", slug: "new-address", body: "New body" });
  assert.equal(res.status, 303);
  const p = post(db);
  assert.equal(p.title, "New title");
  assert.equal(p.body_md, "New body");
  assert.equal(p.slug, "new-address");
  assert.equal(p.status, "published");
  assert.equal(p.version, 2);
  assert.equal(p.first_published_at, 60);
  assert.ok(p.owner_edited_at);
  assert.equal(image(db).status, "published");
});

test("publish with a stale version is 409, keeps the typed text in the form, and changes nothing", async () => {
  const db = d1(); seed(db, { key: "bot-images/p/a.png" });
  db.sqlite.prepare("UPDATE bot_posts SET version = 2").run();
  const before = post(db);
  const { res, html } = await send(db, "publish", { version: "1", title: "Typed title", slug: "typed-slug", body: "Typed body" });
  assert.equal(res.status, 409);
  assert.match(html, /This post changed since you opened it/);
  assert.match(html, /name="title" value="Typed title"/);
  assert.match(html, /name="slug" value="typed-slug"/);
  assert.match(html, /<textarea[^>]*>Typed body<\/textarea>/);
  assert.match(html, /Your unsaved text/);
  assert.match(html, /name="version" value="1"/); // resubmitting without a reload is refused again
  assert.deepEqual(post(db), before);
  assert.equal(image(db).status, "draft");
});

test("publish with an invalid new address saves nothing, publishes nothing, and keeps the typed text", async () => {
  const db = d1(); seed(db);
  const before = post(db);
  const { res, html } = await send(db, "publish", { version: "1", title: "Typed", slug: "Bad Slug!", body: "Typed body" });
  assert.equal(res.status, 400);
  assert.match(html, /address \(slug\)/);
  assert.match(html, /name="slug" value="Bad Slug!"/);
  assert.deepEqual(post(db), before);
  const empty = await send(db, "publish", { version: "1", title: "  ", slug: "my-post", body: "x" });
  assert.equal(empty.res.status, 400);
  assert.deepEqual(post(db), before);
  const taken = (seed(db, { id: "m2", slug: "other" }), await send(db, "publish", { version: "1", title: "T", slug: "other", body: "b" }));
  assert.equal(taken.res.status, 409);
  assert.deepEqual(post(db), before);
});

test("publish with a title-only change keeps a stored short slug", async () => {
  const db = d1(); seed(db, { slug: "ab" });
  const { res } = await send(db, "publish", { version: "1", title: "Better", slug: "ab", body: "Mine body" });
  assert.equal(res.status, 303);
  assert.equal(post(db).status, "published");
  assert.equal(post(db).slug, "ab");
});

test("unpublish follows the note: version-free takedown that does not save edits", async () => {
  const db = d1(); seed(db, { status: "published" });
  const { res } = await send(db, "unpublish", { version: "99", title: "Typed", slug: "typed", body: "Typed body" });
  assert.equal(res.status, 303);
  assert.equal(post(db).status, "unpublished");
  assert.equal(post(db).title, "Mine");
});

test("publish with has_newer_source=1 saves the typed text, keeps the flag, publishes the owner's version", async () => {
  const db = d1(); seed(db, { newer: 1, key: "bot-images/p/old.png", src_key: "bot-images/p/new.png" });
  const { res } = await send(db, "publish", { version: "1", title: "Mine", slug: "my-post", body: "Edited mine" });
  assert.equal(res.status, 303);
  const p = post(db);
  assert.equal(p.has_newer_source, 1);
  assert.equal(p.body_md, "Edited mine");
  assert.equal(p.status, "published");
  assert.equal(image(db).has_newer_source, 1);
  assert.equal(image(db).key, "bot-images/p/old.png");
});
