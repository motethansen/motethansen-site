// VZ-027: on vizneo.com the author of a post is a small picture plus a label that link to the character's profile, the top of /blog has
// the "Meet the AI team" block, and /blog/_author/<slug>.json lists a character's newest posts for the profile page. Fake values only.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { route } from "../workers/articles/src/index.js";
import { AI_TEAM, BLOG_FACES, avatarSrc, characterBySlug, characterOf } from "../workers/articles/src/ai-team.js";
import { makeEnv } from "./helpers.mjs";

const VIZ = "vizneo.com", MOTE = "motethansen.com";
const P = "b".repeat(16), SHA = "a".repeat(64), KEY = `bot-images/${P}/${SHA}.png`;

function seed() {
  const env = makeEnv();
  let n = 0;
  const add = (slug, o = {}) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, site, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label,
      src_disclaimer, src_author_label, src_authorship_kind, src_author_name, src_editor_label, src_word_count, slug, title, summary, excerpt, body_md,
      citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,'h',?,?,1,1)`).run(
    `id${String(++n).padStart(3, "0")}`, o.site || "vizneo", o.kind ? 2 : 1, slug, "t", "s", "e", "b", "[]", "Written by AI", "d", o.label ?? "molbot, an AI writer",
    o.kind ?? null, o.name ?? null, o.editor ?? null, slug, o.title || `Title ${slug}`, "A short summary", "ex", "Hello there",
    o.cites ?? '[{"n":1,"title":"A source","url":"https://example.com/a"}]', o.status || "published", o.at ?? 1000 + n, 1);
  return { env, add };
}
// The page's own stylesheet names these classes, so the checks below look at the markup only.
const text = async (env, path, host = VIZ) => { const r = await route(new Request(`https://${host}${path}`), env); return { r, t: (await r.text()).replace(/<style>[\s\S]*?<\/style>/g, "") }; };
const link = c => `<a class="author-link" href="/ai-team/${c}">`;

test("the roster: 22 characters, unique slugs, every face of /blog exists, Chef Nova without alcohol", () => {
  assert.equal(AI_TEAM.length, 22);
  assert.equal(new Set(AI_TEAM.map(c => c.slug)).size, 22);
  for (const c of AI_TEAM) { assert.ok(c.name && c.show && c.alt && c.labels.length, c.slug); assert.ok(c.labels.includes(c.labels[0])); }
  for (const s of BLOG_FACES) assert.ok(characterBySlug(s), s);
  const nova = characterBySlug("chef-nova");
  assert.doesNotMatch(nova.show, /sommelier/i);
  assert.equal(nova.labels.length, 2);
  assert.equal(characterBySlug("constructor"), null); assert.equal(characterBySlug("__proto__"), null); assert.equal(characterBySlug(undefined), null);
});

test("the roster matches the shared characters.json, when that file is at hand (set AI_TEAM_JSON to its path)", { skip: !process.env.AI_TEAM_JSON || !existsSync(process.env.AI_TEAM_JSON) }, () => {
  const file = JSON.parse(readFileSync(process.env.AI_TEAM_JSON, "utf8")).characters;
  assert.deepEqual(file.map(c => c.slug), AI_TEAM.map(c => c.slug));
  for (const c of file) {
    const mine = characterBySlug(c.slug);
    assert.equal(mine.name, c.name, c.slug); assert.equal(mine.alt, c.alt_no_alcohol ?? c.alt, c.slug);
    assert.deepEqual(mine.labels, [c.author_label, ...(c.author_label_no_alcohol ? [c.author_label_no_alcohol] : [])], c.slug);
    assert.equal(mine.show, c.author_label_no_alcohol || c.author_label, c.slug);
  }
});

test("characterOf: v2 bot by name, v1 by exact label, owner never, no match null", () => {
  assert.equal(characterOf({ src_authorship_kind: "bot", src_author_name: "Juno", src_author_label: "whatever" }).slug, "juno");
  assert.equal(characterOf({ src_authorship_kind: null, src_author_label: "Molly, AI dispatcher" }).slug, "molly");
  assert.equal(characterOf({ src_authorship_kind: "owner", src_author_name: "Juno", src_author_label: "Juno, AI orchestrator" }), null);
  for (const row of [
    { src_authorship_kind: "bot", src_author_name: "juno" }, { src_authorship_kind: "bot", src_author_name: "Juno " }, { src_authorship_kind: "bot", src_author_name: null },
    { src_authorship_kind: null, src_author_label: "juno, AI orchestrator" }, { src_authorship_kind: null, src_author_label: "Juno, AI orchestrator " },
    { src_authorship_kind: null, src_author_label: "Juno" }, { src_authorship_kind: null, src_author_label: "" }, { src_authorship_kind: "other", src_author_name: "Juno" }, null,
  ]) assert.equal(characterOf(row), null, JSON.stringify(row));
});

test("post page, v2 bot post: the character's picture and label link to the profile; chip, disclaimer, sources and back links stay", async () => {
  const { env, add } = seed();
  add("a-post", { kind: "bot", name: "Juno", label: "Juno, AI orchestrator" });
  const { r, t } = await text(env, "/blog/a-post");
  assert.equal(r.status, 200);
  assert.ok(t.includes(`<span class="ai-label">Written by AI</span>${link("juno")}<img class="author-avatar" src="https://cdn.vizneo.com/ai-team/juno/avatar-v1.webp" alt="" width="512" height="512" decoding="async"><span class="author-label">Juno, AI orchestrator</span></a>`));
  assert.match(t, /read by the site owner before it was published/);
  assert.match(t, /<section class="sources"><h2>Sources<\/h2><ol>/);
  assert.match(t, /← Blog/); assert.match(t, /← All posts/);
});

test("post page, v1 post: matched by the exact label; no match shows the site's own label, no link, no picture", async () => {
  const { env, add } = seed();
  add("v1-post", { label: "Quill, AI writer" });
  add("unknown-v1", { label: "Quill, AI writer, junior" });
  add("unknown-v2", { kind: "bot", name: "Nobody" });
  let { t } = await text(env, "/blog/v1-post");
  assert.ok(t.includes(link("quill"))); assert.match(t, /<span class="ai-label">Written by AI<\/span>/);
  for (const slug of ["unknown-v1", "unknown-v2"]) {
    ({ t } = await text(env, `/blog/${slug}`));
    assert.ok(t.includes('<span class="ai-label">Written by AI</span><span class="author-label">an AI writer</span>'), slug);
    assert.doesNotMatch(t, /author-link|author-avatar|\/ai-team\//, slug);
  }
});

test("a guest from the product team has a profile on this site too, so it links there; Chef Nova shows the label without alcohol", async () => {
  const { env, add } = seed();
  add("marlo-post", { kind: "bot", name: "Marlo" });
  add("nova-post", { label: "Chef Nova, WineDragons' AI chef-sommelier" });
  add("nova-post-2", { label: "Chef Nova, WineDragons' AI chef" });
  let { t } = await text(env, "/blog/marlo-post");
  assert.ok(t.includes(link("marlo")));
  for (const slug of ["nova-post", "nova-post-2"]) {
    ({ t } = await text(env, `/blog/${slug}`));
    assert.ok(t.includes(link("chef-nova")), slug);
    assert.ok(t.includes("Chef Nova, WineDragons&#39; AI chef</span>"), slug);
    assert.doesNotMatch(t, /sommelier/);
  }
});

test("an owner post never gets a character, a picture or an AI chip, even when the owner's name is a character's name", async () => {
  const { env, add } = seed();
  add("owner-post", { kind: "owner", name: "Juno", label: "Juno, AI orchestrator", editor: "Edited by molbot, an AI editor" });
  add("owner-2", { kind: "owner", name: "Michael", label: "Michael Hansen" });
  for (const [slug, label] of [["owner-post", "Juno, AI orchestrator"], ["owner-2", "Michael Hansen"]]) {
    const { t } = await text(env, `/blog/${slug}`);
    assert.doesNotMatch(t, /author-link|author-avatar|\/ai-team\/|ai-label|Written by AI/, slug);
    assert.ok(t.includes(`<span class="author-label">${label}</span>`), slug);
  }
  const { t: list } = await text(env, "/blog");
  assert.doesNotMatch(list, /author-link|author-avatar/);
  assert.match(list, /<span class="author-label">Michael Hansen<\/span>/);
});

test("author text from a post is untrusted: a script tag does nothing, a crafted label or name makes no link", async () => {
  const { env, add } = seed();
  add("evil-v1", { label: '<script>alert(1)</script>' });
  add("evil-v2", { kind: "bot", name: '<img src=x onerror=alert(1)>' });
  add("evil-link", { label: 'Juno, AI orchestrator" href="https://evil.example' });
  add("evil-owner", { kind: "owner", name: "x", label: '<script>alert(2)</script>' });
  for (const slug of ["evil-v1", "evil-v2", "evil-link", "evil-owner"]) {
    const { t } = await text(env, `/blog/${slug}`);
    assert.doesNotMatch(t, /<script|<img src=x|evil\.example|\/ai-team\/|author-link/, slug);
  }
  const { t: list } = await text(env, "/blog");
  assert.doesNotMatch(list, /<script|<img src=x|evil\.example|author-link/);
  assert.match(list, /&lt;script&gt;alert\(2\)&lt;\/script&gt;/);
});

test("list: the featured post and the earlier posts show their authors; the team block is at the top of page 1 only", async () => {
  const { env, add } = seed();
  for (let i = 0; i < 12; i++) add(`post-${i}`, i === 11 ? { kind: "bot", name: "Molly", at: 2000 + i } : { label: "Pip, AI personal assistant", at: 2000 + i });
  let { t } = await text(env, "/blog");
  assert.ok(t.includes(link("molly")) && t.includes(link("pip")));
  assert.match(t, /<p class="bb-author">/);
  assert.match(t, /loading="lazy"/);   // the faces and the earlier posts' avatars; the featured post's avatar is not lazy
  assert.ok(t.indexOf('class="bb-team"') > t.indexOf("</header>") && t.indexOf('class="bb-team"') < t.indexOf("bb-feature"));
  assert.match(t, /<h2 id="bb-team-h">Meet the AI team<\/h2>/);
  assert.match(t, /<a class="bb-team__all" href="\/ai-team">See all 22 characters<\/a>/);
  for (const s of BLOG_FACES) assert.ok(t.includes(`<li><a href="/ai-team/${s}"><img src="https://cdn.vizneo.com/ai-team/${s}/avatar-v1.webp" alt="`), s);
  assert.equal((t.match(/class="bb-team__faces"/g) ?? []).length, 1);
  ({ t } = await text(env, "/blog/page/2"));
  assert.doesNotMatch(t, /bb-team/); assert.match(t, /author-link/);
});

test("list: the team block is also on the empty page, and there is no script or loosened policy", async () => {
  const { env } = seed();
  const { r, t } = await text(env, "/blog");
  assert.match(t, /bb-team/); assert.match(t, /No posts yet/);
  const csp = r.headers.get("content-security-policy");
  assert.match(csp, /default-src 'none'/); assert.match(csp, /img-src 'self' https:\/\/cdn\.vizneo\.com;/); assert.doesNotMatch(csp, /script-src/);
  assert.doesNotMatch(csp, /img-src[^;]*(\*|https:(?!\/))/, "pictures from cdn.vizneo.com only");
  assert.doesNotMatch(t, /<script/i);
});

test("motethansen.com's blog is unchanged: no author links, no team block, no author endpoint", async () => {
  const { env, add } = seed();
  add("mh-post", { site: "motethansen", label: "molbot, an AI writer" });
  add("mh-juno", { site: "motethansen", label: "Juno, AI orchestrator" });
  for (const path of ["/blog", "/blog/mh-post", "/blog/mh-juno"]) {
    const { t } = await text(env, path, MOTE);
    assert.doesNotMatch(t, /ai-team|author-link|author-avatar|bb-team|bb-author/, path);
  }
  assert.ok((await text(env, "/blog/mh-post", MOTE)).t.includes("molbot, an AI writer"));
  assert.equal((await text(env, "/blog/_author/juno.json", MOTE)).r.status, 404);
  // The picture host is allowed on vizneo.com blog pages only: motethansen.com keeps img-src 'self'.
  assert.match((await text(env, "/blog", MOTE)).r.headers.get("content-security-policy"), /img-src 'self';/);
});

test("/blog/_author/<slug>.json: the five newest published posts of this site by that character, only slug, title and date", async () => {
  const { env, add } = seed();
  for (let i = 0; i < 7; i++) add(`j-${i}`, { kind: "bot", name: "Juno", at: 3000 + i * 86400, title: `Juno post ${i}` });
  add("j-v1", { label: "Juno, AI orchestrator", at: 3000 + 20 * 86400, title: "Juno v1" });
  add("j-draft", { kind: "bot", name: "Juno", status: "draft", at: 9999999 });
  add("j-other-site", { kind: "bot", name: "Juno", site: "motethansen", at: 9999998 });
  add("j-owner", { kind: "owner", name: "Juno", label: "Juno, AI orchestrator", at: 9999997 });
  add("molly-post", { kind: "bot", name: "Molly", at: 9999996 });
  add("j-lookalike", { label: "juno, AI orchestrator", at: 9999995 });
  const { r, t } = await text(env, "/blog/_author/juno.json");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /application\/json/);
  const { posts } = JSON.parse(t);
  assert.deepEqual(posts.map(p => p.slug), ["j-v1", "j-6", "j-5", "j-4", "j-3"]);
  assert.deepEqual(Object.keys(posts[0]).sort(), ["published_at", "slug", "title"]);
  assert.match(posts[0].published_at, /^\d{4}-\d{2}-\d{2}$/);
  assert.equal(posts[0].title, "Juno v1");
  assert.deepEqual(JSON.parse((await text(env, "/blog/_author/pip.json")).t), { posts: [] });
  assert.doesNotMatch(t, /body|summary|author|status|molbot_id/);
});

test("/blog/_author: an unknown character, an odd path and a post slug are all 404", async () => {
  const { env, add } = seed();
  add("a-post");
  for (const path of ["/blog/_author/nobody.json", "/blog/_author/constructor.json", "/blog/_author/juno", "/blog/_author/juno.json/x", "/blog/_author/", "/blog/_author/..%2Fjuno.json", "/blog/_author/Juno.json"]) {
    assert.equal((await text(env, path)).r.status, 404, path);
  }
});

test("the footer of vizneo.com's pages links to the AI team; the main menu does not", async () => {
  const { env, add } = seed();
  add("a-post");
  for (const path of ["/blog", "/blog/a-post"]) {
    const { t } = await text(env, path);
    assert.match(t, /<footer class="vf">.*<a href="\/ai-team">Meet the AI team<\/a>/s, path);
    const nav = t.slice(t.indexOf("<header"), t.indexOf("</header>"));
    assert.doesNotMatch(nav, /ai-team/, path);
  }
});

test("Chef Nova's picture alt text has no wine words, and every picture is on cdn.vizneo.com", () => {
  const nova = AI_TEAM.find(c => c.slug === "chef-nova");
  assert.ok(!/sommelier|wine|alcohol/i.test(nova.alt), nova.alt);
  for (const c of AI_TEAM) assert.equal(avatarSrc(c), `https://cdn.vizneo.com/ai-team/${c.slug}/avatar-v1.webp`);
});
