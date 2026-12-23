/**
 * Independent acceptance tests for story S-3 (MH-038):
 * Additive D1 migration for bot posts, address redirects, failed items and image references.
 *
 * Written strictly from the acceptance criteria, docs/bot-blog.md, and existing public interfaces.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { route } from "../workers/articles/src/index.js";
import * as store from "../workers/articles/src/db.js";
import { onRequestGet as apiWritingGet } from "../functions/api/writing.js";
import { ENV_BASE, makeKV, makeR2 } from "./helpers.mjs";

const REPO_ROOT = resolve(fileURLToPath(new URL("..", import.meta.url)));
const WORKER_DIR = join(REPO_ROOT, "workers", "articles");
const MIGRATIONS_DIR = join(WORKER_DIR, "migrations");

const EXISTING_MIGRATIONS = [
  "0001_init.sql",
  "0002_external.sql",
  "0003_provisional.sql",
];
// 0004 creates the bot tables; 0005 (MH-038 S-6) only adds two nullable columns to bot_failures.
const BOT_MIGRATION = "0004_bot_blog.sql";
const LATEST_MIGRATION = "0005_bot_failures_reason.sql";
// 0006 (post.v2 authorship) only adds three nullable src_* columns to bot_posts; it is checked in s-3-bot-blog-migration.test.mjs.
const AUTHORSHIP_MIGRATION = "0006_bot_posts_authorship.sql";
// 0007 (VZ-026, the blog on vizneo.com) only adds the site column and one index; it is checked in s-3-bot-blog-migration.test.mjs.
const SITE_MIGRATION = "0007_bot_posts_site.sql";

function listMigrationFiles() {
  return readdirSync(MIGRATIONS_DIR)
    .filter(f => f.endsWith(".sql"))
    .sort();
}

function getNewMigrations() {
  const all = listMigrationFiles();
  return all.filter(f => !EXISTING_MIGRATIONS.includes(f) && f !== LATEST_MIGRATION && f !== AUTHORSHIP_MIGRATION && f !== SITE_MIGRATION);
}

function wrapSqlite(sqlite) {
  const prepare = sql => {
    let args = [];
    const st = sqlite.prepare(sql);
    const api = {
      bind: (...a) => {
        args = a;
        return api;
      },
      first: async () => st.get(...args) ?? null,
      all: async () => ({ results: st.all(...args) }),
      run: async () => ({ success: true, meta: { changes: Number(st.run(...args).changes) } }),
    };
    return api;
  };
  return { prepare, raw: sqlite };
}

function applyMigrations(sqlite, files) {
  for (const f of files) {
    sqlite.exec(readFileSync(join(MIGRATIONS_DIR, f), "utf8"));
  }
}

function stripSqlCommentsAndStrings(sql) {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/'(?:''|[^'])*'/g, "''");
}

function findD1SqliteFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...findD1SqliteFiles(full));
    else if (
      entry.endsWith(".sqlite") &&
      entry !== "metadata.sqlite" &&
      full.includes("miniflare-D1DatabaseObject")
    ) {
      out.push(full);
    }
  }
  return out;
}

function runWranglerApply({ configPath, persistDir, cwd = WORKER_DIR }) {
  const args = [
    "d1",
    "migrations",
    "apply",
    "motethansen-articles",
    "--local",
    "--persist-to",
    persistDir,
  ];
  if (configPath) args.push("--config", configPath);
  const env = {
    ...process.env,
    WRANGLER_SEND_METRICS: "false",
    CI: "1", // non-interactive: wrangler skips its confirmation prompt (it has no --force flag)
    CLOUDFLARE_API_TOKEN: "",
  };
  return execFileSync("wrangler", args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function insertSampleBotPost(sqlite, overrides = {}) {
  const row = {
    molbot_id: "post-1",
    src_schema_version: 1,
    src_slug: "weekly-digest-1",
    src_title: "Weekly Digest #1",
    src_summary: "Short summary.",
    src_excerpt: "Opening excerpt.",
    src_body_md: "Full body with [1].",
    src_citations: '[{"n":1,"url":"https://example.com","title":"Source"}]',
    src_ai_label: "Written by AI",
    src_disclaimer: "Context, not investment advice.",
    src_author_label: "Mo, molbot's AI writer",
    src_image_path: "images/weekly-digest-1.png",
    src_image_alt: "Cover image alt",
    src_word_count: 800,
    src_approved_at: "2026-01-01T00:00:00Z",
    slug: "weekly-digest-1",
    title: "Weekly Digest #1",
    summary: "Short summary.",
    excerpt: "Opening excerpt.",
    body_md: "Full body with [1].",
    citations: '[{"n":1,"url":"https://example.com","title":"Source"}]',
    image_alt: "Cover image alt",
    source_hash: "a".repeat(64),
    created_at: 1767225600,
    updated_at: 1767225600,
    last_checked_at: 1767225600,
    ...overrides,
  };
  const cols = Object.keys(row);
  const placeholders = cols.map(() => "?").join(", ");
  sqlite
    .prepare(`INSERT INTO bot_posts (${cols.join(", ")}) VALUES (${placeholders})`)
    .run(...cols.map(c => row[c]));
  return row;
}

// ============================================================================
// Criterion 1: One new numbered migration; only tables & indexes from
// docs/bot-blog.md; no ALTER and no DROP on existing tables
// ============================================================================

test("AC1: exactly one new numbered migration file with no ALTER or DROP statements", () => {
  const all = listMigrationFiles();
  for (const prev of EXISTING_MIGRATIONS) {
    assert.ok(all.includes(prev), `missing pre-existing migration ${prev}`);
  }
  const added = getNewMigrations();
  assert.equal(added.length, 1, `expected 1 new migration, found: ${JSON.stringify(added)}`);
  assert.match(added[0], /^0004_[a-z0-9_]+\.sql$/i, `unexpected migration filename: ${added[0]}`);

  const rawSql = readFileSync(join(MIGRATIONS_DIR, added[0]), "utf8");
  const cleaned = stripSqlCommentsAndStrings(rawSql);
  assert.doesNotMatch(cleaned, /\bALTER\s+TABLE\b/i, "migration must not ALTER existing tables");
  assert.doesNotMatch(cleaned, /\bDROP\s+(TABLE|INDEX|TRIGGER|VIEW)\b/i, "migration must not DROP existing objects");
});

test("AC1: 0005 only adds two nullable columns to bot_failures", () => {
  const all = listMigrationFiles();
  assert.ok(all.includes(LATEST_MIGRATION));
  assert.ok(all.includes(BOT_MIGRATION));
  const cleaned = stripSqlCommentsAndStrings(readFileSync(join(MIGRATIONS_DIR, LATEST_MIGRATION), "utf8"));
  assert.doesNotMatch(cleaned, /\bDROP\b/i);
  const stmts = cleaned.split(";").map(x => x.trim()).filter(Boolean);
  assert.equal(stmts.length, 2);
  for (const st of stmts) assert.match(st, /^ALTER\s+TABLE\s+bot_failures\s+ADD\s+COLUMN\s+(source_hash|last_error)\s+TEXT$/i);
});

test("AC1: migration leaves existing articles table and indexes completely untouched", () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    applyMigrations(sqlite, EXISTING_MIGRATIONS);

    const beforeTableInfo = sqlite.prepare("PRAGMA table_info('articles')").all();
    const beforeIndexList = sqlite.prepare("PRAGMA index_list('articles')").all();
    const beforeMaster = sqlite
      .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name = 'articles' ORDER BY type, name")
      .all();

    applyMigrations(sqlite, getNewMigrations());

    const afterTableInfo = sqlite.prepare("PRAGMA table_info('articles')").all();
    const afterIndexList = sqlite.prepare("PRAGMA index_list('articles')").all();
    const afterMaster = sqlite
      .prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE tbl_name = 'articles' ORDER BY type, name")
      .all();

    assert.deepEqual(afterTableInfo, beforeTableInfo);
    assert.deepEqual(afterIndexList, beforeIndexList);
    assert.deepEqual(afterMaster, beforeMaster);
  } finally {
    sqlite.close();
  }
});

test("AC1: creates only the three tables defined in docs/bot-blog.md with exact columns, types, defaults, checks and FK", () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    applyMigrations(sqlite, EXISTING_MIGRATIONS);
    const beforeTables = new Set(
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .map(r => r.name),
    );

    applyMigrations(sqlite, getNewMigrations());
    const afterTables = sqlite
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map(r => r.name);

    const newTables = afterTables.filter(t => !beforeTables.has(t));
    assert.deepEqual(newTables, ["bot_failures", "bot_images", "bot_posts"]);

    // Verify bot_posts columns, types, and nullability per docs/bot-blog.md section 4
    const expectedBotPosts = {
      molbot_id: { type: "TEXT", pk: 1 },
      src_schema_version: { type: "INTEGER", notnull: 1 },
      src_slug: { type: "TEXT", notnull: 1 },
      src_title: { type: "TEXT", notnull: 1 },
      src_summary: { type: "TEXT", notnull: 1 },
      src_excerpt: { type: "TEXT", notnull: 1 },
      src_body_md: { type: "TEXT", notnull: 1 },
      src_citations: { type: "TEXT", notnull: 1 },
      src_ai_label: { type: "TEXT", notnull: 1 },
      src_disclaimer: { type: "TEXT", notnull: 1 },
      src_author_label: { type: "TEXT", notnull: 1 },
      src_image_path: { type: "TEXT", notnull: 0 },
      src_image_alt: { type: "TEXT", notnull: 0 },
      src_word_count: { type: "INTEGER", notnull: 1 },
      src_approved_at: { type: "TEXT", notnull: 0 },
      slug: { type: "TEXT", notnull: 1 },
      title: { type: "TEXT", notnull: 1 },
      summary: { type: "TEXT", notnull: 1 },
      excerpt: { type: "TEXT", notnull: 1 },
      body_md: { type: "TEXT", notnull: 1 },
      citations: { type: "TEXT", notnull: 1 },
      image_alt: { type: "TEXT", notnull: 0 },
      status: { type: "TEXT", notnull: 1 },
      owner_edited_at: { type: "INTEGER", notnull: 0 },
      source_hash: { type: "TEXT", notnull: 1 },
      version: { type: "INTEGER", notnull: 1 },
      has_newer_source: { type: "INTEGER", notnull: 1 },
      missing_runs: { type: "INTEGER", notnull: 1 },
      withdrawn_at: { type: "INTEGER", notnull: 0 },
      first_published_at: { type: "INTEGER", notnull: 0 },
      published_at: { type: "INTEGER", notnull: 0 },
      created_at: { type: "INTEGER", notnull: 1 },
      updated_at: { type: "INTEGER", notnull: 1 },
      last_checked_at: { type: "INTEGER", notnull: 1 },
    };
    const postCols = sqlite.prepare("PRAGMA table_info('bot_posts')").all();
    assert.deepEqual(
      postCols.map(c => c.name).sort(),
      Object.keys(expectedBotPosts).sort(),
      "bot_posts columns must match docs/bot-blog.md exactly",
    );
    for (const col of postCols) {
      const spec = expectedBotPosts[col.name];
      assert.equal(col.type.toUpperCase(), spec.type, `bot_posts.${col.name} type`);
      if (spec.pk !== undefined) assert.equal(col.pk, spec.pk, `bot_posts.${col.name} pk`);
      if (spec.notnull !== undefined) assert.equal(col.notnull, spec.notnull, `bot_posts.${col.name} notnull`);
    }

    // Verify bot_images columns, types, nullability, and FK per docs/bot-blog.md section 4
    const expectedBotImages = {
      molbot_id: { type: "TEXT", pk: 1 },
      src_path: { type: "TEXT", notnull: 1 },
      src_key: { type: "TEXT", notnull: 0 },
      src_bytes: { type: "INTEGER", notnull: 1 },
      src_sha256: { type: "TEXT", notnull: 0 },
      key: { type: "TEXT", notnull: 0 },
      content_type: { type: "TEXT", notnull: 1 },
      status: { type: "TEXT", notnull: 1 },
      has_newer_source: { type: "INTEGER", notnull: 1 },
      skip_reason: { type: "TEXT", notnull: 0 },
      created_at: { type: "INTEGER", notnull: 1 },
      updated_at: { type: "INTEGER", notnull: 1 },
    };
    const imgCols = sqlite.prepare("PRAGMA table_info('bot_images')").all();
    assert.deepEqual(
      imgCols.map(c => c.name).sort(),
      Object.keys(expectedBotImages).sort(),
      "bot_images columns must match docs/bot-blog.md exactly",
    );
    for (const col of imgCols) {
      const spec = expectedBotImages[col.name];
      assert.equal(col.type.toUpperCase(), spec.type, `bot_images.${col.name} type`);
      if (spec.pk !== undefined) assert.equal(col.pk, spec.pk, `bot_images.${col.name} pk`);
      if (spec.notnull !== undefined) assert.equal(col.notnull, spec.notnull, `bot_images.${col.name} notnull`);
    }

    const fks = sqlite.prepare("PRAGMA foreign_key_list('bot_images')").all();
    assert.ok(
      fks.some(fk => fk.table === "bot_posts" && fk.from === "molbot_id" && (!fk.to || fk.to === "molbot_id")),
      `bot_images.molbot_id must reference bot_posts(molbot_id), got: ${JSON.stringify(fks)}`,
    );

    // Verify bot_failures columns per docs/bot-blog.md section 4
    const expectedBotFailures = {
      src_slug: { type: "TEXT", pk: 1 },
      fail_count: { type: "INTEGER", notnull: 1 },
      last_checked_at: { type: "INTEGER", notnull: 1 },
    };
    const failCols = sqlite.prepare("PRAGMA table_info('bot_failures')").all();
    assert.deepEqual(
      failCols.map(c => c.name).sort(),
      Object.keys(expectedBotFailures).sort(),
      "bot_failures columns must match docs/bot-blog.md exactly",
    );
    for (const col of failCols) {
      const spec = expectedBotFailures[col.name];
      assert.equal(col.type.toUpperCase(), spec.type, `bot_failures.${col.name} type`);
      if (spec.pk !== undefined) assert.equal(col.pk, spec.pk, `bot_failures.${col.name} pk`);
      if (spec.notnull !== undefined) assert.equal(col.notnull, spec.notnull, `bot_failures.${col.name} notnull`);
    }

    // Verify defaults, CHECK constraints, FK enforcement, separate snapshot/live keys, and conditional version writes
    sqlite.exec("PRAGMA foreign_keys = ON;");
    insertSampleBotPost(sqlite, {
      molbot_id: "p-defaults",
      slug: "p-defaults",
      src_slug: "p-defaults",
      src_approved_at: null,
      src_image_path: null,
      src_image_alt: null,
      image_alt: null,
    });
    const inserted = sqlite
      .prepare("SELECT status, version, has_newer_source, missing_runs FROM bot_posts WHERE molbot_id = ?")
      .get("p-defaults");
    assert.deepEqual({ ...inserted }, {
      status: "draft",
      version: 1,
      has_newer_source: 0,
      missing_runs: 0,
    });

    // Conditional write on version
    const okWrite = sqlite
      .prepare("UPDATE bot_posts SET title = ?, version = version + 1 WHERE molbot_id = ? AND version = ?")
      .run("Edited title", "p-defaults", 1);
    assert.equal(Number(okWrite.changes), 1);
    const staleWrite = sqlite
      .prepare("UPDATE bot_posts SET title = ?, version = version + 1 WHERE molbot_id = ? AND version = ?")
      .run("Stale overwrite", "p-defaults", 1);
    assert.equal(Number(staleWrite.changes), 0);

    // Valid and invalid status values on bot_posts
    for (const st of ["draft", "published", "unpublished"]) {
      sqlite.prepare("UPDATE bot_posts SET status = ? WHERE molbot_id = ?").run(st, "p-defaults");
    }
    assert.throws(
      () => sqlite.prepare("UPDATE bot_posts SET status = 'archived' WHERE molbot_id = ?").run("p-defaults"),
      /CHECK constraint failed/i,
    );

    // Foreign key + defaults + separate snapshot/served keys + status CHECK on bot_images
    assert.throws(
      () =>
        sqlite
          .prepare(
            `INSERT INTO bot_images (molbot_id, src_path, src_bytes, status, created_at, updated_at)
             VALUES ('nonexistent', 'images/x.png', 100, 'draft', 1767225600, 1767225600)`,
          )
          .run(),
      /FOREIGN KEY constraint failed/i,
    );
    sqlite
      .prepare(
        `INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, created_at, updated_at)
         VALUES ('p-defaults', 'images/p.png', 'bot-images/abc/snap.png', 1234, 'bot-images/abc/live.png', 'published', 1767225600, 1767225600)`,
      )
      .run();
    const imgRow = sqlite
      .prepare("SELECT src_key, key, content_type, has_newer_source, status FROM bot_images WHERE molbot_id = ?")
      .get("p-defaults");
    assert.deepEqual({ ...imgRow }, {
      src_key: "bot-images/abc/snap.png",
      key: "bot-images/abc/live.png",
      content_type: "image/png",
      has_newer_source: 0,
      status: "published",
    });
    assert.throws(
      () => sqlite.prepare("UPDATE bot_images SET status = 'invalid' WHERE molbot_id = ?").run("p-defaults"),
      /CHECK constraint failed/i,
    );
  } finally {
    sqlite.close();
  }
});

test("AC1: creates only the indexes defined in docs/bot-blog.md and query plans use them", () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    applyMigrations(sqlite, EXISTING_MIGRATIONS);
    const beforeExplicitIndexes = new Set(
      sqlite
        .prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
        .all()
        .map(r => r.name),
    );

    applyMigrations(sqlite, getNewMigrations());

    const explicitIndexes = sqlite
      .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%'")
      .all()
      .filter(r => !beforeExplicitIndexes.has(r.name));

    const inspectTableIndexes = tbl => {
      const list = sqlite.prepare(`PRAGMA index_list('${tbl}')`).all();
      return list.map(idx => {
        const cols = sqlite
          .prepare(`PRAGMA index_xinfo('${idx.name}')`)
          .all()
          .filter(c => c.key === 1)
          .sort((a, b) => a.seqno - b.seqno)
          .map(c => ({ name: c.name, desc: c.desc }));
        const master = sqlite
          .prepare("SELECT sql FROM sqlite_master WHERE type = 'index' AND name = ?")
          .get(idx.name);
        return { ...idx, cols, sql: master?.sql ?? null };
      });
    };

    const postIndexes = inspectTableIndexes("bot_posts");
    const imgIndexes = inspectTableIndexes("bot_images");

    // 1. bot_posts (first_published_at DESC, molbot_id DESC) WHERE status = 'published'
    const pubListIdx = postIndexes.find(
      i =>
        i.partial === 1 &&
        i.cols.length === 2 &&
        i.cols[0].name === "first_published_at" &&
        i.cols[0].desc === 1 &&
        i.cols[1].name === "molbot_id" &&
        i.cols[1].desc === 1 &&
        /WHERE\s+status\s*=\s*'published'/i.test(i.sql || ""),
    );
    assert.ok(pubListIdx, `missing partial index on bot_posts(first_published_at DESC, molbot_id DESC) WHERE status = 'published'; got: ${JSON.stringify(postIndexes)}`);

    // 2. bot_posts (created_at DESC, molbot_id DESC)
    const adminListIdx = postIndexes.find(
      i =>
        i.partial === 0 &&
        i.cols.length === 2 &&
        i.cols[0].name === "created_at" &&
        i.cols[0].desc === 1 &&
        i.cols[1].name === "molbot_id" &&
        i.cols[1].desc === 1,
    );
    assert.ok(adminListIdx, `missing index on bot_posts(created_at DESC, molbot_id DESC); got: ${JSON.stringify(postIndexes)}`);

    // 3. bot_posts (slug) UNIQUE
    const slugUniqueIdx = postIndexes.find(
      i => i.unique === 1 && i.cols.length === 1 && i.cols[0].name === "slug",
    );
    assert.ok(slugUniqueIdx, `missing UNIQUE index on bot_posts(slug); got: ${JSON.stringify(postIndexes)}`);

    // 4. bot_posts (src_slug) non-unique
    const srcSlugIdx = postIndexes.find(
      i => i.unique === 0 && i.partial === 0 && i.cols.length === 1 && i.cols[0].name === "src_slug",
    );
    assert.ok(srcSlugIdx, `missing non-unique index on bot_posts(src_slug); got: ${JSON.stringify(postIndexes)}`);

    // 5. bot_images (key)
    const imgKeyIdx = imgIndexes.find(i => i.cols.length === 1 && i.cols[0].name === "key");
    assert.ok(imgKeyIdx, `missing index on bot_images(key); got: ${JSON.stringify(imgIndexes)}`);

    // Ensure no extra/unspecified explicit indexes were created
    const expectedExplicitNames = new Set([
      pubListIdx.name,
      adminListIdx.name,
      srcSlugIdx.name,
      imgKeyIdx.name,
      ...(slugUniqueIdx.origin === "c" ? [slugUniqueIdx.name] : []),
    ]);
    assert.deepEqual(
      explicitIndexes.map(i => i.name).sort(),
      [...expectedExplicitNames].sort(),
      `unexpected explicit indexes created: ${JSON.stringify(explicitIndexes)}`,
    );

    // Verify SQLite query planner uses the defined indexes
    const planText = sql =>
      sqlite
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map(r => r.detail)
        .join("\n");

    assert.match(
      planText("SELECT molbot_id, slug, title, excerpt FROM bot_posts WHERE status = 'published' ORDER BY first_published_at DESC, molbot_id DESC LIMIT 11"),
      new RegExp(`INDEX\\s+${pubListIdx.name}`),
    );
    assert.match(
      planText("SELECT molbot_id, slug, title FROM bot_posts ORDER BY created_at DESC, molbot_id DESC LIMIT 21"),
      new RegExp(`INDEX\\s+${adminListIdx.name}`),
    );
    assert.match(
      planText("SELECT molbot_id, slug FROM bot_posts WHERE src_slug = ?"),
      new RegExp(`INDEX\\s+${srcSlugIdx.name}`),
    );
    assert.match(
      planText("SELECT molbot_id, status FROM bot_images WHERE key = ?"),
      new RegExp(`INDEX\\s+${imgKeyIdx.name}`),
    );
  } finally {
    sqlite.close();
  }
});

// ============================================================================
// Criterion 2: wrangler d1 migrations apply --local succeeds on a fresh DB and
// on a copy with the current schema; re-applying is a no-op
// ============================================================================

test("AC2: wrangler d1 migrations apply --local succeeds on a fresh database and re-applying is a no-op", () => {
  const persistDir = mkdtempSync(join(tmpdir(), "mh038-fresh-"));
  try {
    const firstOut = runWranglerApply({ persistDir });
    const [newMigration] = getNewMigrations();
    assert.match(firstOut, new RegExp(newMigration.replace(".", "\\.")));

    const sqliteFiles = findD1SqliteFiles(persistDir);
    assert.equal(sqliteFiles.length, 1, `expected 1 local D1 sqlite file, found: ${JSON.stringify(sqliteFiles)}`);

    const db = new DatabaseSync(sqliteFiles[0]);
    try {
      const applied = db.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map(r => r.name);
      assert.deepEqual(applied, listMigrationFiles());
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map(r => r.name);
      for (const t of ["articles", "bot_posts", "bot_images", "bot_failures"]) {
        assert.ok(tables.includes(t), `missing table ${t} after fresh apply`);
      }
    } finally {
      db.close();
    }

    // Re-applying must succeed as a no-op
    const secondOut = runWranglerApply({ persistDir });
    assert.match(secondOut, /No migrations to apply/i, `expected no-op output, got:\n${secondOut}`);

    const dbAfter = new DatabaseSync(sqliteFiles[0]);
    try {
      const appliedAfter = dbAfter.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map(r => r.name);
      assert.deepEqual(appliedAfter, listMigrationFiles());
    } finally {
      dbAfter.close();
    }
  } finally {
    rmSync(persistDir, { recursive: true, force: true });
  }
});

test("AC2: wrangler d1 migrations apply --local succeeds on a database with the current schema (0001-0003) and re-applying is a no-op", () => {
  const persistDir = mkdtempSync(join(tmpdir(), "mh038-upgrade-persist-"));
  const prevWorkDir = mkdtempSync(join(tmpdir(), "mh038-upgrade-prev-"));
  try {
    // Stage a worker config containing only the pre-existing migrations 0001..0003
    copyFileSync(join(WORKER_DIR, "wrangler.toml"), join(prevWorkDir, "wrangler.toml"));
    mkdirSync(join(prevWorkDir, "migrations"), { recursive: true });
    for (const f of EXISTING_MIGRATIONS) {
      copyFileSync(join(MIGRATIONS_DIR, f), join(prevWorkDir, "migrations", f));
    }

    // Apply 0001..0003 to create a DB at the current production schema
    runWranglerApply({ configPath: join(prevWorkDir, "wrangler.toml"), persistDir, cwd: prevWorkDir });

    const sqliteFiles = findD1SqliteFiles(persistDir);
    assert.equal(sqliteFiles.length, 1);

    // Seed an existing article row before upgrading
    const preDb = new DatabaseSync(sqliteFiles[0]);
    try {
      const appliedBefore = preDb.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map(r => r.name);
      assert.deepEqual(appliedBefore, EXISTING_MIGRATIONS);
      preDb
        .prepare(
          `INSERT INTO articles (id, slug, title, description, body_md, cover, tags, sites, status, published_at, created_at, updated_at)
           VALUES ('11111111-1111-4111-8111-111111111111', 'existing-article', 'Existing Article', 'Desc', 'Body', NULL, '["ai"]', '["motethansen"]', 'published', 1760000000, 1760000000, 1760000000)`,
        )
        .run();
    } finally {
      preDb.close();
    }

    // Now apply pending migrations from the real repository config (should apply only the new migration)
    const upgradeOut = runWranglerApply({ persistDir });
    const [newMigration] = getNewMigrations();
    assert.match(upgradeOut, new RegExp(newMigration.replace(".", "\\.")));

    const postDb = new DatabaseSync(sqliteFiles[0]);
    try {
      const appliedAfter = postDb.prepare("SELECT name FROM d1_migrations ORDER BY id").all().map(r => r.name);
      assert.deepEqual(appliedAfter, listMigrationFiles());
      const existingRow = postDb
        .prepare("SELECT id, slug, title, status FROM articles WHERE slug = 'existing-article'")
        .get();
      assert.deepEqual({ ...existingRow }, {
        id: "11111111-1111-4111-8111-111111111111",
        slug: "existing-article",
        title: "Existing Article",
        status: "published",
      });
      const tables = postDb
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
        .all()
        .map(r => r.name);
      for (const t of ["articles", "bot_posts", "bot_images", "bot_failures"]) {
        assert.ok(tables.includes(t), `missing table ${t} after upgrade`);
      }
    } finally {
      postDb.close();
    }

    // Re-applying must be a no-op
    const noopOut = runWranglerApply({ persistDir });
    assert.match(noopOut, /No migrations to apply/i, `expected no-op output, got:\n${noopOut}`);
  } finally {
    rmSync(persistDir, { recursive: true, force: true });
    rmSync(prevWorkDir, { recursive: true, force: true });
  }
});

// ============================================================================
// Criterion 3: Unique constraints as specified in docs/bot-blog.md
//   - bot_posts.molbot_id (PRIMARY KEY; single-site motethansen.com per note)
//   - bot_posts.slug (UNIQUE current slug)
//   - bot_images.molbot_id (PRIMARY KEY)
//   - bot_failures.src_slug (PRIMARY KEY)
//   - bot_posts.src_slug (indexed, NON-unique per sections 4, 6, 9 so molbot
//     can reuse a source slug for a new molbot_id)
// ============================================================================

test("AC3: enforces unique constraints as specified in docs/bot-blog.md", () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    applyMigrations(sqlite, listMigrationFiles());
    sqlite.exec("PRAGMA foreign_keys = ON;");

    insertSampleBotPost(sqlite, {
      molbot_id: "id-1",
      src_slug: "shared-source-slug",
      slug: "owner-slug-1",
    });

    // Duplicate molbot_id must fail even with a distinct slug
    assert.throws(
      () =>
        insertSampleBotPost(sqlite, {
          molbot_id: "id-1",
          src_slug: "other-source-slug",
          slug: "owner-slug-2",
        }),
      /UNIQUE constraint failed|PRIMARY KEY constraint failed/i,
      "duplicate bot_posts.molbot_id must be rejected",
    );

    // Duplicate current slug must fail even with a distinct molbot_id
    assert.throws(
      () =>
        insertSampleBotPost(sqlite, {
          molbot_id: "id-2",
          src_slug: "other-source-slug",
          slug: "owner-slug-1",
        }),
      /UNIQUE constraint failed/i,
      "duplicate bot_posts.slug must be rejected",
    );

    // Updating a row's current slug to collide with another row must fail
    insertSampleBotPost(sqlite, {
      molbot_id: "id-2",
      src_slug: "shared-source-slug", // Reused src_slug across distinct molbot_ids is allowed per sections 4 & 6
      slug: "owner-slug-2",
    });
    assert.throws(
      () => sqlite.prepare("UPDATE bot_posts SET slug = 'owner-slug-1' WHERE molbot_id = 'id-2'").run(),
      /UNIQUE constraint failed/i,
      "updating bot_posts.slug to an existing slug must be rejected",
    );

    // Verify two rows sharing src_slug both exist (per docs/bot-blog.md sections 4, 6, 9)
    const sharedCount = sqlite
      .prepare("SELECT COUNT(*) AS c FROM bot_posts WHERE src_slug = 'shared-source-slug'")
      .get().c;
    assert.equal(sharedCount, 2);

    // Duplicate bot_images.molbot_id must fail
    sqlite
      .prepare(
        `INSERT INTO bot_images (molbot_id, src_path, src_bytes, status, created_at, updated_at)
         VALUES ('id-1', 'images/1.png', 512, 'draft', 1767225600, 1767225600)`,
      )
      .run();
    assert.throws(
      () =>
        sqlite
          .prepare(
            `INSERT INTO bot_images (molbot_id, src_path, src_bytes, status, created_at, updated_at)
             VALUES ('id-1', 'images/2.png', 512, 'draft', 1767225600, 1767225600)`,
          )
          .run(),
      /UNIQUE constraint failed|PRIMARY KEY constraint failed/i,
      "duplicate bot_images.molbot_id must be rejected",
    );

    // Duplicate bot_failures.src_slug must fail
    sqlite
      .prepare("INSERT INTO bot_failures (src_slug, fail_count, last_checked_at) VALUES ('bad-slug', 1, 1767225600)")
      .run();
    assert.throws(
      () =>
        sqlite
          .prepare("INSERT INTO bot_failures (src_slug, fail_count, last_checked_at) VALUES ('bad-slug', 2, 1767229200)")
          .run(),
      /UNIQUE constraint failed|PRIMARY KEY constraint failed/i,
      "duplicate bot_failures.src_slug must be rejected",
    );
  } finally {
    sqlite.close();
  }
});

// ============================================================================
// Criterion 4: Existing /writing and /api/writing queries return identical
// rows before and after the migration (including with populated bot_* tables)
// ============================================================================

test("AC4: existing /writing and /api/writing queries return identical rows before and after the migration", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    // 1. Initialize database with ONLY pre-existing migrations (0001..0003)
    applyMigrations(sqlite, EXISTING_MIGRATIONS);

    // Seed representative existing articles across sites, statuses, and external sources
    const insertArticle = sqlite.prepare(
      `INSERT INTO articles (
         id, slug, title, description, body_md, cover, tags, sites, status,
         published_at, created_at, updated_at, origin_url, external_url, source, platform, provisional
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    // Published native article on motethansen
    insertArticle.run(
      "00000000-0000-4000-8000-000000000001",
      "first-native-post",
      "First Native Post",
      "A native essay.",
      "# First\n\nBody text.",
      "/media/2026/11/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.png",
      '["cities","ai"]',
      '["motethansen"]',
      "published",
      1767000000,
      1766900000,
      1767000000,
      null,
      null,
      null,
      null,
      0,
    );
    // Published native article on both sites that supersedes an external Substack post
    insertArticle.run(
      "00000000-0000-4000-8000-000000000002",
      "shared-essay",
      "Shared Essay",
      "Published on both sites.",
      "Body on both sites.",
      null,
      '["strategy"]',
      '["motethansen","vizneo"]',
      "published",
      1766500000,
      1766400000,
      1766500000,
      "https://vizneoacademy.substack.com/p/migrated-post",
      null,
      null,
      null,
      0,
    );
    // Superseded external post (must be hidden by /writing queries)
    insertArticle.run(
      "00000000-0000-4000-8000-000000000003",
      "ext-111111111111",
      "Migrated Post (old Substack)",
      "Old description",
      "",
      "https://substackcdn.com/image/fetch/old.png",
      "[]",
      '["motethansen","vizneo"]',
      "published",
      1766500000,
      1766300000,
      1766300000,
      null,
      "https://vizneoacademy.substack.com/p/migrated-post",
      "Vizneo Academy",
      "Substack",
      0,
    );
    // Active linked-out Substack post (with proxied image host)
    insertArticle.run(
      "00000000-0000-4000-8000-000000000004",
      "ext-222222222222",
      "Active Substack Post",
      "Substack summary",
      "",
      "https://substackcdn.com/image/fetch/active.png",
      "[]",
      '["motethansen","vizneo"]',
      "published",
      1766800000,
      1766700000,
      1766800000,
      null,
      "https://vizneoacademy.substack.com/p/active-post",
      "Vizneo Academy",
      "Substack",
      0,
    );
    // Draft article (must not appear in public /writing)
    insertArticle.run(
      "00000000-0000-4000-8000-000000000005",
      "unpublished-draft",
      "Unpublished Draft",
      "Draft desc",
      "Draft body",
      null,
      "[]",
      '["motethansen"]',
      "draft",
      null,
      1767100000,
      1767100000,
      null,
      null,
      null,
      null,
      0,
    );
    // Vizneo-only published article
    insertArticle.run(
      "00000000-0000-4000-8000-000000000006",
      "vizneo-only",
      "Vizneo Only",
      "Vizneo desc",
      "Vizneo body",
      null,
      "[]",
      '["vizneo"]',
      "published",
      1766900000,
      1766850000,
      1766900000,
      null,
      null,
      null,
      null,
      0,
    );
    // Provisional linked-out post
    insertArticle.run(
      "00000000-0000-4000-8000-000000000007",
      "ext-333333333333",
      "Provisional Post",
      "",
      "",
      null,
      "[]",
      '["motethansen"]',
      "published",
      1766950000,
      1766950000,
      1766950000,
      null,
      "https://urbanlifeworks.substack.com/p/provisional-post",
      "Urban Life Works",
      "Substack",
      1,
    );

    const db = wrapSqlite(sqlite);
    const workerEnv = { ...ENV_BASE, DB: db, MEDIA: makeR2(), SITE_KV: makeKV() };
    const pagesEnv = {
      ARTICLES: {
        fetch: input => route(input instanceof Request ? input : new Request(input), workerEnv),
      },
    };

    async function snapshotAll() {
      const mListRows = await store.listArticles(db, { status: "published", site: "motethansen", limit: 500 });
      const vListRows = await store.listArticles(db, { status: "published", site: "vizneo", limit: 500 });
      const slugRow = await store.getPublishedBySlug(db, "first-native-post", "motethansen");
      const draftSlugRow = await store.getPublishedBySlug(db, "unpublished-draft", "motethansen");

      const mIndexRes = await route(new Request("https://motethansen.com/writing/index.json"), workerEnv);
      const mWritingHtmlRes = await route(new Request("https://motethansen.com/writing/"), workerEnv);
      const mArticleRes = await route(new Request("https://motethansen.com/writing/first-native-post/"), workerEnv);
      const mRssRes = await route(new Request("https://motethansen.com/writing/rss.xml"), workerEnv);
      const vIndexRes = await route(new Request("https://vizneo.com/writing/index.json"), workerEnv);
      const vWritingHtmlRes = await route(new Request("https://vizneo.com/writing/"), workerEnv);

      const apiHomeRes = await apiWritingGet({
        request: new Request("https://motethansen.com/api/writing"),
        env: pagesEnv,
      });
      const apiAllRes = await apiWritingGet({
        request: new Request("https://motethansen.com/api/writing?all=1"),
        env: pagesEnv,
      });

      return {
        mListRows,
        vListRows,
        slugRow,
        draftSlugRow,
        mIndex: { status: mIndexRes.status, body: await mIndexRes.json() },
        mWritingHtml: { status: mWritingHtmlRes.status, body: await mWritingHtmlRes.text() },
        mArticle: { status: mArticleRes.status, body: await mArticleRes.text() },
        mRss: { status: mRssRes.status, body: await mRssRes.text() },
        vIndex: { status: vIndexRes.status, body: await vIndexRes.json() },
        vWritingHtml: { status: vWritingHtmlRes.status, body: await vWritingHtmlRes.text() },
        apiHome: { status: apiHomeRes.status, body: await apiHomeRes.json() },
        apiAll: { status: apiAllRes.status, body: await apiAllRes.json() },
      };
    }

    const before = await snapshotAll();
    // Sanity check that we actually have non-empty rows before migration
    assert.equal(before.mListRows.length, 4);
    assert.equal(before.apiAll.status, 200);
    assert.equal(before.apiAll.body.total, 4);

    // 2. Apply the new migration on the live populated database
    applyMigrations(sqlite, getNewMigrations());

    const afterMigration = await snapshotAll();
    assert.deepEqual(afterMigration, before, "existing /writing and /api/writing outputs must be identical after migration");

    // 3. Populate the new bot tables (including a published bot post) and confirm zero leakage into /writing or /api/writing
    insertSampleBotPost(sqlite, {
      molbot_id: "bot-pub-1",
      src_slug: "bot-digest-1",
      slug: "bot-digest-1",
      title: "Bot Published Digest",
      status: "published",
      first_published_at: 1767200000,
      published_at: 1767200000,
    });
    sqlite
      .prepare(
        `INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, created_at, updated_at)
         VALUES ('bot-pub-1', 'images/bot-digest-1.png', 'bot-images/1111/a.png', 1024, 'bot-images/1111/a.png', 'published', 1767200000, 1767200000)`,
      )
      .run();
    sqlite
      .prepare("INSERT INTO bot_failures (src_slug, fail_count, last_checked_at) VALUES ('failing-bot-post', 2, 1767200000)")
      .run();

    const afterBotRows = await snapshotAll();
    assert.deepEqual(afterBotRows, before, "populated bot_* tables must never alter /writing or /api/writing outputs");
  } finally {
    sqlite.close();
  }
});
