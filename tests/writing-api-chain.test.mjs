// /api/writing (what the home page and /writing read) on top of the articles Worker and the test database.
import test from "node:test";
import assert from "node:assert/strict";
import { onRequestGet } from "../functions/api/writing.js";
import { route } from "../workers/articles/src/index.js";
import { makeEnv } from "./helpers.mjs";

const ORIGIN = "https://motethansen.com";
const BASE = 1_700_000_000;
const pad = n => String(n).padStart(5, "0");

/** The site's function with its ARTICLES binding wired to the real Worker routes over the test database. */
function chain() {
  const worker = makeEnv();
  const env = { ARTICLES: { fetch: (input, init) => route(new Request(input, init), worker) } };
  const api = async (query = "") => {
    const res = await onRequestGet({ request: new Request(`${ORIGIN}/api/writing${query}`), env });
    assert.equal(res.status, 200);
    return res.json();
  };
  return { worker, api };
}

function add(worker, key, { at = BASE, cover = null, external = null, source = null, platform = null } = {}) {
  worker.DB.raw.prepare(
    `INSERT INTO articles (id, slug, title, description, body_md, cover, tags, sites, status, published_at, created_at, updated_at, external_url, source, platform)
     VALUES (?, ?, ?, 'About it', 'Text', ?, '["ai"]', '["motethansen"]', 'published', ?, ?, ?, ?, ?, ?)`,
  ).run(`id-${key}`, `post-${key}`, `Post ${key}`, cover, at, at, at, external, source, platform);
}

/** Seeds `count` articles, inserted oldest first, and returns their titles newest first. */
function seed(worker, count) {
  for (let i = count - 1; i >= 0; i--) add(worker, pad(i), { at: BASE - i * 60 });
  return Array.from({ length: count }, (_, i) => `Post ${pad(i)}`);
}

for (const count of [0, 500, 501, 1001]) {
  test(`${count} published articles: ?all=1 returns every one, the home list the newest 9, RSS the newest 30`, async () => {
    const { worker, api } = chain();
    const expected = seed(worker, count);

    const all = await api("?all=1");
    assert.equal(all.total, count);
    assert.equal(all.posts.length, count);
    assert.deepEqual(all.posts.map(p => p.title), expected); // newest first, oldest last
    assert.equal(new Set(all.posts.map(p => p.url)).size, count);

    const home = await api();
    assert.equal(home.total, count);
    assert.deepEqual(home.posts.map(p => p.title), expected.slice(0, 9));

    const rss = await (await route(new Request(`${ORIGIN}/writing/rss.xml`), worker)).text();
    assert.equal((rss.match(/<item>/g) || []).length, Math.min(count, 30));
  });
}

test("the response and each post keep their fields", async () => {
  const { worker, api } = chain();
  add(worker, "native", { at: BASE + 60, cover: "/media/2023/11/a.png" });
  add(worker, "linked", { external: "https://example.com/p/linked", source: "Elsewhere", platform: "Substack", cover: "https://substackcdn.com/c.png" });

  const expected = [
    {
      title: "Post native", url: `${ORIGIN}/writing/post-native/`, date: new Date((BASE + 60) * 1000).toISOString(),
      image: `${ORIGIN}/media/2023/11/a.png`, description: "About it", source: "Michael Motet Hansen", platform: "motethansen.com",
      sourceLink: `${ORIGIN}/writing/`, sourceId: "native", slug: "post-native", tags: ["ai"],
    },
    {
      title: "Post linked", url: "https://example.com/p/linked", date: new Date(BASE * 1000).toISOString(),
      image: `/img?u=${encodeURIComponent("https://substackcdn.com/c.png")}`, description: "About it", source: "Elsewhere",
      platform: "Substack", sourceLink: "", sourceId: "external", slug: "post-linked", tags: ["ai"],
    },
  ];
  assert.deepEqual(await api("?all=1"), { posts: expected, total: 2 });
  assert.deepEqual(await api(), { posts: expected, total: 2 });
});
