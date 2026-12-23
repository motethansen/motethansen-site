// VZ-026: the molbot blog on vizneo.com. The shared articles service serves it from the same tables as motethansen.com, told apart by
// the request host. These tests fix: the theme and wording, the safety rules, the isolation between the two sites, the owner's admin for
// vizneo.com, and the importer reading vizneo.com's own feed. Fake values only.
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import worker from "../workers/articles/src/index.js";
import { signSession, SESSION_COOKIE } from "../shared/admin-core.js";
import { runIngest } from "../src/botblog/ingest.js";
import { getIndex, ENV_NAMES } from "../src/botblog/feed.js";
import { makeEnv, makeD1, makeR2 } from "./helpers.mjs";

const P = "b".repeat(16), SHA = "a".repeat(64), KEY = `bot-images/${P}/${SHA}.png`;
const VIZ = "vizneo.com", MOTE = "motethansen.com";

function seed() {
  const env = makeEnv();
  const add = (id, slug, status, o = {}) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, site, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label,
      src_disclaimer, src_author_label, src_authorship_kind, src_author_name, src_editor_label, src_word_count, slug, title, summary, excerpt, body_md,
      citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,'h',?,?,1,1)`).run(
    id, o.site || "vizneo", o.v || 1, slug, "t", "s", "e", "b", o.srcCites || "[]", o.aiLabel ?? "Written by AI", o.disclaimer ?? "d", o.authorLabel || "feed author",
    o.kind ?? null, o.name ?? null, o.editor ?? null, slug, o.title || `Title ${slug}`, "A short summary", "ex", o.body || "Hello there", o.cites || "[]",
    status, o.at ?? 1000, o.created ?? 1);
  const img = (id, key, status) => env.DB.raw.prepare(
    "INSERT INTO bot_images (molbot_id, src_path, src_key, src_bytes, key, status, created_at, updated_at) VALUES (?,?,?,?,?,?,1,1)").run(id, "p", key, 1, key, status);
  return { env, add, img };
}
const get = (env, path, host = VIZ) => route(new Request(`https://${host}${path}`), env);
const text = async (env, path, host = VIZ) => { const r = await get(env, path, host); return { r, t: await r.text() }; };

test("list: vizneo's own theme, header with a current Blog link, footer, and the plain wording", async () => {
  const { env, add } = seed();
  add("p1", "first-post", "published");
  const { r, t } = await text(env, "/blog");
  assert.equal(r.status, 200);
  assert.match(t, /<title>Blog — Vizneo<\/title>/);
  assert.match(t, /Fraunces/); assert.match(t, /DM\+Sans/);
  assert.match(t, /<a href="\/blog" aria-current="page">Blog<\/a>/);
  assert.match(t, /vizneo_shape_logo_color\.svg/); assert.match(t, /&copy; \d{4} Vizneo/);
  assert.match(t, /Written by AI/); assert.match(t, /written by an AI/); assert.match(t, /read and published by the owner/);
  assert.match(t, /Read post/);
  // nothing of the other site
  assert.doesNotMatch(t, /Michael Motet Hansen|style\.css|logo-smartcity|Bot blog|investment advice/);
  // nothing the reader should not see
  assert.doesNotMatch(t, /feed|bucket|molbot|S3|R2|schema|json/i);
});

test("list: empty state is friendly, and the page is 200", async () => {
  const { env } = seed();
  const { r, t } = await text(env, "/blog");
  assert.equal(r.status, 200);
  assert.match(t, /No posts yet/); assert.doesNotMatch(t, /Older|Newer/);
});

test("list: latest post is featured with its cover, earlier posts are listed, and paging says Newer and Older", async () => {
  const { env, add, img } = seed();
  for (let i = 0; i < 12; i++) add(`id${String(i).padStart(2, "0")}`, `post-${i}`, "published", { at: 1000 + i });
  img("id11", KEY, "published");
  await env.MEDIA.put(KEY, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  let { t } = await text(env, "/blog");
  assert.match(t, /bb-feature/); assert.match(t, new RegExp(`/blog/_img/${P}/${SHA}\\.png`));
  assert.match(t, /Earlier posts/); assert.match(t, /Older/); assert.doesNotMatch(t, />Newer</);
  assert.ok(t.indexOf("post-11") < t.indexOf("post-10"));
  ({ t } = await text(env, "/blog/page/2"));
  assert.match(t, />Newer</); assert.doesNotMatch(t, />Older</);
});

test("CSP: script-free on the list, a post, an image and a 404; fonts allowed only from the two font hosts", async () => {
  const { env, add, img } = seed();
  add("p1", "a-post", "published"); img("p1", KEY, "published");
  await env.MEDIA.put(KEY, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  for (const p of ["/blog", "/blog/a-post", `/blog/_img/${P}/${SHA}.png`, "/blog/nope", "/blog/page/9"]) {
    const r = await get(env, p);
    const csp = r.headers.get("content-security-policy");
    assert.match(csp, /default-src 'none'/, p);
    assert.doesNotMatch(csp, /script-src|'unsafe-eval'/, p);
    assert.match(csp, /style-src 'self' 'unsafe-inline' https:\/\/fonts\.googleapis\.com/, p);
    assert.match(csp, /font-src https:\/\/fonts\.gstatic\.com/, p);
    assert.match(csp, /frame-ancestors 'none'/, p);
    if ((r.headers.get("content-type") || "").startsWith("text/html")) assert.doesNotMatch(await r.text(), /<script/i, p);
  }
});

test("drafts and unpublished posts are 404 on vizneo.com, in the list, on the page and in the image route", async () => {
  const { env, add, img } = seed();
  add("d", "a-draft", "draft"); add("u", "gone", "unpublished"); img("d", KEY, "draft");
  await env.MEDIA.put(KEY, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  for (const p of ["/blog/a-draft", "/blog/gone", `/blog/_img/${P}/${SHA}.png`]) assert.equal((await get(env, p)).status, 404, p);
  assert.doesNotMatch((await text(env, "/blog")).t, /a-draft|gone/);
});

test("the two sites do not see each other's posts or images", async () => {
  const { env, add, img } = seed();
  add("m", "mote-post", "published", { site: "motethansen" }); img("m", KEY, "published");
  add("v", "viz-post", "published", { site: "vizneo", at: 2000 });
  await env.MEDIA.put(KEY, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  assert.equal((await get(env, "/blog/mote-post", VIZ)).status, 404);
  assert.equal((await get(env, "/blog/viz-post", MOTE)).status, 404);
  assert.equal((await get(env, `/blog/_img/${P}/${SHA}.png`, VIZ)).status, 404);
  assert.equal((await get(env, `/blog/_img/${P}/${SHA}.png`, MOTE)).status, 200);
  assert.doesNotMatch((await text(env, "/blog", VIZ)).t, /mote-post/);
  assert.doesNotMatch((await text(env, "/blog", MOTE)).t, /viz-post/);
  assert.equal((await get(env, "/blog/viz-post", VIZ)).status, 200);
});

test("a source slug redirects only inside its own site", async () => {
  const { env, add } = seed();
  add("v", "new-address", "published", { site: "vizneo" });
  env.DB.raw.exec("UPDATE bot_posts SET src_slug = 'old-address' WHERE molbot_id = 'v'");
  const r = await get(env, "/blog/old-address", VIZ);
  assert.equal(r.status, 301); assert.equal(r.headers.get("location"), "/blog/new-address");
  assert.equal((await get(env, "/blog/old-address", MOTE)).status, 404);
});

test("post page: bot post shows the AI chip, the author label, the vizneo disclaimer, a full-width cover, the sources, and both back links", async () => {
  const { env, add, img } = seed();
  add("p1", "a-post", "published", {
    body: "Intro with a [link](https://example.com/x) and a [bad](http://example.com/y).\n\n## Heading\n\nText[1].",
    cites: JSON.stringify([{ n: 2, url: "https://example.com/two", title: "Second" }, { n: 1, url: "https://example.com/one", title: "First" }, { n: 3, url: "http://insecure.test", title: "Third" }]),
  });
  img("p1", KEY, "published");
  await env.MEDIA.put(KEY, new Uint8Array([1]), { httpMetadata: { contentType: "image/png" } });
  const { r, t } = await text(env, "/blog/a-post");
  assert.equal(r.status, 200);
  assert.match(t, /<span class="ai-label">Written by AI<\/span><span class="author-label">an AI writer<\/span>/);
  assert.match(t, /read by the site owner before it was published/); assert.doesNotMatch(t, /investment advice|feed author/);
  assert.match(t, /class="article__cover bb-cover"[^>]*width="1200" height="630"/);
  assert.match(t, /<a class="bb-back" href="\/blog">← Blog<\/a>/); assert.match(t, /← All posts/);
  assert.match(t, /<h1[^>]*>Title a-post<\/h1>/);
  assert.match(t, /<ol><li><a href="https:\/\/example\.com\/one"[^>]*>First<\/a><\/li><li><a href="https:\/\/example\.com\/two"[^>]*>Second<\/a><\/li><li>Third<\/li><\/ol>/);
  assert.match(t, /href="https:\/\/example\.com\/x"/); assert.doesNotMatch(t, /href="http:\/\/example\.com\/y"/);
  assert.match(t, /<link rel="canonical" href="https:\/\/vizneo\.com\/blog\/a-post">/);
});

test("post page: raw HTML in the text is escaped, javascript: links are dropped, and a cover from outside our route is not shown", async () => {
  const { env, add } = seed();
  add("p1", "evil", "published", { body: "<script>alert(1)</script> <img src=x onerror=alert(2)> [x](javascript:alert(3)) ![i](https://example.com/i.png)" });
  const { t } = await text(env, "/blog/evil");
  assert.doesNotMatch(t, /<script>alert|<img src=x|href="javascript:/i);
  assert.doesNotMatch(t, /src="https:\/\/example\.com\/i\.png"/);
});

test("post page: an owner post shows the feed's author label and no AI chip; an editor label is a second quiet chip; its own disclaimer", async () => {
  const { env, add } = seed();
  add("o", "owner-post", "published", { v: 2, kind: "owner", name: "Pat Owner", authorLabel: "Written by Pat Owner", editor: "Edited by molbot, an AI editor", disclaimer: "Pat's own note.", aiLabel: "" });
  const { t } = await text(env, "/blog/owner-post");
  assert.match(t, /<span class="author-label">Written by Pat Owner<\/span><span class="editor-label">Edited by molbot, an AI editor<\/span>/);
  assert.doesNotMatch(t, /class="ai-label"/);
  assert.match(t, /Pat's own note\.|Pat&#39;s own note\./);
  assert.doesNotMatch(t, /an AI writer|read by the site owner before it was published/);
  // without an editor label there is no second chip
  add("o2", "owner-two", "published", { v: 2, kind: "owner", name: "Pat Owner", authorLabel: "Written by Pat Owner", aiLabel: "" });
  const two = (await text(env, "/blog/owner-two")).t;
  assert.doesNotMatch(two, /class="editor-label"|class="ai-label"/);
});

test("post page: a bot post under post.v2 and a v1 post both show the AI chip", async () => {
  const { env, add } = seed();
  add("b2", "bot-v2", "published", { v: 2, kind: "bot", name: "molbot" });
  add("b1", "bot-v1", "published", { v: 1 });
  for (const p of ["/blog/bot-v2", "/blog/bot-v1"]) {
    const { t } = await text(env, p);
    assert.match(t, /class="ai-label">Written by AI</, p); assert.doesNotMatch(t, /class="editor-label"/, p);
  }
});

test("every label from the feed is escaped", async () => {
  const { env, add } = seed();
  add("o", "owner-x", "published", { v: 2, kind: "owner", name: "<b>x</b>", authorLabel: "<img src=x onerror=1>", editor: "<script>1</script>", disclaimer: "</p><script>2</script>", aiLabel: "" });
  const { t } = await text(env, "/blog/owner-x");
  assert.doesNotMatch(t, /<img src=x|<script>|<b>x<\/b>/);
  assert.match(t, /&lt;img src=x onerror=1&gt;/); assert.match(t, /&lt;script&gt;1&lt;\/script&gt;/);
});

test("any host that is not a site has no blog; www.vizneo.com is the redirect worker's, not this service's", async () => {
  const { env, add } = seed();
  add("p1", "a-post", "published");
  assert.equal((await get(env, "/blog", "example.test")).status, 404);
  assert.equal((await get(env, "/blog/a-post", "www.vizneo.com")).status, 404);
});

test("the writing pages of vizneo.com link to the blog", async () => {
  const { env } = seed();
  const { t } = await text(env, "/writing/");
  assert.match(t, /<a href="\/blog">Blog<\/a>/);
});

// ---- the owner's admin on vizneo.com ----

const cookie = async () => `${SESSION_COOKIE}=${await signSession(makeEnv().ADMIN_SESSION_SECRET, "michael", Math.floor(Date.now() / 1000))}`;
const aget = async (env, path, host = VIZ) => route(new Request(`https://${host}${path}`, { headers: { cookie: await cookie() } }), env);
const apost = async (env, path, fields, host = VIZ) => route(new Request(`https://${host}${path}`, {
  method: "POST", body: new URLSearchParams(fields), headers: { origin: `https://${host}`, cookie: await cookie() } }), env);

test("admin on vizneo.com lists only vizneo posts and cannot open or change a motethansen post", async () => {
  const { env, add } = seed();
  add("v", "viz-one", "draft", { site: "vizneo", title: "Viz one" });
  add("m", "mote-one", "draft", { site: "motethansen", title: "Mote one" });
  const list = await (await aget(env, "/api/admin/bot-posts")).text();
  assert.match(list, /Viz one/); assert.doesNotMatch(list, /Mote one/);
  const moteList = await (await aget(env, "/api/admin/bot-posts", MOTE)).text();
  assert.match(moteList, /Mote one/); assert.doesNotMatch(moteList, /Viz one/);
  assert.equal((await aget(env, "/api/admin/bot-posts/m")).status, 404);
  assert.equal((await aget(env, "/api/admin/bot-posts/m/failures")).status, 404);
  assert.equal((await aget(env, "/api/admin/bot-posts/m/image")).status, 404);
  const w = await apost(env, "/api/admin/bot-posts/m/publish", { version: "1", title: "x", slug: "mote-one", body: "y" });
  assert.equal(w.status, 404);
  assert.equal(env.DB.raw.prepare("SELECT status FROM bot_posts WHERE molbot_id = 'm'").get().status, "draft");
});

test("only the owner publishes: a draft goes public when the owner publishes it on vizneo.com, and not before", async () => {
  const { env, add } = seed();
  add("v", "viz-one", "draft");
  assert.equal((await get(env, "/blog/viz-one")).status, 404);
  const r = await apost(env, "/api/admin/bot-posts/v/publish", { version: "1", title: "Viz one", slug: "viz-one", body: "Body text" });
  assert.equal(r.status, 303);
  assert.equal((await get(env, "/blog/viz-one")).status, 200);
  assert.equal((await get(env, "/blog/viz-one", MOTE)).status, 404);
  assert.equal((await aget(env, "/api/admin/bot-posts")).status, 200);
  const un = await apost(env, "/api/admin/bot-posts/v/unpublish", { version: "2" });
  assert.equal(un.status, 303);
  assert.equal((await get(env, "/blog/viz-one")).status, 404);
});

// ---- the importer ----

const feedEnv = () => Object.fromEntries(ENV_NAMES.map(n => [n, n === "MOLBOT_S3_ENDPOINT" ? "https://s3.test" : "x-" + n]));
const ienv = () => ({ DB: makeD1(), MEDIA: makeR2(), ...feedEnv() });
const mkPost = (slug, extra = {}) => ({
  schema_version: 1, id: "id-" + slug, slug, title: "T " + slug, summary: "s", excerpt: "e", body_markdown: "body " + slug,
  citations: [{ n: 1, url: "https://example.com/a", title: "A" }], ai_label: "Written by AI", disclaimer: "d", author_label: "a",
  image: null, word_count: 5, approved_at: "2026-01-01T00:00:00Z", ...extra,
});
// A fake object store with one feed per site prefix; every request URL is recorded.
const store = feeds => {
  const calls = [];
  const f = async url => {
    url = String(url); calls.push(url);
    for (const [host, { entries, posts = {} }] of Object.entries(feeds)) {
      const base = `/molbot/exports/sites/${host}/`;
      if (!url.includes(base)) continue;
      const rest = url.slice(url.indexOf(base) + base.length);
      if (rest === "index.json") return new Response(JSON.stringify({ schema_version: 1, entries }), { status: 200 });
      const m = /^posts\/(.+)\.json$/.exec(rest);
      if (m && posts[m[1]]) return new Response(JSON.stringify(posts[m[1]]), { status: 200 });
    }
    return new Response("", { status: 404 });
  };
  f.calls = calls;
  return f;
};
const ent = (...slugs) => slugs.map(s => ({ slug: s, title: "T " + s }));
const q = (env, sql, ...a) => env.DB.raw.prepare(sql).all(...a).map(r => ({ ...r }));
const quiet = fn => async t => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { await fn(t); } finally { console.log = l; console.warn = w; } };

test("importer: a vizneo run reads only vizneo.com's feed and stores drafts for the vizneo site", quiet(async () => {
  const env = ienv();
  const f = store({ "vizneo.com": { entries: ent("v-one"), posts: { "v-one": mkPost("v-one") } }, "motethansen.com": { entries: ent("m-one"), posts: { "m-one": mkPost("m-one") } } });
  const r = await runIngest(env, 100, { fetch: f, site: "vizneo" });
  assert.equal(r.inserted, 1);
  assert.ok(f.calls.length > 0 && f.calls.every(u => u.includes("/sites/vizneo.com/")), f.calls.join("\n"));
  assert.deepEqual(q(env, "SELECT site, slug, status FROM bot_posts"), [{ site: "vizneo", slug: "v-one", status: "draft" }]);
}));

test("importer: a run for one site never withdraws, flags or counts the other site's posts", quiet(async () => {
  const env = ienv();
  const f = store({ "vizneo.com": { entries: ent("v-one"), posts: { "v-one": mkPost("v-one") } }, "motethansen.com": { entries: ent("m-one"), posts: { "m-one": mkPost("m-one") } } });
  await runIngest(env, 100, { fetch: f, site: "motethansen" });
  await runIngest(env, 100, { fetch: f, site: "vizneo" });
  env.DB.raw.exec("UPDATE bot_posts SET status = 'published', first_published_at = 5 WHERE slug IN ('m-one','v-one')");
  for (let i = 0; i < 5; i++) await runIngest(env, 200 + i, { fetch: f, site: "vizneo" });
  const rows = q(env, "SELECT slug, status, missing_runs, withdrawn_at FROM bot_posts ORDER BY slug");
  assert.deepEqual(rows.map(r => [r.slug, r.status, r.missing_runs, r.withdrawn_at]), [["m-one", "published", 0, null], ["v-one", "published", 0, null]]);
}));

test("importer: a slug another post holds is refused and recorded as slug_taken, even when the other post is on the other site", quiet(async () => {
  const env = ienv();
  const f = store({ "vizneo.com": { entries: ent("same-slug"), posts: { "same-slug": mkPost("same-slug", { id: "viz-id" }) } },
    "motethansen.com": { entries: ent("same-slug"), posts: { "same-slug": mkPost("same-slug", { id: "mote-id" }) } } });
  await runIngest(env, 100, { fetch: f, site: "motethansen" });
  const r = await runIngest(env, 110, { fetch: f, site: "vizneo" });
  assert.equal(r.inserted, 0); assert.equal(r.failed, 1);
  assert.deepEqual(q(env, "SELECT molbot_id, site FROM bot_posts"), [{ molbot_id: "mote-id", site: "motethansen" }]);
  const fails = q(env, "SELECT src_slug, last_error FROM bot_failures");
  assert.deepEqual(fails.map(x => x.src_slug), ["vizneo/same-slug"]);
  assert.match(fails[0].last_error, /slug_taken/);
}));

test("importer: an id that belongs to the other site's post is refused and that post is left alone", quiet(async () => {
  const env = ienv();
  const f = store({ "vizneo.com": { entries: ent("v-two"), posts: { "v-two": mkPost("v-two", { id: "id-m-one", title: "Hijack" }) } },
    "motethansen.com": { entries: ent("m-one"), posts: { "m-one": mkPost("m-one") } } });
  await runIngest(env, 100, { fetch: f, site: "motethansen" });
  const r = await runIngest(env, 110, { fetch: f, site: "vizneo" });
  assert.equal(r.failed, 1);
  assert.deepEqual(q(env, "SELECT slug, title, site FROM bot_posts"), [{ slug: "m-one", title: "T m-one", site: "motethansen" }]);
}));

test("importer: failure records of the two sites do not meet, and the admin shows each site's own count", quiet(async () => {
  const env = ienv();
  const bad = { ...mkPost("bad-one"), schema_version: 9 };
  const f = store({ "vizneo.com": { entries: ent("bad-one"), posts: { "bad-one": bad } }, "motethansen.com": { entries: ent("bad-one"), posts: { "bad-one": bad } } });
  await runIngest(env, 100, { fetch: f, site: "vizneo" });
  assert.deepEqual(q(env, "SELECT src_slug, fail_count FROM bot_failures"), [{ src_slug: "vizneo/bad-one", fail_count: 1 }]);
  await runIngest(env, 110, { fetch: f, site: "motethansen" });
  assert.deepEqual(q(env, "SELECT src_slug, fail_count FROM bot_failures ORDER BY src_slug").map(x => x.src_slug), ["bad-one", "vizneo/bad-one"]);
}));

test("importer: a post for the other site's host is WRONG_SITE; post.v2 owner posts are stored with their authorship", quiet(async () => {
  const env = ienv();
  const owner = mkPost("v-owner", { schema_version: 2, ai_label: null, author_label: "Written by Pat", disclaimer: "own note",
    authorship: { kind: "owner", name: "Pat", editor_label: "Edited by molbot, an AI editor" } });
  const wrong = { ...mkPost("v-wrong"), site: "motethansen.com" };
  const f = store({ "vizneo.com": { entries: ent("v-owner", "v-wrong"), posts: { "v-owner": owner, "v-wrong": wrong } } });
  const r = await runIngest(env, 100, { fetch: f, site: "vizneo" });
  assert.equal(r.inserted, 1); assert.equal(r.failed, 1);
  const row = q(env, "SELECT site, src_authorship_kind, src_author_name, src_editor_label, src_ai_label FROM bot_posts")[0];
  assert.deepEqual(row, { site: "vizneo", src_authorship_kind: "owner", src_author_name: "Pat", src_editor_label: "Edited by molbot, an AI editor", src_ai_label: "" });
}));

test("importer: BAD_AUTHORSHIP fails a v2 post with no valid authorship", quiet(async () => {
  const env = ienv();
  const f = store({ "vizneo.com": { entries: ent("no-auth"), posts: { "no-auth": mkPost("no-auth", { schema_version: 2 }) } } });
  const r = await runIngest(env, 100, { fetch: f, site: "vizneo" });
  assert.equal(r.failed, 1);
  assert.match(q(env, "SELECT last_error FROM bot_failures")[0].last_error, /BAD_AUTHORSHIP/);
}));

test("importer: an unknown site is refused and the feed reader will not guess a prefix", async () => {
  const env = ienv();
  const l = console.log; console.log = () => {};
  try { assert.equal((await runIngest(env, 1, { fetch: store({}), site: "nope" })).skipped, "unknown_site"); } finally { console.log = l; }
  assert.equal((await getIndex(feedEnv(), { fetch: store({}), site: "nope" })).error.type, "invalid");
});

test("cron: minute 47 runs vizneo's import, minute 17 motethansen's, and any other cron keeps the old behaviour", async () => {
  const seen = [];
  const f = async url => { seen.push(String(url)); return new Response("", { status: 404 }); };
  const env = { DB: makeD1(), MEDIA: makeR2(), ...feedEnv() };
  const orig = globalThis.fetch; globalThis.fetch = f;
  const l = console.log, w = console.warn; console.log = console.warn = () => {};
  try {
    for (const cron of ["47 */6 * * *", "17 */6 * * *", undefined]) {
      let waited; worker.scheduled({ cron }, env, { waitUntil: p => { waited = p; } }); await waited;
    }
  } finally { globalThis.fetch = orig; console.log = l; console.warn = w; }
  assert.deepEqual(seen.map(u => /sites\/([a-z.]+)\//.exec(u)[1]), ["vizneo.com", "motethansen.com", "motethansen.com"]);
});

// ---- added after the independent review ----

test("importer: a motethansen run whose index lacks a post never touches vizneo rows, however many runs", quiet(async () => {
  const env = ienv();
  const f = store({ "vizneo.com": { entries: ent("v-one"), posts: { "v-one": mkPost("v-one") } },
    "motethansen.com": { entries: ent("m-one", "m-two"), posts: { "m-one": mkPost("m-one"), "m-two": mkPost("m-two") } } });
  await runIngest(env, 100, { fetch: f, site: "vizneo" });
  await runIngest(env, 100, { fetch: f, site: "motethansen" });
  env.DB.raw.exec("UPDATE bot_posts SET status = 'published', first_published_at = 5");
  // molbot drops m-two from motethansen's index: after three runs it is withdrawn there, and only there
  const f2 = store({ "vizneo.com": { entries: ent("v-one"), posts: { "v-one": mkPost("v-one") } },
    "motethansen.com": { entries: ent("m-one"), posts: { "m-one": mkPost("m-one") } } });
  for (let i = 0; i < 4; i++) await runIngest(env, 200 + i, { fetch: f2, site: "motethansen" });
  const rows = q(env, "SELECT slug, status, missing_runs FROM bot_posts ORDER BY slug");
  assert.deepEqual(rows.map(r => [r.slug, r.status, r.missing_runs]), [["m-one", "published", 0], ["m-two", "unpublished", 3], ["v-one", "published", 0]]);
}));

test("importer: a vizneo failure record is cleared when the post later reads as valid", quiet(async () => {
  const env = ienv();
  const bad = { ...mkPost("fix-me"), schema_version: 9 };
  await runIngest(env, 100, { fetch: store({ "vizneo.com": { entries: ent("fix-me"), posts: { "fix-me": bad } } }), site: "vizneo" });
  assert.deepEqual(q(env, "SELECT src_slug FROM bot_failures"), [{ src_slug: "vizneo/fix-me" }]);
  await runIngest(env, 110, { fetch: store({ "vizneo.com": { entries: ent("fix-me"), posts: { "fix-me": mkPost("fix-me") } } }), site: "vizneo" });
  assert.deepEqual(q(env, "SELECT src_slug FROM bot_failures"), []);
  assert.deepEqual(q(env, "SELECT slug, site FROM bot_posts"), [{ slug: "fix-me", site: "vizneo" }]);
}));

test("admin: no action on a post of the other site changes it (save, publish, unpublish, use-molbot, keep-mine), on either host", async () => {
  const { env, add } = seed();
  add("m", "mote-one", "published", { site: "motethansen", title: "Mote one" });
  add("v", "viz-one", "published", { site: "vizneo", title: "Viz one" });
  const snap = () => JSON.stringify(q2(env));
  const q2 = e => e.DB.raw.prepare("SELECT molbot_id, title, slug, status, version, owner_edited_at FROM bot_posts ORDER BY molbot_id").all().map(r => ({ ...r }));
  const before = snap();
  for (const action of ["save", "publish", "unpublish", "use-molbot", "keep-mine"]) {
    const fields = { version: "1", title: "Hijacked", slug: "hijacked", body: "x" };
    assert.equal((await apost(env, `/api/admin/bot-posts/m/${action}`, fields, VIZ)).status, 404, `vizneo host, ${action}`);
    assert.equal((await apost(env, `/api/admin/bot-posts/v/${action}`, fields, MOTE)).status, 404, `motethansen host, ${action}`);
  }
  assert.equal(snap(), before);
});

test("admin: a redirect is protected only inside its own site (a vizneo source slug does not block a motethansen rename)", async () => {
  const { env, add } = seed();
  add("v", "viz-new", "published", { site: "vizneo" });
  env.DB.raw.exec("UPDATE bot_posts SET src_slug = 'taken-by-redirect' WHERE molbot_id = 'v'");
  add("m", "mote-draft", "draft", { site: "motethansen" });
  let r = await apost(env, "/api/admin/bot-posts/m/save", { version: "1", title: "Mote", slug: "taken-by-redirect", body: "x" }, MOTE);
  assert.equal(r.status, 303);
  // inside the same site it is still refused
  add("v2", "viz-draft", "draft", { site: "vizneo" });
  r = await apost(env, "/api/admin/bot-posts/v2/save", { version: "1", title: "Viz", slug: "taken-by-redirect", body: "x" }, VIZ);
  assert.equal(r.status, 409);
});

test("an owner post with no disclaimer of its own shows none on vizneo.com (its standard line says an AI wrote it); motethansen.com is unchanged", async () => {
  const { env, add } = seed();
  add("o", "owner-v", "published", { site: "vizneo", v: 2, kind: "owner", name: "Pat", authorLabel: "Written by Pat", aiLabel: "", disclaimer: "" });
  add("o2", "owner-m", "published", { site: "motethansen", v: 2, kind: "owner", name: "Pat", authorLabel: "Written by Pat", aiLabel: "", disclaimer: "" });
  const v = (await text(env, "/blog/owner-v", VIZ)).t;
  assert.doesNotMatch(v, /class="disclaimer|drafted by an AI|written by an AI|class="ai-label"/);
  const m = (await text(env, "/blog/owner-m", MOTE)).t;
  assert.match(m, /class="disclaimer bb-disclaimer"/); assert.match(m, /investment advice/);
});

test("host names that are also object property names are not sites (no blog, no admin, no error)", async () => {
  const { env } = seed();
  for (const host of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
    assert.equal((await get(env, "/blog", host)).status, 404, host);
    assert.equal((await aget(env, "/api/admin/bot-posts", host)).status, 404, host);
  }
});
