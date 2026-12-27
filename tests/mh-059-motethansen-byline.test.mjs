// MH-059: on motethansen.com post pages, a post signed by Molly, Tilda or Chef Nova shows that character's roster label as plain text in
// place of "molbot, an AI writer". No link, no picture, no other page changes. Fake values only.
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { themeOf } from "../workers/articles/src/blog.js";
import { AI_TEAM } from "../workers/articles/src/ai-team.js";
import { makeEnv } from "./helpers.mjs";

const VIZ = "vizneo.com", MOTE = "motethansen.com";
const DEFAULT = "molbot, an AI writer";
const CHIP = '<span class="ai-label">Written by AI</span>';
const MOLLY = "Molly, AI dispatcher", TILDA = "Tilda, AI scrum master", NOVA = "Chef Nova, WineDragons&#39; AI chef";
const CSP = "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function seed() {
  const env = makeEnv();
  let n = 0;
  const add = (slug, o = {}) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, site, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label,
      src_disclaimer, src_author_label, src_authorship_kind, src_author_name, src_editor_label, src_word_count, slug, title, summary, excerpt, body_md,
      citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,'h',?,?,1,1)`).run(
    `id${String(++n).padStart(3, "0")}`, o.site || "motethansen", o.kind ? 2 : 1, slug, "t", "s", "e", "b", "[]", "Written by AI", "d", o.label === undefined ? DEFAULT : o.label,
    o.kind ?? null, o.name ?? null, o.editor ?? null, slug, `Title ${slug}`, "A short summary", "ex", "Hello there",
    "[]", "published", 1000 + n, 1);
  return { env, add };
}
const get = async (env, path, host = MOTE) => {
  const r = await route(new Request(`https://${host}${path}`), env);
  const raw = await r.text();
  return { r, raw, t: raw.replace(/<style>[\s\S]*?<\/style>/g, "") };
};
const byline = t => t.match(/<p class="article__meta bb-byline">.*?<\/p>/s)?.[0];
// The whole byline: chip (AI posts), one plain author span, the date. Nothing else can be in it.
const assertByline = (t, label, message) => {
  const found = byline(t) ?? "";
  const head = `<p class="article__meta bb-byline">${CHIP}<span class="author-label">${label}</span><time datetime="`;
  assert.ok(found.startsWith(head), `${message}: ${found}`);
  assert.match(found.slice(head.length), /^[0-9T:.Z-]+">[^<]+<\/time><\/p>$/, message);
};
const assertNoTeam = (t, message) => assert.doesNotMatch(t, /author-link|author-avatar|\/ai-team|bb-author|bb-team|cdn\.vizneo\.com/, message);

async function check(cases, label) {
  const { env, add } = seed();
  cases.forEach((o, i) => add(`post-${i}`, o));
  for (const [i, o] of cases.entries()) {
    const { r, t } = await get(env, `/blog/post-${i}`);
    const message = JSON.stringify(o);
    assert.equal(r.status, 200, message);
    assertByline(t, label, message);
    assertNoTeam(t, message);
    assert.equal(r.headers.get("content-security-policy"), CSP, message);
  }
}

test("motethansen.com gets its own narrow setting, not the team", () => {
  assert.equal(themeOf("motethansen").team, undefined);
  assert.deepEqual(themeOf("motethansen").bylineCharacters, ["molly", "tilda", "chef-nova"]);
  assert.equal(themeOf("vizneo").bylineCharacters, undefined);
});

test("Molly: a v2 bot post by name and a v1 post by exact label show the roster label", async () => {
  await check([{ kind: "bot", name: "Molly" }, { label: MOLLY }], MOLLY);
});

test("Tilda: a v2 bot post by name and a v1 post by exact label show the roster label", async () => {
  await check([{ kind: "bot", name: "Tilda" }, { label: TILDA }], TILDA);
});

test("Chef Nova: by name and by both v1 labels, always the label without alcohol", async () => {
  await check([{ kind: "bot", name: "Chef Nova" }, { label: "Chef Nova, WineDragons' AI chef" }, { label: "Chef Nova, WineDragons' AI chef-sommelier" },
    { kind: "bot", name: "Chef Nova", label: "Chef Nova, WineDragons' AI chef-sommelier" }], NOVA);
});

test("a v2 bot post named Molly shows the roster label and none of the post's own label text", async () => {
  await check([{ kind: "bot", name: "Molly", label: "Molly, drafted by some-tool" }, { kind: "bot", name: "Molly", label: "<img src=x onerror=alert(1)>" },
    { kind: "bot", name: "Molly", label: TILDA }, { kind: "bot", name: "Molly", label: "" }], MOLLY);
});

test("no match keeps the site's own label: other characters, unknown names, variants, and no label fallback for v2", async () => {
  const others = AI_TEAM.filter(c => !["molly", "tilda", "chef-nova"].includes(c.slug));
  assert.equal(others.length, 19);
  await check([
    ...others.flatMap(c => [{ kind: "bot", name: c.name }, ...c.labels.map(label => ({ label }))]),
    { kind: "bot", name: "Nobody" }, { kind: "bot", name: "molly" }, { kind: "bot", name: "Molly " }, { kind: "bot", name: MOLLY }, { kind: "bot", name: null },
    { label: "molly, AI dispatcher" }, { label: "molly" }, { label: "Molly " }, { label: `${MOLLY} ` }, { label: "Molly, AI Dispatcher" }, { label: "Molly" }, { label: "" }, { label: "Some Tool 1.0" },
    { kind: "bot", name: "Nobody", label: MOLLY }, { kind: "bot", name: "molly", label: MOLLY }, { kind: "bot", name: null, label: TILDA },
  ], DEFAULT);
});

test("a missing v1 label keeps the site's own label", async () => {
  const { env, add } = seed();
  // The column is NOT NULL, so a missing label can only be faked on the row the page reads.
  add("no-label", { label: "" });
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = prepare(sql);
    if (!sql.startsWith("SELECT * FROM bot_posts")) return statement;
    return { bind: (...args) => ({ first: async () => { const row = await statement.bind(...args).first(); delete row.src_author_label; return row; } }) };
  };
  assertByline((await get(env, "/blog/no-label")).t, DEFAULT, "no label");
});

test("an owner post is as before: own label, optional editor line, no AI chip, even when it matches a character", async () => {
  const { env, add } = seed();
  add("owner-molly", { kind: "owner", name: "Molly", label: MOLLY, editor: "Edited by molbot, an AI editor" });
  add("owner-tilda", { kind: "owner", name: "Tilda", label: "Michael Hansen" });
  add("owner-nova", { kind: "owner", name: "Chef Nova", label: "Chef Nova, WineDragons' AI chef-sommelier" });
  for (const [slug, start] of [
    ["owner-molly", `<span class="author-label">${MOLLY}</span><span class="editor-label">Edited by molbot, an AI editor</span><time `],
    ["owner-tilda", '<span class="author-label">Michael Hansen</span><time '],
    ["owner-nova", '<span class="author-label">Chef Nova, WineDragons&#39; AI chef-sommelier</span><time '],
  ]) {
    const { t } = await get(env, `/blog/${slug}`);
    assert.ok(byline(t).startsWith(`<p class="article__meta bb-byline">${start}`), `${slug}: ${byline(t)}`);
    assert.doesNotMatch(t, /ai-label|Written by AI/, slug);
    assertNoTeam(t, slug);
  }
});

test("the motethansen list pages name nobody and /blog/_author stays 404", async () => {
  const { env, add } = seed();
  for (let i = 0; i < 12; i++) add(`post-${i}`, { kind: "bot", name: ["Molly", "Tilda", "Chef Nova"][i % 3] });
  for (const path of ["/blog", "/blog/page/2"]) {
    const { r, t } = await get(env, path);
    assert.equal(r.status, 200, path);
    assert.doesNotMatch(t, /author-label|AI dispatcher|AI scrum master|AI chef/, path);
    assertNoTeam(t, path);
    assert.equal(r.headers.get("content-security-policy"), CSP, path);
  }
  for (const slug of ["molly", "tilda", "chef-nova"]) assert.equal((await get(env, `/blog/_author/${slug}.json`)).r.status, 404, slug);
});

test("vizneo.com still names every character with link and picture", async () => {
  const { env, add } = seed();
  add("juno-post", { site: "vizneo", kind: "bot", name: "Juno" });
  add("molly-post", { site: "vizneo", kind: "bot", name: "Molly" });
  for (const slug of ["juno", "molly"]) {
    const { t } = await get(env, `/blog/${slug}-post`, VIZ);
    assert.ok(byline(t).includes(`<a class="author-link" href="/ai-team/${slug}"><img class="author-avatar"`), slug);
  }
});
