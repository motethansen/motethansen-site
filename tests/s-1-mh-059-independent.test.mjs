// Independent acceptance tests for story S-1 (MH-059):
// Motethansen.com shows the signing AI character on bot blog posts, as plain text only (option a).
// Written strictly from the acceptance criteria and public interfaces.
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { AI_TEAM } from "../workers/articles/src/ai-team.js";
import { runIngest } from "../src/botblog/ingest.js";
import { ENV_NAMES } from "../src/botblog/feed.js";
import { makeEnv } from "./helpers.mjs";

const MOTE = "motethansen.com";
const VIZ = "vizneo.com";
const MOTE_CSP = "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const DEFAULT_AT = 1740787200; // 2025-03-01T00:00:00Z

function seed() {
  const env = makeEnv();
  let n = 0;
  const add = (slug, o = {}) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, site, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label,
      src_disclaimer, src_author_label, src_authorship_kind, src_author_name, src_editor_label, src_word_count, slug, title, summary, excerpt, body_md,
      citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,'h',?,?,1,1)`
  ).run(
    `id${String(++n).padStart(3, "0")}`,
    o.site ?? "motethansen",
    o.v ?? (o.kind !== undefined && o.kind !== null ? 2 : 1),
    slug,
    "src-title",
    "src-summary",
    "src-excerpt",
    "src-body",
    "[]",
    o.aiLabel ?? "Written by AI",
    o.disclaimer ?? "d",
    o.label ?? "molbot, an AI writer",
    o.kind ?? null,
    o.name ?? null,
    o.editor ?? null,
    slug,
    o.title ?? `Post ${slug}`,
    o.summary ?? "Short summary",
    "Short excerpt",
    o.body ?? "Plain post body text.",
    o.cites ?? "[]",
    o.status ?? "published",
    o.at ?? DEFAULT_AT + n,
    1
  );
  return { env, add };
}

async function fetchPage(env, path, host = MOTE) {
  const r = await route(new Request(`https://${host}${path}`), env);
  const raw = await r.text();
  const markup = raw.replace(/<style>[\s\S]*?<\/style>/g, "");
  return { r, raw, markup };
}

function escapeRe(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function assertBotByline(markup, expectedLabelHtml, context) {
  const re = new RegExp(
    `<span class="ai-label">Written by AI</span>\\s*<span class="author-label">${escapeRe(expectedLabelHtml)}</span>[\\s\\S]{0,120}?<time[^>]*>[^<]+</time>`
  );
  assert.match(markup, re, `${context}: expected AI chip -> author-label -> time`);
}

function feedEnv() {
  return Object.fromEntries(ENV_NAMES.map(k => [k, k === "MOLBOT_S3_ENDPOINT" ? "https://s3.test" : `val-${k}`]));
}

function feedFor(posts) {
  return async url => {
    url = String(url);
    if (url.endsWith("/index.json")) {
      return new Response(JSON.stringify({ schema_version: 1, entries: Object.keys(posts).map(s => ({ slug: s, title: `Title ${s}` })) }), { status: 200 });
    }
    const m = /posts\/(.+)\.json$/.exec(url);
    return m && posts[m[1]] ? new Response(JSON.stringify(posts[m[1]]), { status: 200 }) : new Response("", { status: 404 });
  };
}

// ---- AC 1: v2 bot post authored by 'Molly' on motethansen.com ----

test("AC1: motethansen.com post.v2 bot post with authorship.name 'Molly' shows AI chip, Molly label, then date, without 'molbot, an AI writer'", async () => {
  const { env, add } = seed();
  add("molly-v2", { kind: "bot", name: "Molly", label: "Molly, AI dispatcher" });
  const { r, markup } = await fetchPage(env, "/blog/molly-v2", MOTE);
  assert.equal(r.status, 200);
  assertBotByline(markup, "Molly, AI dispatcher", "Molly v2");
  assert.doesNotMatch(markup, /molbot, an AI writer/);
});

test("AC1 (end-to-end ingest): post.v2 JSON with authorship.name 'Molly' renders Molly byline after ingest and publish", async () => {
  const env = { ...makeEnv(), ...feedEnv() };
  const post = {
    schema_version: 2,
    id: "id-molly-e2e",
    slug: "molly-e2e",
    title: "Molly E2E",
    summary: "Summary",
    excerpt: "Excerpt",
    body_markdown: "Hello from Molly.",
    citations: [{ n: 1, url: "https://example.com/a", title: "Source A" }],
    ai_label: "Written by AI",
    disclaimer: "Disclaimer text.",
    author_label: "Molly, AI dispatcher",
    authorship: { kind: "bot", name: "Molly" },
    image: null,
    word_count: 3,
    approved_at: "2025-03-01T00:00:00Z",
  };
  const origLog = console.log, origWarn = console.warn;
  console.log = console.warn = () => {};
  try {
    const res = await runIngest(env, DEFAULT_AT, { fetch: feedFor({ "molly-e2e": post }), site: "motethansen" });
    assert.equal(res.inserted, 1);
  } finally {
    console.log = origLog;
    console.warn = origWarn;
  }
  env.DB.raw.prepare("UPDATE bot_posts SET status = 'published', first_published_at = ? WHERE slug = ?").run(DEFAULT_AT, "molly-e2e");
  const { r, markup } = await fetchPage(env, "/blog/molly-e2e", MOTE);
  assert.equal(r.status, 200);
  assertBotByline(markup, "Molly, AI dispatcher", "Molly v2 e2e");
  assert.doesNotMatch(markup, /molbot, an AI writer/);
});

// ---- AC 2: v2 bot posts authored by 'Tilda' and 'Chef Nova' on motethansen.com ----

test("AC2: motethansen.com post.v2 bot post with 'Tilda' or 'Chef Nova' shows roster label (HTML-escaped), chip then label then date", async () => {
  const { env, add } = seed();
  add("tilda-v2", { kind: "bot", name: "Tilda", label: "Tilda, AI scrum master" });
  add("nova-v2", { kind: "bot", name: "Chef Nova", label: "Chef Nova, WineDragons' AI chef" });

  {
    const { r, markup } = await fetchPage(env, "/blog/tilda-v2", MOTE);
    assert.equal(r.status, 200);
    assertBotByline(markup, "Tilda, AI scrum master", "Tilda v2");
    assert.doesNotMatch(markup, /molbot, an AI writer/);
  }
  {
    const { r, markup } = await fetchPage(env, "/blog/nova-v2", MOTE);
    assert.equal(r.status, 200);
    assertBotByline(markup, "Chef Nova, WineDragons&#39; AI chef", "Chef Nova v2");
    assert.doesNotMatch(markup, /Chef Nova, WineDragons' AI chef/, "apostrophe must be HTML-escaped");
    assert.doesNotMatch(markup, /molbot, an AI writer/);
    assert.doesNotMatch(markup, /sommelier/i);
  }
});

// ---- AC 3: v1 posts matching roster labels for the three characters ----

test("AC3: v1 post with exact roster label of Molly, Tilda, or either Chef Nova label shows roster show label (no-alcohol for Chef Nova)", async () => {
  const { env, add } = seed();
  const cases = [
    ["v1-molly", "Molly, AI dispatcher", "Molly, AI dispatcher"],
    ["v1-tilda", "Tilda, AI scrum master", "Tilda, AI scrum master"],
    ["v1-nova-chef", "Chef Nova, WineDragons' AI chef", "Chef Nova, WineDragons&#39; AI chef"],
    ["v1-nova-somm", "Chef Nova, WineDragons' AI chef-sommelier", "Chef Nova, WineDragons&#39; AI chef"],
  ];
  for (const [slug, label] of cases) add(slug, { v: 1, kind: null, name: null, label });

  for (const [slug, , expected] of cases) {
    const { r, markup } = await fetchPage(env, `/blog/${slug}`, MOTE);
    assert.equal(r.status, 200, slug);
    assertBotByline(markup, expected, slug);
    assert.doesNotMatch(markup, /molbot, an AI writer/, slug);
    assert.doesNotMatch(markup, /sommelier/i, slug);
  }
});

// ---- AC 4: Any other post keeps 'molbot, an AI writer' ----

test("AC4: every other roster character (including Juno) by v2 name or v1 label keeps 'molbot, an AI writer' on motethansen.com", async () => {
  const { env, add } = seed();
  const allowed = new Set(["Molly", "Tilda", "Chef Nova"]);
  const others = AI_TEAM.filter(c => !allowed.has(c.name));
  assert.ok(others.length >= 19, "expected at least 19 other roster characters");
  assert.ok(others.some(c => c.name === "Juno"), "Juno must be among non-allowed characters");

  for (const c of others) {
    add(`v2-${c.slug}`, { kind: "bot", name: c.name, label: c.labels[0] });
    for (let i = 0; i < c.labels.length; i++) {
      add(`v1-${c.slug}-${i}`, { v: 1, kind: null, name: null, label: c.labels[i] });
    }
  }

  for (const c of others) {
    for (const slug of [`v2-${c.slug}`, ...c.labels.map((_, i) => `v1-${c.slug}-${i}`)]) {
      const { r, markup } = await fetchPage(env, `/blog/${slug}`, MOTE);
      assert.equal(r.status, 200, slug);
      assertBotByline(markup, "molbot, an AI writer", slug);
      assert.ok(!markup.includes(`<span class="author-label">${c.show}</span>`), `${slug} must not show ${c.show}`);
    }
  }
});

test("AC4: unknown names, case/whitespace variants, and v2 bot posts with unmatched name + matching label all keep 'molbot, an AI writer'", async () => {
  const { env, add } = seed();
  const cases = [
    // Unknown names & labels
    ["unk-v2-molbot", { kind: "bot", name: "molbot", label: "molbot, an AI writer" }],
    ["unk-v2-nobody", { kind: "bot", name: "Nobody", label: "Nobody, AI helper" }],
    ["unk-v2-empty", { kind: "bot", name: "", label: "molbot, an AI writer" }],
    ["unk-v2-null", { v: 2, kind: "bot", name: null, label: "molbot, an AI writer" }],
    ["unk-v2-proto", { kind: "bot", name: "__proto__", label: "molbot, an AI writer" }],
    ["unk-v2-ctor", { kind: "bot", name: "constructor", label: "molbot, an AI writer" }],
    ["unk-v1-default", { v: 1, kind: null, label: "molbot, an AI writer" }],
    ["unk-v1-bare-name", { v: 1, kind: null, label: "Molly" }],
    ["unk-v1-empty", { v: 1, kind: null, label: "" }],
    // Case variants
    ["case-v2-molly-lo", { kind: "bot", name: "molly" }],
    ["case-v2-molly-up", { kind: "bot", name: "MOLLY" }],
    ["case-v2-tilda", { kind: "bot", name: "tilda" }],
    ["case-v2-nova", { kind: "bot", name: "chef nova" }],
    ["case-v2-nova2", { kind: "bot", name: "Chef nova" }],
    ["case-v1-molly", { v: 1, kind: null, label: "molly, AI dispatcher" }],
    ["case-v1-tilda", { v: 1, kind: null, label: "Tilda, ai scrum master" }],
    ["case-v1-nova", { v: 1, kind: null, label: "chef nova, WineDragons' AI chef" }],
    ["case-v1-nova-somm", { v: 1, kind: null, label: "Chef Nova, WineDragons' AI chef-Sommelier" }],
    // Whitespace variants
    ["ws-v2-molly-lead", { kind: "bot", name: " Molly" }],
    ["ws-v2-molly-trail", { kind: "bot", name: "Molly " }],
    ["ws-v2-tilda-tab", { kind: "bot", name: "Tilda\t" }],
    ["ws-v2-nova-dbl", { kind: "bot", name: "Chef  Nova" }],
    ["ws-v2-nova-trail", { kind: "bot", name: "Chef Nova " }],
    ["ws-v1-molly-lead", { v: 1, kind: null, label: " Molly, AI dispatcher" }],
    ["ws-v1-molly-trail", { v: 1, kind: null, label: "Molly, AI dispatcher " }],
    ["ws-v1-tilda-dbl", { v: 1, kind: null, label: "Tilda,  AI scrum master" }],
    ["ws-v1-nova-trail", { v: 1, kind: null, label: "Chef Nova, WineDragons' AI chef " }],
    // v2 bot with unmatched name whose author_label IS a matching label
    ["v2-mismatch-juno", { kind: "bot", name: "Juno", label: "Molly, AI dispatcher" }],
    ["v2-mismatch-nobody", { kind: "bot", name: "Nobody", label: "Tilda, AI scrum master" }],
    ["v2-mismatch-molbot", { kind: "bot", name: "molbot", label: "Chef Nova, WineDragons' AI chef-sommelier" }],
    ["v2-mismatch-case", { kind: "bot", name: "molly", label: "Molly, AI dispatcher" }],
    ["v2-mismatch-null", { v: 2, kind: "bot", name: null, label: "Molly, AI dispatcher" }],
    ["v2-mismatch-empty", { kind: "bot", name: "", label: "Tilda, AI scrum master" }],
    // Unknown authorship kind
    ["kind-other", { v: 2, kind: "other", name: "Molly", label: "Molly, AI dispatcher" }],
  ];

  for (const [slug, opts] of cases) add(slug, opts);

  for (const [slug] of cases) {
    const { r, markup } = await fetchPage(env, `/blog/${slug}`, MOTE);
    assert.equal(r.status, 200, slug);
    assertBotByline(markup, "molbot, an AI writer", slug);
    assert.doesNotMatch(markup, /Molly, AI dispatcher|Tilda, AI scrum master|Chef Nova, WineDragons/, slug);
  }
});

// ---- AC 5: Shown text comes ONLY from the roster ----

test("AC5: v2 bot post named 'Molly', 'Tilda', or 'Chef Nova' ignores different or HTML-bearing author_label completely", async () => {
  const { env, add } = seed();
  add("molly-custom", { kind: "bot", name: "Molly", label: "Totally Different Author Label" });
  add("molly-html", { kind: "bot", name: "Molly", label: '<script>alert(1)</script><img src=x onerror=alert(2)>POISON_LABEL' });
  add("tilda-html", { kind: "bot", name: "Tilda", label: "<b>Injected Tilda</b>" });
  add("nova-html", { kind: "bot", name: "Chef Nova", label: "Chef Nova, WineDragons' AI chef-sommelier <i>evil</i>" });

  {
    const { raw, markup } = await fetchPage(env, "/blog/molly-custom", MOTE);
    assertBotByline(markup, "Molly, AI dispatcher", "molly-custom");
    assert.doesNotMatch(raw, /Totally Different Author Label/);
  }
  {
    const { raw, markup } = await fetchPage(env, "/blog/molly-html", MOTE);
    assertBotByline(markup, "Molly, AI dispatcher", "molly-html");
    assert.doesNotMatch(raw, /alert\(1\)|onerror|POISON_LABEL|&lt;script&gt;|<script/i);
  }
  {
    const { raw, markup } = await fetchPage(env, "/blog/tilda-html", MOTE);
    assertBotByline(markup, "Tilda, AI scrum master", "tilda-html");
    assert.doesNotMatch(raw, /Injected Tilda/);
  }
  {
    const { raw, markup } = await fetchPage(env, "/blog/nova-html", MOTE);
    assertBotByline(markup, "Chef Nova, WineDragons&#39; AI chef", "nova-html");
    assert.doesNotMatch(raw, /sommelier|evil/i);
  }
});

// ---- AC 6: Owner posts on motethansen.com render as before ----

test("AC6: owner post on motethansen.com renders its own label, optional editor line, and no AI chip even if name/label matches a character", async () => {
  const { env, add } = seed();
  add("owner-molly-ed", {
    kind: "owner",
    name: "Molly",
    label: "Molly, AI dispatcher",
    editor: "Edited by molbot, an AI editor",
    aiLabel: "",
    disclaimer: "Owner custom disclaimer.",
  });
  add("owner-tilda-plain", {
    kind: "owner",
    name: "Tilda",
    label: "Written by Michael Motet Hansen",
    editor: null,
    aiLabel: "",
  });
  add("owner-nova-somm", {
    kind: "owner",
    name: "Chef Nova",
    label: "Chef Nova, WineDragons' AI chef-sommelier",
    editor: null,
    aiLabel: "",
  });
  add("owner-html", {
    kind: "owner",
    name: "Molly",
    label: "<b>Owner Name</b>",
    editor: "<img src=x onerror=1>",
    aiLabel: "",
  });

  {
    const { markup } = await fetchPage(env, "/blog/owner-molly-ed", MOTE);
    assert.match(markup, /<span class="author-label">Molly, AI dispatcher<\/span>/);
    assert.match(markup, /<span class="editor-label">Edited by molbot, an AI editor<\/span>/);
    assert.doesNotMatch(markup, /class="ai-label"|Written by AI|molbot, an AI writer/);
    assert.match(markup, /Owner custom disclaimer\./);
  }
  {
    const { markup } = await fetchPage(env, "/blog/owner-tilda-plain", MOTE);
    assert.match(markup, /<span class="author-label">Written by Michael Motet Hansen<\/span>/);
    assert.doesNotMatch(markup, /Tilda, AI scrum master|class="editor-label"|class="ai-label"|Written by AI/);
  }
  {
    const { markup } = await fetchPage(env, "/blog/owner-nova-somm", MOTE);
    assert.match(markup, /<span class="author-label">Chef Nova, WineDragons&#39; AI chef-sommelier<\/span>/);
    assert.doesNotMatch(markup, /class="ai-label"|Written by AI/);
  }
  {
    const { raw, markup } = await fetchPage(env, "/blog/owner-html", MOTE);
    assert.match(markup, /<span class="author-label">&lt;b&gt;Owner Name&lt;\/b&gt;<\/span>/);
    assert.match(markup, /<span class="editor-label">&lt;img src=x onerror=1&gt;<\/span>/);
    assert.doesNotMatch(raw, /<b>Owner Name<\/b>|<img src=x|Molly, AI dispatcher|class="ai-label"|Written by AI/);
  }
});

// ---- AC 7: No vizneo author UI / CDN and unchanged CSP on motethansen.com matched pages ----

test("AC7: matched motethansen.com pages have no author-link, author-avatar, /ai-team, bb-author, cdn.vizneo.com, and keep img-src 'self' CSP", async () => {
  const { env, add } = seed();
  const slugs = [
    ["m-v2", { kind: "bot", name: "Molly" }],
    ["t-v2", { kind: "bot", name: "Tilda" }],
    ["n-v2", { kind: "bot", name: "Chef Nova" }],
    ["m-v1", { v: 1, kind: null, label: "Molly, AI dispatcher" }],
    ["t-v1", { v: 1, kind: null, label: "Tilda, AI scrum master" }],
    ["n-v1", { v: 1, kind: null, label: "Chef Nova, WineDragons' AI chef-sommelier" }],
  ];
  for (const [slug, opts] of slugs) add(slug, opts);

  for (const [slug] of slugs) {
    const { r, raw } = await fetchPage(env, `/blog/${slug}`, MOTE);
    assert.equal(r.status, 200, slug);
    assert.doesNotMatch(raw, /author-link|author-avatar|\/ai-team|bb-author|cdn\.vizneo\.com/, slug);
    assert.equal(r.headers.get("content-security-policy"), MOTE_CSP, slug);
    assert.doesNotMatch(raw, /<script/i, slug);
  }
});

// ---- AC 8: motethansen.com /blog and /blog/page/<n> unchanged; /blog/_author/<slug>.json is 404 ----

test("AC8: motethansen.com /blog and /blog/page/2 are byte-identical with matched characters vs generic molbot, and /blog/_author/<slug>.json is 404", async () => {
  const matched = seed();
  const baseline = seed();
  const authors = [
    { kind: "bot", name: "Molly", label: "Molly, AI dispatcher" },
    { kind: "bot", name: "Tilda", label: "Tilda, AI scrum master" },
    { kind: "bot", name: "Chef Nova", label: "Chef Nova, WineDragons' AI chef" },
    { v: 1, kind: null, label: "Molly, AI dispatcher" },
    { v: 1, kind: null, label: "Tilda, AI scrum master" },
    { v: 1, kind: null, label: "Chef Nova, WineDragons' AI chef-sommelier" },
  ];
  for (let i = 0; i < 12; i++) {
    const common = { title: `Entry ${i}`, summary: `Summary ${i}`, at: DEFAULT_AT + i * 60 };
    matched.add(`entry-${i}`, { ...common, ...authors[i % authors.length] });
    baseline.add(`entry-${i}`, { ...common, v: 1, kind: null, name: null, label: "molbot, an AI writer" });
  }

  for (const path of ["/blog", "/blog/page/2"]) {
    const m = await fetchPage(matched.env, path, MOTE);
    const b = await fetchPage(baseline.env, path, MOTE);
    assert.equal(m.r.status, 200, path);
    assert.equal(m.raw, b.raw, `${path} output must be unchanged`);
    assert.equal(m.r.headers.get("content-security-policy"), MOTE_CSP, path);
    assert.doesNotMatch(m.raw, /author-label|author-link|author-avatar|bb-author|bb-team|\/ai-team|cdn\.vizneo\.com|Molly, AI dispatcher|Tilda, AI scrum master|Chef Nova/, path);
  }

  for (const slug of ["molly", "tilda", "chef-nova", "juno", "nobody"]) {
    const { r } = await fetchPage(matched.env, `/blog/_author/${slug}.json`, MOTE);
    assert.equal(r.status, 404, `/blog/_author/${slug}.json on motethansen.com`);
  }
});

// ---- AC 9: vizneo.com output unchanged (full roster, links, avatars, author endpoint) ----

test("AC9: vizneo.com still renders all 22 roster characters with profile links, cdn.vizneo.com avatars, team block, and _author JSON", async () => {
  const { env, add } = seed();
  assert.equal(AI_TEAM.length, 22);
  for (const c of AI_TEAM) {
    add(`viz-${c.slug}`, { site: "vizneo", kind: "bot", name: c.name, label: c.labels[0] });
  }
  // Also add a motethansen Molly post to verify site isolation on vizneo _author endpoint
  add("mote-molly", { site: "motethansen", kind: "bot", name: "Molly", label: "Molly, AI dispatcher" });

  for (const c of AI_TEAM) {
    const { r, markup } = await fetchPage(env, `/blog/viz-${c.slug}`, VIZ);
    assert.equal(r.status, 200, c.slug);
    assert.ok(markup.includes(`<a class="author-link" href="/ai-team/${c.slug}">`), `${c.slug} link`);
    assert.ok(markup.includes(`src="https://cdn.vizneo.com/ai-team/${c.slug}/avatar-v1.webp"`), `${c.slug} avatar`);
    const escapedShow = c.show.replace(/'/g, "&#39;");
    assert.ok(markup.includes(`<span class="author-label">${escapedShow}</span>`), `${c.slug} label`);
  }

  const list = await fetchPage(env, "/blog", VIZ);
  assert.equal(list.r.status, 200);
  assert.match(list.markup, /bb-team/);
  assert.match(list.markup, /bb-author/);
  assert.match(list.r.headers.get("content-security-policy"), /img-src 'self' https:\/\/cdn\.vizneo\.com;/);

  for (const slug of ["molly", "tilda", "chef-nova", "juno"]) {
    const { r, raw } = await fetchPage(env, `/blog/_author/${slug}.json`, VIZ);
    assert.equal(r.status, 200, slug);
    const body = JSON.parse(raw);
    assert.deepEqual(body.posts.map(p => p.slug), [`viz-${slug}`], slug);
  }
});
