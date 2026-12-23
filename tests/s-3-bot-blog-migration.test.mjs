// S-3: 0004_bot_blog.sql only adds, and the article reads behind /writing and /api/writing return the same rows.
// The SQL is not copied here: it is recorded from the real handlers while they serve a request.
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import { route } from "../workers/articles/src/index.js";
import { onRequestGet as apiWriting } from "../functions/api/writing.js";

const DIR = new URL("../workers/articles/migrations/", import.meta.url);
const NEW = "0004_bot_blog.sql";
const read = f => readFileSync(new URL(f, DIR), "utf8");
const NEW_SQL = read(NEW);
const BOT_TABLES = ["bot_posts", "bot_images", "bot_failures"];

/** A database with every migration before the new one. */
function before() {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(DIR).filter(f => f.endsWith(".sql") && f < NEW).sort()) db.exec(read(f));
  return db;
}
const schema = db => db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name").all();

function seed(db) {
  const ins = db.prepare(`INSERT INTO articles (id, slug, title, description, body_md, cover, sites, status, published_at,
    created_at, updated_at, external_url, source, platform) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const both = '["motethansen","vizneo"]';
  ins.run("a1", "native-full", "Native with cover", "Described", "Body", "/media/2026/01/a.png", both, "published", 3000, 100, 100, null, null, null);
  // no cover or description: the list page reads the body of this one too
  ins.run("a2", "native-bare", "Native bare", "", "Opening words", null, both, "published", 2000, 100, 100, null, null, null);
  ins.run("a3", "ext-000000000001", "Linked out", "Elsewhere", "", null, both, "published", 1000, 100, 100, "https://example.com/p/one", "Vizneo Academy", "Substack");
  ins.run("a4", "a-draft", "Draft", "", "Hidden", null, both, "draft", null, 100, 100, null, null, null);
}

/** Serve both pages from `db`; returns what they answered and each articles query with the rows it read. */
async function readWriting(db) {
  const queries = [];
  const DB = {
    prepare(sql) {
      let args = [];
      const run = method => {
        const rows = db.prepare(sql)[method](...args);
        queries.push({ sql, args, rows });
        return rows;
      };
      const st = {
        bind: (...a) => { args = a; return st; },
        all: async () => ({ results: run("all") }),
        first: async () => run("get") ?? null,
      };
      return st;
    },
  };
  const env = { DB, ARTICLES: { fetch: url => route(new Request(url), { DB }) } };
  // /api/writing feeds the static /writing page on motethansen.com
  const api = await apiWriting({ request: new Request("https://motethansen.com/api/writing?all=1"), env });
  // the Worker renders /writing/ itself for vizneo.com
  const page = await route(new Request("https://vizneo.com/writing/"), env);
  assert.equal(api.status, 200);
  assert.equal(page.status, 200);
  return { api: await api.json(), page: await page.text(), queries };
}

test("S-3: /writing and /api/writing read identical rows before and after the migration", async () => {
  const db = before();
  seed(db);
  const was = await readWriting(db);
  assert.equal(was.api.total, 3);
  assert.ok(was.queries.length >= 3, "both list queries and the body read were recorded");
  for (const q of was.queries) assert.match(q.sql, /FROM articles/);
  const articlesSchema = schema(db);

  db.exec(NEW_SQL);

  assert.deepEqual(await readWriting(db), was);
  assert.deepEqual(schema(db).filter(o => !BOT_TABLES.includes(o.tbl_name)), articlesSchema);
});

test("S-3: the migration has no ALTER or DROP and only creates new objects", () => {
  const code = NEW_SQL.replace(/--.*$/gm, "");
  assert.doesNotMatch(code, /\b(ALTER|DROP)\b/i);
  const statements = code.split(";").map(s => s.trim()).filter(Boolean);
  assert.ok(statements.length);
  for (const s of statements) assert.match(s, /^CREATE\s+(UNIQUE\s+)?(TABLE|INDEX)\s+IF\s+NOT\s+EXISTS\s+bot_/i);

  const db = before();
  const old = new Set(schema(db).map(o => o.name));
  db.exec(NEW_SQL);
  const added = schema(db).filter(o => !old.has(o.name));
  assert.deepEqual(added.filter(o => o.type === "table").map(o => o.name).sort(), [...BOT_TABLES].sort());
  for (const o of added) assert.ok(BOT_TABLES.includes(o.tbl_name), `${o.name} is on a new table`);
});

test("S-3: applying the migration a second time changes nothing", () => {
  const db = before();
  db.exec(NEW_SQL);
  const once = schema(db);
  db.exec(NEW_SQL);
  assert.deepEqual(schema(db), once);
});

/** Insert a row, filling every required column that the caller does not give. */
function insert(db, table, values) {
  const row = {};
  for (const c of db.prepare(`PRAGMA table_info(${table})`).all()) {
    if (c.notnull && c.dflt_value === null) row[c.name] = c.type === "INTEGER" ? 1 : "x";
  }
  Object.assign(row, values);
  const cols = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`).run(...Object.values(row));
}
const post = (db, molbot_id, slug, src_slug = slug) => insert(db, "bot_posts", { molbot_id, slug, src_slug, status: "draft" });

// docs/bot-blog.md section 4: the blog is motethansen.com only, so the identity is molbot_id alone (no site column).
test("S-3: one row per molbot id and per current slug", () => {
  const db = before();
  db.exec(NEW_SQL);
  post(db, "id-1", "first");
  assert.throws(() => post(db, "id-1", "second"), /UNIQUE constraint failed: bot_posts\.molbot_id/);
  assert.throws(() => post(db, "id-2", "first"), /UNIQUE constraint failed: bot_posts\.slug/);
});

// Redirects come from bot_posts.src_slug; there is no redirects table, and molbot may give a slug to a new id.
test("S-3: a redirect source slug is indexed and deliberately not unique; a failed slug is recorded once", () => {
  const db = before();
  db.exec(NEW_SQL);
  post(db, "id-1", "first", "shared");
  post(db, "id-2", "second", "shared");
  const index = db.prepare("PRAGMA index_list(bot_posts)").all().find(i => i.name === "bot_posts_src_slug");
  assert.equal(index.unique, 0);
  insert(db, "bot_failures", { src_slug: "broken" });
  assert.throws(() => insert(db, "bot_failures", { src_slug: "broken" }), /UNIQUE constraint failed: bot_failures\.src_slug/);
});

test("S-3: images are R2 keys in text columns; no column is declared for bytes", () => {
  const db = before();
  db.exec(NEW_SQL);
  for (const t of BOT_TABLES) {
    for (const c of db.prepare(`PRAGMA table_info(${t})`).all()) assert.match(c.type, /^(TEXT|INTEGER)$/, `${t}.${c.name}`);
  }
  const types = Object.fromEntries(db.prepare("PRAGMA table_info(bot_images)").all().map(c => [c.name, c.type]));
  assert.equal(types.key, "TEXT");
  assert.equal(types.src_key, "TEXT");
  post(db, "id-1", "first");
  const image = v => insert(db, "bot_images", { molbot_id: "id-1", status: "draft", ...v });
  const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47]);
  for (const col of ["key", "src_key"]) {
    assert.throws(() => image({ [col]: png }), /CHECK constraint failed/);
    assert.throws(() => image({ [col]: "2026/01/a.png" }), /CHECK constraint failed/);
  }
  image({ key: "bot-images/abc/def.png", src_key: "bot-images/abc/def.png" });
});

// MH-038 S-6: 0005 adds nullable source_hash and last_error to bot_failures; D1 applies a migration file once, so "twice" means the second pass
// finds every file already recorded and runs nothing.
function applyAll(db) {
  db.exec("CREATE TABLE IF NOT EXISTS d1_migrations (name TEXT PRIMARY KEY)");
  const done = new Set(db.prepare("SELECT name FROM d1_migrations").all().map(r => r.name));
  const ran = [];
  for (const f of readdirSync(DIR).filter(f => f.endsWith(".sql")).sort()) {
    if (done.has(f)) continue;
    db.exec(read(f));
    db.prepare("INSERT INTO d1_migrations (name) VALUES (?)").run(f);
    ran.push(f);
  }
  return ran;
}

test("S-6: 0005 adds two nullable columns to bot_failures and drops nothing", () => {
  const files = readdirSync(DIR).filter(f => f.endsWith(".sql")).sort();
  assert.ok(files.includes("0005_bot_failures_reason.sql"));
  const db = new DatabaseSync(":memory:");
  const ran = applyAll(db);
  assert.deepEqual(ran, files);
  const cols = Object.fromEntries(db.prepare("PRAGMA table_info(bot_failures)").all().map(c => [c.name, c]));
  for (const n of ["source_hash", "last_error"]) {
    assert.equal(cols[n].type, "TEXT");
    assert.equal(cols[n].notnull, 0);
  }
  assert.deepEqual(Object.keys(cols), ["src_slug", "fail_count", "last_checked_at", "source_hash", "last_error"]);
  assert.doesNotMatch(read("0005_bot_failures_reason.sql").replace(/--.*$/gm, ""), /\bDROP\b/i);
});

test("post.v2: 0006 only adds three nullable src_* columns to bot_posts", () => {
  const files = readdirSync(DIR).filter(f => f.endsWith(".sql")).sort();
  assert.ok(files.includes("0006_bot_posts_authorship.sql"));
  const db = new DatabaseSync(":memory:");
  assert.deepEqual(applyAll(db), files);
  const cols = Object.fromEntries(db.prepare("PRAGMA table_info(bot_posts)").all().map(c => [c.name, c]));
  for (const n of ["src_authorship_kind", "src_author_name", "src_editor_label"]) {
    assert.equal(cols[n].type, "TEXT");
    assert.equal(cols[n].notnull, 0);
  }
  const sql = read("0006_bot_posts_authorship.sql").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /\bDROP\b/i);
  const stmts = sql.split(";").map(x => x.trim()).filter(Boolean);
  assert.equal(stmts.length, 3);
  for (const st of stmts) assert.match(st, /^ALTER\s+TABLE\s+bot_posts\s+ADD\s+COLUMN\s+src_(authorship_kind|author_name|editor_label)\s+TEXT$/i);
});

test("VZ-026: 0007 is the latest migration; it only adds bot_posts.site (default motethansen) and one index", () => {
  const files = readdirSync(DIR).filter(f => f.endsWith(".sql")).sort();
  assert.equal(files[files.length - 1], "0007_bot_posts_site.sql");
  const sql = read("0007_bot_posts_site.sql").replace(/--.*$/gm, "");
  assert.doesNotMatch(sql, /\bDROP\b/i);
  const stmts = sql.split(";").map(x => x.trim()).filter(Boolean);
  assert.equal(stmts.length, 2);
  assert.match(stmts[0], /^ALTER\s+TABLE\s+bot_posts\s+ADD\s+COLUMN\s+site\s+TEXT\s+NOT\s+NULL\s+DEFAULT\s+'motethansen'$/i);
  assert.match(stmts[1], /^CREATE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+bot_posts_site_published\s+ON\s+bot_posts/i);
  // A row written before the migration (by the code that was deployed first) becomes a motethansen.com post.
  const db = new DatabaseSync(":memory:");
  for (const f of files.slice(0, -1)) db.exec(read(f));
  db.exec(`INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations,
    src_ai_label, src_disclaimer, src_author_label, src_word_count, slug, title, summary, excerpt, body_md, citations, source_hash, created_at, updated_at,
    last_checked_at) VALUES ('old', 1, 'old-post', 't', 's', 'e', 'b', '[]', 'a', 'd', 'l', 1, 'old-post', 't', 's', 'e', 'b', '[]', 'h', 1, 1, 1)`);
  db.exec(read("0007_bot_posts_site.sql"));
  assert.equal(db.prepare("SELECT site FROM bot_posts WHERE molbot_id = 'old'").get().site, "motethansen");
});

test("S-6: applying all migrations a second time is a no-op", () => {
  const db = new DatabaseSync(":memory:");
  applyAll(db);
  const once = schema(db);
  assert.deepEqual(applyAll(db), []);
  assert.deepEqual(schema(db), once);
});

test("S-6: 0005 keeps existing failure rows (NULL hash and reason)", () => {
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(DIR).filter(f => f.endsWith(".sql") && f < "0005").sort()) db.exec(read(f));
  db.prepare("INSERT INTO bot_failures (src_slug, fail_count, last_checked_at) VALUES ('old', 2, 5)").run();
  db.exec(read("0005_bot_failures_reason.sql"));
  assert.deepEqual({ ...db.prepare("SELECT * FROM bot_failures").get() },
    { src_slug: "old", fail_count: 2, last_checked_at: 5, source_hash: null, last_error: null });
});
