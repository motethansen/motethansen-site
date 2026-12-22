/**
 * Byte-for-byte snapshots of the default (non-strict) rendering paths. Fixtures live in tests/snapshots/ and were
 * generated from the code before strict mode was added. Regenerate only on purpose: UPDATE_SNAPSHOTS=1 node --test.
 */
import { createHash } from "node:crypto";
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { route } from "../workers/articles/src/index.js";
import { renderMarkdown } from "../workers/articles/src/render.js";
import { makeEnv } from "./helpers.mjs";

const DIR = new URL("./snapshots/", import.meta.url);
function expectSnapshot(name, actual) {
  const file = new URL(name, DIR);
  if (process.env.UPDATE_SNAPSHOTS === "1" && !existsSync(file)) writeFileSync(file, actual);
  assert.equal(actual, readFileSync(file, "utf8"), `snapshot ${name} changed`);
}

export const SAMPLE_MD = [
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

const SEED = [
  ["alpha-post", "Alpha post", "First *post* with a [link](https://example.com).\n\n![img](/media/a.png)\n\n<script>x</script>", '["motethansen","vizneo"]', 1700000300],
  ["beta-post", "Beta post", "Second post\n\n- a\n- b\n\nhttps://youtu.be/dQw4w9WgXcQ", '["motethansen","vizneo"]', 1700000200],
  ["gamma-post", "Gamma post", "Third post", '["motethansen"]', 1700000100],
];
function seededEnv() {
  const env = makeEnv();
  SEED.forEach(([slug, title, body, sites, at], i) =>
    env.DB.raw.prepare(`INSERT INTO articles (id, slug, title, description, body_md, sites, status, published_at, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 'published', ?, ?, ?)`).run(`00000000-0000-4000-8000-00000000000${i}`, slug, title, `About ${title}`, body, sites, at, at, at));
  return env;
}
const get = async (host, path) => {
  const res = await route(new Request(`https://${host}${path}`), seededEnv());
  const headers = [...res.headers].sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${k}: ${v}`).join("\n");
  return `${res.status}\n${headers}\n\n${await res.text()}`;
};

test("snapshots (default mode)", async t => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 5, 1) });
  t.after(() => mock.timers.reset());
  expectSnapshot("render-default.html", renderMarkdown(SAMPLE_MD));
  expectSnapshot("render-default-noembeds.html", renderMarkdown(SAMPLE_MD, { embeds: false }));
  expectSnapshot("writing-list.motethansen.txt", await get("motethansen.com", "/writing/"));
  expectSnapshot("writing-list.vizneo.txt", await get("vizneo.com", "/writing/"));
  expectSnapshot("writing-slug.motethansen.txt", await get("motethansen.com", "/writing/alpha-post/"));
  expectSnapshot("writing-slug.vizneo.txt", await get("vizneo.com", "/writing/beta-post/"));
});

// What is protected: the home page Pages serves at "/" (and, as its fallback, for unknown paths) is the static file
// public/index.html. The hash was taken from origin/main's copy; this fails if the file changes without a deliberate update.
// vizneo.com's own home page is NOT served by this repo (a separate Vite app Worker), so it cannot be snapshotted here.
test("home page file public/index.html is unchanged from main", () => {
  const sha = createHash("sha256").update(readFileSync(new URL("../public/index.html", import.meta.url))).digest("hex");
  assert.equal(sha, readFileSync(new URL("home.motethansen.sha256", DIR), "utf8").trim(), "public/index.html changed");
});
