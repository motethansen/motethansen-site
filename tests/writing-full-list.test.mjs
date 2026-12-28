// /writing/index.json and the rendered /writing page list every published article of a site; other lists stay bounded.
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import * as store from "../workers/articles/src/db.js";
import { makeEnv } from "./helpers.mjs";

const ORIGIN = "https://vizneo.com";
const BASE = 1_700_000_000;
const get = (env, path) => route(new Request(ORIGIN + path), env);
const pad = n => String(n).padStart(5, "0");

function add(env, key, { at = BASE, created = BASE, sites = ["vizneo"], status = "published", origin = null, external = null } = {}) {
  env.DB.raw.prepare(
    `INSERT INTO articles (id, slug, title, description, body_md, cover, tags, sites, status, published_at, created_at, updated_at, origin_url, external_url, source, platform)
     VALUES (?, ?, ?, 'About it', 'Text', 'https://example.com/c.png', '[]', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(`id-${key}`, `post-${key}`, `Post ${key}`, JSON.stringify(sites), status, at, created, created, origin, external,
    external ? "Elsewhere" : null, external ? "Substack" : null);
}

/**
 * Seeds `count` published articles and returns their slugs in the expected order. Dates repeat in groups of seven, and rows
 * are inserted from the highest id down, so only the id key can give the expected order inside a group.
 */
function seed(env, count) {
  const rows = Array.from({ length: count }, (_, i) => ({ key: pad(i), at: BASE - Math.floor(i / 7) * 60 }));
  for (const r of [...rows].reverse()) add(env, r.key, { at: r.at });
  return rows.map(r => `post-${r.key}`);
}

const indexSlugs = async env => (await (await get(env, "/writing/index.json")).json()).articles.map(a => a.slug);
const pageSlugs = async (env, path = "/writing") =>
  [...(await (await get(env, path)).text()).matchAll(/class="card__title"><a href="[^"]*\/writing\/(post-[^"/]+)\/"/g)].map(m => m[1]);

for (const count of [0, 500, 501, 1001]) {
  test(`${count} published articles: index.json and /writing list all of them in order`, async () => {
    const env = makeEnv();
    const expected = seed(env, count);
    const slugs = await indexSlugs(env);
    assert.deepEqual(slugs, expected);
    assert.equal(new Set(slugs).size, count);
    assert.deepEqual(await pageSlugs(env), expected);
    assert.deepEqual(await pageSlugs(env, "/writing/"), expected);
  });
}

test("order: date, then creation time, then id", async () => {
  const env = makeEnv();
  add(env, "c");
  add(env, "a");
  add(env, "later-created", { created: BASE + 1 });
  add(env, "b");
  add(env, "newest", { at: BASE + 1 });
  const expected = ["post-newest", "post-later-created", "post-a", "post-b", "post-c"];
  assert.deepEqual(await indexSlugs(env), expected);
  assert.deepEqual(await pageSlugs(env), expected);
});

test("drafts, other sites and a linked-out entry with a published local copy are left out", async () => {
  const env = makeEnv();
  const expected = seed(env, 501);
  add(env, "draft", { status: "draft" });
  add(env, "other-site", { sites: ["motethansen"] });
  add(env, "linked", { external: "https://example.com/p/linked", at: BASE - 100_000 });
  add(env, "copy", { origin: "https://example.com/p/linked/", at: BASE - 100_000 });
  const all = [...expected, "post-copy"];
  assert.deepEqual(await indexSlugs(env), all);
  assert.deepEqual(await pageSlugs(env), all);
});

test("/writing uses as many queries for 501 articles as for 10", async () => {
  const queries = async count => {
    const env = makeEnv();
    seed(env, count);
    const { prepare } = env.DB;
    let n = 0;
    env.DB.prepare = sql => { n++; return prepare(sql); };
    assert.equal((await get(env, "/writing")).status, 200);
    return n;
  };
  assert.equal(await queries(501), await queries(10));
});

test("RSS still returns 30, and listArticles keeps its default of 100 and maximum of 500", async () => {
  const env = makeEnv();
  seed(env, 501);
  assert.equal((await (await get(env, "/writing/rss.xml")).text()).match(/<item>/g).length, 30);
  assert.equal((await store.listArticles(env.DB)).length, 100);
  assert.equal((await store.listArticles(env.DB, { limit: 100_000 })).length, 500);
});

test("the admin list stays bounded whatever the request asks for", async () => {
  const env = makeEnv();
  seed(env, 501);
  const login = await route(new Request(`${ORIGIN}/api/admin/login`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: ORIGIN },
    body: JSON.stringify({ username: env.ADMIN_USER, password: env.ADMIN_PASSWORD }),
  }), env);
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  for (const query of ["", "?limit=100000", "?limit=-1", "?all=1"]) {
    const res = await route(new Request(`${ORIGIN}/api/admin/articles${query}`, { headers: { cookie } }), env);
    assert.equal((await res.json()).articles.length, 100, query);
  }
});
