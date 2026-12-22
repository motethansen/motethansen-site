/** docs/bot-blog.md: "/media/... cannot return a bot image". Bot images live under bot-images/, /media only reads media/<yyyy>/<mm>/<id>.<ext>. */
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { route } from "../workers/articles/src/index.js";
import { onRequest } from "../functions/blog/[[path]].js";
import { makeEnv, PNG } from "./helpers.mjs";

const SHA = "a".repeat(64), POST = "b".repeat(16), NAME = `${POST}/${SHA}.png`, KEY = `bot-images/${NAME}`;
const ID = "0123456789abcdef0123456789abcdef0123";
const MEDIA_KEY = `media/2026/12/${ID}.png`;
const HOSTS = ["motethansen.com", "www.motethansen.com", "vizneo.com", "www.vizneo.com"];

function seed() {
  const env = makeEnv();
  env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label, src_disclaimer, src_author_label,
      src_word_count, slug, title, summary, excerpt, body_md, citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES ('p1',1,'s','t','s','e','b','[]','a','d','au',1,'s','T','sum','ex','b','[]','published','h',1000,1,1,1)`).run();
  env.DB.raw.prepare("INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, created_at, updated_at) VALUES ('p1','p',?,1,?,'published',1,1)").run(KEY, KEY);
  env.MEDIA.m.set(KEY, { bytes: PNG, httpMetadata: { contentType: "image/png" } });
  env.MEDIA.m.set(MEDIA_KEY, { bytes: PNG, httpMetadata: { contentType: "image/png" } });
  return env;
}
const get = (env, host, path, method = "GET") => route(new Request(`https://${host}${path}`, { method }), env);

const ATTEMPTS = [
  `/media/${KEY}`,
  `/media/../${KEY}`,
  `/media/2026/12/${NAME}`,
  `/media/2026/12/${POST}/${SHA}.png`,
  `/media/2026/12/${SHA}.png`,
  `/media/%62ot-images/${NAME}`,
  `/media/bot-images%2F${NAME}`,
  `/media/bot%2Dimages/${NAME}`,
  `/media/%2e%2e/${KEY}`,
  `/media/%2E%2E%2F${KEY}`,
  `/media/2026/12/..%2F..%2F${KEY}`,
  `/media/2026/12/%2e%2e/%2e%2e/${KEY}`,
  `/media//${KEY}`,
  `/media/${encodeURIComponent(KEY)}`,
  `/media/${encodeURIComponent(encodeURIComponent(KEY))}`,
  `/${KEY}`,
];

test("/media/... never returns a bot image, on either host, GET or HEAD", async () => {
  const env = seed();
  for (const host of HOSTS) for (const method of ["GET", "HEAD"]) for (const p of ATTEMPTS) {
    const r = await get(env, host, p, method);
    assert.equal(r.status, 404, `${method} ${host}${p}`);
    assert.doesNotMatch(r.headers.get("content-type") || "", /image\//, `${host}${p}`);
  }
});

test("the bot image itself is still served, only through /blog/_img on motethansen.com", async () => {
  const env = seed();
  assert.equal((await get(env, "motethansen.com", `/blog/_img/${NAME}`)).status, 200);
  assert.equal((await get(env, "vizneo.com", `/blog/_img/${NAME}`)).status, 404);
});

test("a normal /media/<yyyy>/<mm>/<id>.<ext> object still works on both hosts", async () => {
  const env = seed();
  for (const host of HOSTS) {
    const r = await get(env, host, `/media/2026/12/${ID}.png`);
    assert.equal(r.status, 200, host);
    assert.equal(r.headers.get("content-type"), "image/png");
    assert.equal(r.headers.get("cache-control"), "public, max-age=31536000, immutable");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  }
});

test("Pages function has no host logic: it returns the Worker's response unchanged", async () => {
  // functions/blog/[[path]].js never reads the host: the Pages project serves motethansen.com only (vizneo.com is not routed to it).
  assert.doesNotMatch(readFileSync(new URL("../functions/blog/[[path]].js", import.meta.url), "utf8"), /hostname|\.host\b|headers\.get\(["']host/i);
  const reply = new Response("worker says hi", { status: 200, headers: { "Content-Type": "text/html" } });
  const env = { ARTICLES: { fetch: async () => reply } };
  const res = await onRequest({ request: new Request("https://motethansen.com/blog"), env, params: {} });
  assert.equal(res, reply);
});
