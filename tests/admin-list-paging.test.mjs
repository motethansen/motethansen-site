// GET /api/admin/articles?page=N: 100 owner articles per page, newest first, with `hasMore`.
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { signSession, SESSION_COOKIE } from "../shared/admin-core.js";
import { makeEnv } from "./helpers.mjs";

const BASE = 1_700_000_000;
const pad = n => String(n).padStart(5, "0");

function add(env, key, { at = BASE, status = "published", external = null } = {}) {
  env.DB.raw.prepare(
    `INSERT INTO articles (id, slug, title, description, body_md, tags, sites, status, published_at, created_at, updated_at, external_url)
     VALUES (?, ?, ?, '', 'Text', '[]', '["motethansen"]', ?, ?, ?, ?, ?)`,
  ).run(`id-${key}`, `post-${key}`, `Post ${key}`, status, status === "draft" ? null : at, at, at, external);
}

/**
 * Seeds `count` owner articles and returns their ids in the expected order. Timestamps repeat in groups of seven (so a group
 * straddles each page boundary) and rows are inserted from the highest id down, so only the id key orders a group.
 */
function seed(env, count, opts = {}, prefix = "") {
  const rows = Array.from({ length: count }, (_, i) => ({ key: prefix + pad(i), at: BASE - Math.floor(i / 7) * 60 }));
  for (const r of [...rows].reverse()) add(env, r.key, { ...opts, at: r.at });
  return rows.map(r => `id-${r.key}`);
}

async function list(env, query = "", auth = true) {
  const cookie = `${SESSION_COOKIE}=${await signSession(env.ADMIN_SESSION_SECRET, "michael", Math.floor(Date.now() / 1000))}`;
  return route(new Request(`https://motethansen.com/api/admin/articles${query}`, { headers: auth ? { cookie } : {} }), env);
}
async function page(env, query = "") {
  const res = await list(env, query);
  assert.equal(res.status, 200, query);
  const body = await res.json();
  return { ids: body.articles.map(a => a.id), hasMore: body.hasMore };
}

test("100 articles fit on the first page", async () => {
  const env = makeEnv();
  const ids = seed(env, 100);
  assert.deepEqual(await page(env), { ids, hasMore: false });
  assert.deepEqual(await page(env, "?page=2"), { ids: [], hasMore: false });
});

test("the 101st article is on page 2", async () => {
  const env = makeEnv();
  const ids = seed(env, 101);
  assert.deepEqual(await page(env), { ids: ids.slice(0, 100), hasMore: true });
  assert.deepEqual(await page(env, "?page=1"), { ids: ids.slice(0, 100), hasMore: true });
  assert.deepEqual(await page(env, "?page=2"), { ids: ids.slice(100), hasMore: false });
});

test("loading every page of 501 articles gives each one once, in order", async () => {
  const env = makeEnv();
  const ids = seed(env, 501);
  add(env, "linked", { external: "https://example.com/p/linked" });
  const all = [];
  let n = 0, more = true;
  while (more && n < 10) {
    const p = await page(env, `?page=${++n}`);
    all.push(...p.ids);
    more = p.hasMore;
  }
  assert.equal(n, 6);
  assert.equal(new Set(all).size, 501);
  assert.deepEqual(all, ids);
});

test("an invalid page is the first page, and a page far past the end is empty", async () => {
  const env = makeEnv();
  const ids = seed(env, 101);
  for (const value of ["0", "-1", "abc"]) {
    assert.deepEqual(await page(env, `?page=${value}`), { ids: ids.slice(0, 100), hasMore: true }, value);
  }
  assert.deepEqual(await page(env, "?page=90000000000000"), { ids: [], hasMore: false });
});

test("the draft, published and search filters page independently", async () => {
  const env = makeEnv();
  const drafts = seed(env, 101, { status: "draft" }, "d");
  const published = seed(env, 150, {}, "p");
  assert.deepEqual(await page(env, "?status=draft"), { ids: drafts.slice(0, 100), hasMore: true });
  assert.deepEqual(await page(env, "?status=draft&page=2"), { ids: drafts.slice(100), hasMore: false });
  assert.deepEqual(await page(env, "?status=published"), { ids: published.slice(0, 100), hasMore: true });
  assert.deepEqual(await page(env, "?status=published&page=2"), { ids: published.slice(100), hasMore: false });
  assert.deepEqual(await page(env, "?q=Post%20d&page=2"), { ids: drafts.slice(100), hasMore: false });
});

test("page 2 is refused without a session", async () => {
  const env = makeEnv();
  seed(env, 101);
  const res = await list(env, "?page=2", false);
  assert.equal(res.status, 401);
  assert.doesNotMatch(await res.text(), /id-|Post /);
});
