// S-1 (MH-059): Independent acceptance tests for motethansen.com showing the signing AI character
// on bot blog posts as plain text only (option a). Derived solely from the acceptance criteria
// and public HTTP interfaces. Fake values only.
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { AI_TEAM } from "../workers/articles/src/ai-team.js";
import { makeEnv } from "./helpers.mjs";

const MOTE = "motethansen.com";
const VIZ = "vizneo.com";
const PUB_AT = 1742083200; // 2025-03-16T00:00:00Z (distinct year from current footer copyright)
const MOTE_CSP = "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

function seed() {
  const env = makeEnv();
  let n = 0;
  const add = (slug, o = {}) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, site, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label,
      src_disclaimer, src_author_label, src_authorship_kind, src_author_name, src_editor_label, src_word_count, slug, title, summary, excerpt, body_md,
      citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,?,'h',?,?,1,1)`
  ).run(
    `mh059-${String(++n).padStart(3, "0")}`,
    o.site ?? "motethansen",
    o.v ?? (o.kind !== undefined ? 2 : 1),
    slug,
    "src-t",
    "src-s",
    "src-e",
    "src-b",
    "[]",
    o.aiLabel ?? "Written by AI",
    o.disclaimer ?? "src-d",
    o.label ?? "molbot, an AI writer",
    o.kind ?? null,
    o.name ?? null,
    o.editor ?? null,
    slug,
    o.title ?? `Title ${slug}`,
    o.summary ?? "A short summary",
    o.excerpt ?? "Short excerpt",
    o.body ?? "Body text for testing.",
    o.cites ?? "[]",
    o.status ?? "published",
    o.at ?? (PUB_AT + n * 60),
    1,
  );
  return { env, add };
}

async function getPage(env, path, host = MOTE) {
  const r = await route(new Request(`https://${host}${path}`), env);
  const raw = await r.text();
  const markup = raw.replace(/<style>[\s\S]*?<\/style>/g, "");
  return { r, raw, markup };
}

function assertBylineOrder(markup, expectedAuthorHtml, context) {
  const chip = '<span class="ai-label">Written by AI</span>';
  const author = `<span class="author-label">${expectedAuthorHtml}</span>`;
  const chipIdx = markup.indexOf(chip);
  const authorIdx = markup.indexOf(author);
  assert.ok(chipIdx >= 0, `${context}: missing unchanged 'Written by AI' chip`);
  assert.ok(authorIdx >= 0, `${context}: missing ${author}`);
  assert.ok(chipIdx < authorIdx, `${context}: AI chip must come before author-label`);

  // Nothing unexpected between chip and author-label (no link or avatar wrapper)
  const between = markup.slice(chipIdx + chip.length, authorIdx);
  assert.equal(between.trim(), "", `${context}: unexpected markup between AI chip and author-label: ${between}`);

  // Date must appear after author-label (year 2025 from PUB_AT)
  const afterAuthor = markup.slice(authorIdx + author.length);
  const dateIdx = afterAuthor.search(/<time\b[^>]*>[^<]*2025|<span[^>]*>[^<]*2025|2025/);
  assert.ok(dateIdx >= 0, `${context}: publication date (2025) must appear after author-label`);
  // Ensure the date is close to the byline (before the article body)
  const bodyIdx = afterAuthor.indexOf("Body text for testing.");
  assert.ok(bodyIdx === -1 || dateIdx < bodyIdx, `${context}: date must appear in byline before body`);
}

// ---- AC-1 ----
test("AC-1: motethansen.com post.v2 bot post named 'Molly' shows AI chip, Molly plain-text label, then date, without 'molbot, an AI writer'", async () => {
  const { env, add } = seed();
  add("molly-v2", { v: 2, kind: "bot", name: "Molly", label: "Molly, AI dispatcher", at: PUB_AT });

  const { r, markup } = await getPage(env, "/blog/molly-v2", MOTE);
  assert.equal(r.status, 200);
  assertBylineOrder(markup, "Molly, AI dispatcher", "Molly v2");
  assert.ok(!markup.includes("molbot, an AI writer"), "Molly v2 must not show 'molbot, an AI writer'");
});

// ---- AC-2 ----
test("AC-2: motethansen.com post.v2 bot posts named 'Tilda' and 'Chef Nova' show roster plain-text labels (HTML-escaped) in order", async () => {
  const { env, add } = seed();
  add("tilda-v2", { v: 2, kind: "bot", name: "Tilda", label: "Tilda, AI scrum master", at: PUB_AT });
  add("nova-v2", { v: 2, kind: "bot", name: "Chef Nova", label: "Chef Nova, WineDragons' AI chef-sommelier", at: PUB_AT });

  const tilda = await getPage(env, "/blog/tilda-v2", MOTE);
  assert.equal(tilda.r.status, 200);
  assertBylineOrder(tilda.markup, "Tilda, AI scrum master", "Tilda v2");
  assert.ok(!tilda.markup.includes("molbot, an AI writer"), "Tilda v2 must not show 'molbot, an AI writer'");

  const nova = await getPage(env, "/blog/nova-v2", MOTE);
  assert.equal(nova.r.status, 200);
  assert.doesNotMatch(nova.markup, /Chef Nova, WineDragons' AI chef/, "apostrophe must be HTML-escaped");
  assert.doesNotMatch(nova.markup, /sommelier/i, "Chef Nova must use no-alcohol label");
  assert.ok(!nova.markup.includes("molbot, an AI writer"), "Chef Nova v2 must not show 'molbot, an AI writer'");

  const escapedMatch = nova.markup.match(/<span class="author-label">(Chef Nova, WineDragons(?:&#39;|&#x27;|&apos;) AI chef)<\/span>/);
  assert.ok(escapedMatch, "Chef Nova v2 must show HTML-escaped \"Chef Nova, WineDragons' AI chef\"");
  assertBylineOrder(nova.markup, escapedMatch[1], "Chef Nova v2");
});

// ---- AC-3 ----
test("AC-3: v1 posts matching roster labels for Molly, Tilda, and both Chef Nova labels show the roster's 'show' label", async () => {
  const { env, add } = seed();
  add("molly-v1", { v: 1, label: "Molly, AI dispatcher", at: PUB_AT });
  add("tilda-v1", { v: 1, label: "Tilda, AI scrum master", at: PUB_AT });
  add("nova-v1-clean", { v: 1, label: "Chef Nova, WineDragons' AI chef", at: PUB_AT });
  add("nova-v1-alt", { v: 1, label: "Chef Nova, WineDragons' AI chef-sommelier", at: PUB_AT });

  const m = await getPage(env, "/blog/molly-v1", MOTE);
  assert.equal(m.r.status, 200);
  assertBylineOrder(m.markup, "Molly, AI dispatcher", "Molly v1");
  assert.ok(!m.markup.includes("molbot, an AI writer"));

  const ti = await getPage(env, "/blog/tilda-v1", MOTE);
  assert.equal(ti.r.status, 200);
  assertBylineOrder(ti.markup, "Tilda, AI scrum master", "Tilda v1");
  assert.ok(!ti.markup.includes("molbot, an AI writer"));

  for (const slug of ["nova-v1-clean", "nova-v1-alt"]) {
    const nv = await getPage(env, `/blog/${slug}`, MOTE);
    assert.equal(nv.r.status, 200, slug);
    const match = nv.markup.match(/<span class="author-label">(Chef Nova, WineDragons(?:&#39;|&#x27;|&apos;) AI chef)<\/span>/);
    assert.ok(match, `${slug}: expected HTML-escaped Chef Nova no-alcohol label`);
    assertBylineOrder(nv.markup, match[1], slug);
    assert.doesNotMatch(nv.markup, /sommelier/i, `${slug}: must not contain sommelier`);
    assert.ok(!nv.markup.includes("molbot, an AI writer"), `${slug}: must not show default fallback`);
  }
});

// ---- AC-4 ----
test("AC-4: all non-matching posts keep 'molbot, an AI writer' (other roster chars, unknown, case/whitespace variants, v2 mismatched name with matching label)", async () => {
  const { env, add } = seed();
  const cases = [
    ["juno-v2", { v: 2, kind: "bot", name: "Juno", label: "Juno, AI orchestrator" }],
    ["juno-v1", { v: 1, label: "Juno, AI orchestrator" }],
    ["quill-v2", { v: 2, kind: "bot", name: "Quill", label: "Quill, AI writer" }],
    ["pip-v1", { v: 1, label: "Pip, AI personal assistant" }],
    ["unknown-v2", { v: 2, kind: "bot", name: "Mystery Bot", label: "Mystery Bot, AI" }],
    ["unknown-v1", { v: 1, label: "Someone Else, AI" }],
    ["bare-molly-v1", { v: 1, label: "Molly" }],
    ["bare-tilda-v1", { v: 1, label: "Tilda" }],
    ["bare-nova-v1", { v: 1, label: "Chef Nova" }],
    ["other-kind-molly", { v: 2, kind: "other", name: "Molly", label: "Molly, AI dispatcher" }],
    ["case-molly-v2", { v: 2, kind: "bot", name: "molly", label: "Molly, AI dispatcher" }],
    ["case-molly-upper-v2", { v: 2, kind: "bot", name: "MOLLY", label: "Molly, AI dispatcher" }],
    ["case-tilda-v2", { v: 2, kind: "bot", name: "tilda", label: "Tilda, AI scrum master" }],
    ["case-nova-v2", { v: 2, kind: "bot", name: "chef nova", label: "Chef Nova, WineDragons' AI chef" }],
    ["case-molly-v1", { v: 1, label: "molly, AI dispatcher" }],
    ["case-tilda-v1", { v: 1, label: "Tilda, AI Scrum Master" }],
    ["ws-molly-trail-v2", { v: 2, kind: "bot", name: "Molly ", label: "Molly, AI dispatcher" }],
    ["ws-molly-lead-v2", { v: 2, kind: "bot", name: " Molly", label: "Molly, AI dispatcher" }],
    ["ws-nova-double-v2", { v: 2, kind: "bot", name: "Chef  Nova", label: "Chef Nova, WineDragons' AI chef" }],
    ["ws-molly-trail-v1", { v: 1, label: "Molly, AI dispatcher " }],
    ["ws-tilda-lead-v1", { v: 1, label: " Tilda, AI scrum master" }],
    ["v2-unmatched-name-matching-label-molly", { v: 2, kind: "bot", name: "Juno", label: "Molly, AI dispatcher" }],
    ["v2-unmatched-name-matching-label-tilda", { v: 2, kind: "bot", name: "Nobody", label: "Tilda, AI scrum master" }],
    ["v2-null-name-matching-label-nova", { v: 2, kind: "bot", name: null, label: "Chef Nova, WineDragons' AI chef" }],
    ["v2-empty-name-matching-label", { v: 2, kind: "bot", name: "", label: "Molly, AI dispatcher" }],
    ["proto-constructor", { v: 2, kind: "bot", name: "constructor", label: "Molly, AI dispatcher" }],
    ["proto-dunder", { v: 2, kind: "bot", name: "__proto__", label: "Tilda, AI scrum master" }],
  ];

  for (const [slug, opts] of cases) {
    add(slug, { ...opts, at: PUB_AT });
    const { r, markup } = await getPage(env, `/blog/${slug}`, MOTE);
    assert.equal(r.status, 200, slug);
    assertBylineOrder(markup, "molbot, an AI writer", slug);
    assert.doesNotMatch(
      markup,
      /Molly, AI dispatcher|Tilda, AI scrum master|Chef Nova, WineDragons|Juno, AI orchestrator|Quill, AI writer|Pip, AI personal assistant/,
      `${slug}: must not display any character label in byline`,
    );
  }

  // Every other roster character beyond Molly, Tilda, and Chef Nova must also fall back (both v2 name and v1 label).
  const allowed = new Set(["Molly", "Tilda", "Chef Nova"]);
  const others = AI_TEAM.filter(c => !allowed.has(c.name));
  assert.equal(others.length, 19, "roster should have 19 non-allowed characters besides Molly, Tilda, Chef Nova");
  for (const c of others) {
    const slugV2 = `other-v2-${c.slug}`;
    add(slugV2, { v: 2, kind: "bot", name: c.name, label: c.labels[0], at: PUB_AT });
    const r2 = await getPage(env, `/blog/${slugV2}`, MOTE);
    assertBylineOrder(r2.markup, "molbot, an AI writer", slugV2);

    for (let i = 0; i < c.labels.length; i++) {
      const slugV1 = `other-v1-${c.slug}-${i}`;
      add(slugV1, { v: 1, label: c.labels[i], at: PUB_AT });
      const r1 = await getPage(env, `/blog/${slugV1}`, MOTE);
      assertBylineOrder(r1.markup, "molbot, an AI writer", slugV1);
    }
  }
});

// ---- AC-5 ----
test("AC-5: displayed text comes strictly from the roster, ignoring different or HTML-bearing author_label on matched v2 bot posts", async () => {
  const { env, add } = seed();
  add("molly-custom-label", {
    v: 2, kind: "bot", name: "Molly",
    label: "Arbitrary Feed Label That Must Never Appear",
    at: PUB_AT,
  });
  add("molly-html-label", {
    v: 2, kind: "bot", name: "Molly",
    label: '<script>alert("xss")</script><img src=x onerror=1> Fake Molly',
    at: PUB_AT,
  });
  add("tilda-html-label", {
    v: 2, kind: "bot", name: "Tilda",
    label: "<b>Injected Tilda Label</b>",
    at: PUB_AT,
  });
  add("nova-html-label", {
    v: 2, kind: "bot", name: "Chef Nova",
    label: '<a href="https://evil.example">Injected sommelier</a>',
    at: PUB_AT,
  });

  for (const [slug, expected, forbidden] of [
    ["molly-custom-label", "Molly, AI dispatcher", ["Arbitrary Feed Label"]],
    ["molly-html-label", "Molly, AI dispatcher", ["alert(", "Fake Molly", "&lt;script&gt;", "<script", "onerror="]],
    ["tilda-html-label", "Tilda, AI scrum master", ["Injected Tilda", "&lt;b&gt;", "<b>"]],
    ["nova-html-label", "Chef Nova, WineDragons&#39; AI chef", ["Injected sommelier", "evil.example", "sommelier", "&lt;a "]],
  ]) {
    const { r, markup } = await getPage(env, `/blog/${slug}`, MOTE);
    assert.equal(r.status, 200, slug);
    assertBylineOrder(markup, expected, slug);
    for (const bad of forbidden) {
      assert.ok(!markup.includes(bad), `${slug}: post author_label content '${bad}' leaked into page`);
    }
  }
});

// ---- AC-6 ----
test("AC-6: owner posts on motethansen.com render as before (own label, optional editor line, no AI chip), even when name/label matches a character", async () => {
  const { env, add } = seed();
  add("owner-molly-with-editor", {
    v: 2, kind: "owner", name: "Molly",
    label: "Written by Molly Owner",
    editor: "Edited by molbot, an AI editor",
    aiLabel: "",
    at: PUB_AT,
  });
  add("owner-tilda-no-editor", {
    v: 2, kind: "owner", name: "Tilda",
    label: "Tilda, AI scrum master",
    editor: null,
    aiLabel: "",
    at: PUB_AT,
  });
  add("owner-nova-keeps-own-label", {
    v: 2, kind: "owner", name: "Chef Nova",
    label: "Chef Nova, WineDragons' AI chef-sommelier",
    editor: null,
    aiLabel: "",
    at: PUB_AT,
  });

  const m = await getPage(env, "/blog/owner-molly-with-editor", MOTE);
  assert.equal(m.r.status, 200);
  assert.ok(m.markup.includes('<span class="author-label">Written by Molly Owner</span>'));
  assert.ok(m.markup.includes('<span class="editor-label">Edited by molbot, an AI editor</span>'));
  assert.doesNotMatch(m.markup, /class="ai-label"|Written by AI|Molly, AI dispatcher|molbot, an AI writer/);

  const ti = await getPage(env, "/blog/owner-tilda-no-editor", MOTE);
  assert.equal(ti.r.status, 200);
  assert.ok(ti.markup.includes('<span class="author-label">Tilda, AI scrum master</span>'));
  assert.doesNotMatch(ti.markup, /class="editor-label"|class="ai-label"|Written by AI|molbot, an AI writer/);

  const nv = await getPage(env, "/blog/owner-nova-keeps-own-label", MOTE);
  assert.equal(nv.r.status, 200);
  assert.match(nv.markup, /<span class="author-label">Chef Nova, WineDragons(?:&#39;|&#x27;|&apos;) AI chef-sommelier<\/span>/);
  assert.doesNotMatch(nv.markup, /class="ai-label"|Written by AI|molbot, an AI writer/);
});

// ---- AC-7 ----
test("AC-7: matched motethansen.com pages have no author-link, author-avatar, /ai-team, bb-author or cdn.vizneo.com, and keep img-src 'self' CSP", async () => {
  const { env, add } = seed();
  add("molly-v2", { v: 2, kind: "bot", name: "Molly", at: PUB_AT });
  add("tilda-v2", { v: 2, kind: "bot", name: "Tilda", at: PUB_AT });
  add("nova-v2", { v: 2, kind: "bot", name: "Chef Nova", at: PUB_AT });
  add("molly-v1", { v: 1, label: "Molly, AI dispatcher", at: PUB_AT });
  add("nova-v1", { v: 1, label: "Chef Nova, WineDragons' AI chef-sommelier", at: PUB_AT });

  for (const slug of ["molly-v2", "tilda-v2", "nova-v2", "molly-v1", "nova-v1"]) {
    const { r, raw, markup } = await getPage(env, `/blog/${slug}`, MOTE);
    assert.equal(r.status, 200, slug);
    assert.doesNotMatch(markup, /author-link|author-avatar|\/ai-team|bb-author|cdn\.vizneo\.com/, `${slug}: forbidden vizneo author markup present`);
    assert.doesNotMatch(raw, /\/ai-team|cdn\.vizneo\.com/, `${slug}: forbidden URL present in raw response`);
    assert.equal(r.headers.get("content-security-policy"), MOTE_CSP, `${slug}: CSP must be unchanged on motethansen.com`);
  }
});

// ---- AC-8 ----
test("AC-8: motethansen.com /blog and /blog/page/<n> are unchanged by matched characters, and /blog/_author/<slug>.json is 404", async () => {
  // Build two identical 12-post sites: one with matched characters, one with plain default posts.
  const matched = seed();
  const baseline = seed();
  const charMeta = [
    { v: 2, kind: "bot", name: "Molly", label: "Molly, AI dispatcher" },
    { v: 2, kind: "bot", name: "Tilda", label: "Tilda, AI scrum master" },
    { v: 2, kind: "bot", name: "Chef Nova", label: "Chef Nova, WineDragons' AI chef-sommelier" },
    { v: 1, label: "Molly, AI dispatcher" },
    { v: 1, label: "Tilda, AI scrum master" },
    { v: 1, label: "Chef Nova, WineDragons' AI chef" },
  ];
  for (let i = 0; i < 12; i++) {
    const slug = `post-${String(i).padStart(2, "0")}`;
    const common = { title: `Post ${i}`, summary: `Summary ${i}`, excerpt: `Excerpt ${i}`, at: PUB_AT + i * 3600 };
    matched.add(slug, { ...common, ...(charMeta[i % charMeta.length]) });
    baseline.add(slug, { ...common, v: 1, label: "molbot, an AI writer" });
  }

  for (const path of ["/blog", "/blog/page/2"]) {
    const m = await getPage(matched.env, path, MOTE);
    const b = await getPage(baseline.env, path, MOTE);
    assert.equal(m.r.status, 200, path);
    assert.equal(m.r.headers.get("content-security-policy"), MOTE_CSP, `${path}: CSP unchanged`);
    assert.equal(m.raw, b.raw, `${path}: motethansen.com list HTML must be byte-for-byte unchanged`);
    assert.doesNotMatch(m.markup, /author-link|author-avatar|\/ai-team|bb-team|bb-author|cdn\.vizneo\.com|Molly, AI dispatcher|Tilda, AI scrum master|Chef Nova/, path);
  }

  for (const slug of ["molly", "tilda", "chef-nova", "juno", "nobody"]) {
    const { r } = await getPage(matched.env, `/blog/_author/${slug}.json`, MOTE);
    assert.equal(r.status, 404, `motethansen.com /blog/_author/${slug}.json must be 404`);
  }
});

// ---- AC-9 ----
test("AC-9: vizneo.com keeps full roster, author links, avatars, team block, CSP, and /blog/_author/<slug>.json", async () => {
  const { env, add } = seed();
  add("vz-molly", { site: "vizneo", v: 2, kind: "bot", name: "Molly", at: PUB_AT + 100 });
  add("vz-tilda", { site: "vizneo", v: 2, kind: "bot", name: "Tilda", at: PUB_AT + 200 });
  add("vz-nova", { site: "vizneo", v: 1, label: "Chef Nova, WineDragons' AI chef-sommelier", at: PUB_AT + 300 });
  add("vz-juno", { site: "vizneo", v: 2, kind: "bot", name: "Juno", at: PUB_AT + 400 });

  for (const [slug, charSlug, expectedLabel] of [
    ["vz-molly", "molly", "Molly, AI dispatcher"],
    ["vz-tilda", "tilda", "Tilda, AI scrum master"],
    ["vz-nova", "chef-nova", "Chef Nova, WineDragons&#39; AI chef"],
    ["vz-juno", "juno", "Juno, AI orchestrator"],
  ]) {
    const { r, markup } = await getPage(env, `/blog/${slug}`, VIZ);
    assert.equal(r.status, 200, slug);
    assert.ok(markup.includes(`<a class="author-link" href="/ai-team/${charSlug}">`), `${slug}: missing author-link`);
    assert.ok(markup.includes(`src="https://cdn.vizneo.com/ai-team/${charSlug}/avatar-v1.webp"`), `${slug}: missing avatar`);
    assert.ok(markup.includes(`<span class="author-label">${expectedLabel}</span></a>`), `${slug}: missing label in link`);
    assert.match(r.headers.get("content-security-policy"), /img-src 'self' https:\/\/cdn\.vizneo\.com;/, `${slug}: vizneo CSP`);

    const api = await getPage(env, `/blog/_author/${charSlug}.json`, VIZ);
    assert.equal(api.r.status, 200, `vizneo /blog/_author/${charSlug}.json`);
    const data = JSON.parse(api.raw);
    assert.deepEqual(data.posts.map(p => p.slug), [slug]);
  }

  const list = await getPage(env, "/blog", VIZ);
  assert.equal(list.r.status, 200);
  assert.match(list.markup, /bb-team/);
  assert.match(list.markup, /See all 22 characters/);
  assert.match(list.markup, /author-link/);
  assert.match(list.markup, /author-avatar/);

  // Every one of the 22 roster characters still renders with link and avatar on vizneo.com.
  assert.equal(AI_TEAM.length, 22);
  for (const c of AI_TEAM) {
    const slug = `vz-all-${c.slug}`;
    add(slug, { site: "vizneo", v: 2, kind: "bot", name: c.name, at: PUB_AT + 500 });
    const { r, markup } = await getPage(env, `/blog/${slug}`, VIZ);
    assert.equal(r.status, 200, slug);
    assert.ok(markup.includes(`<a class="author-link" href="/ai-team/${c.slug}">`), `${slug}: missing author-link on vizneo`);
    assert.ok(markup.includes(`src="https://cdn.vizneo.com/ai-team/${c.slug}/avatar-v1.webp"`), `${slug}: missing avatar on vizneo`);
  }
});
