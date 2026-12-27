// MH-059, independent verification of the byline rule through the articles Worker's blog routes. Fake values only.
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { makeEnv } from "./helpers.mjs";

const MOTE_HOSTS = ["motethansen.com", "www.motethansen.com"];
const DEFAULT = "molbot, an AI writer";
const MOLLY = "Molly, AI dispatcher", TILDA = "Tilda, AI scrum master", NOVA = "Chef Nova, WineDragons' AI chef";
const SOMMELIER = `${NOVA}-sommelier`;
const escaped = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

function seed(rows) {
  const env = makeEnv();
  rows.forEach((o, i) => env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, site, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label,
      src_disclaimer, src_author_label, src_authorship_kind, src_author_name, src_editor_label, src_word_count, slug, title, summary, excerpt, body_md,
      citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,?,?,?,'t','s','e','b','[]','Written by AI','d',?,?,?,?,1,?,'A title','A summary','ex','Body text','[]','published','h',?,1,1,1)`).run(
    `id${String(i).padStart(3, "0")}`, o.site || "motethansen", o.kind ? 2 : 1, `p-${i}`, o.label ?? DEFAULT, o.kind ?? null, o.name ?? null,
    o.editor ?? null, `p-${i}`, Date.UTC(2026, 0, 1 + i) / 1000));
  return env;
}
async function page(env, host, path) {
  const r = await route(new Request(`https://${host}${path}`), env);
  const t = (await r.text()).replace(/<style>[\s\S]*?<\/style>/g, "");
  return { r, t, byline: t.match(/<p class="article__meta bb-byline">.*?<\/p>/s)?.[0] };
}
// The byline without its date, which must be the last thing in it.
function beforeDate(byline) {
  const m = byline.match(/^<p class="article__meta bb-byline">(.*)<time datetime="[^"]+">[^<]+<\/time><\/p>$/s);
  assert.ok(m, byline);
  return m[1];
}
const aiByline = label => `<span class="ai-label">Written by AI</span><span class="author-label">${escaped(label)}</span>`;

async function assertAiBylines(cases) {
  const env = seed(cases.map(([row]) => row));
  for (const host of MOTE_HOSTS) {
    for (const [i, [row, label]] of cases.entries()) {
      const message = `${host} ${JSON.stringify(row)}`;
      const { r, t, byline } = await page(env, host, `/blog/p-${i}`);
      assert.equal(r.status, 200, message);
      assert.equal(beforeDate(byline), aiByline(label), message);
      assert.doesNotMatch(t, /author-link|author-avatar|\/ai-team|bb-author|cdn\.vizneo\.com/, message);
      assert.equal(r.headers.get("content-security-policy"),
        "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'", message);
    }
  }
}

test("motethansen: the three characters by v2 name and by v1 label, both Chef Nova labels, never 'sommelier'", async () => {
  await assertAiBylines([
    [{ kind: "bot", name: "Molly" }, MOLLY], [{ label: MOLLY }, MOLLY],
    [{ kind: "bot", name: "Tilda" }, TILDA], [{ label: TILDA }, TILDA],
    [{ kind: "bot", name: "Chef Nova" }, NOVA], [{ kind: "bot", name: "Chef Nova", label: SOMMELIER }, NOVA],
    [{ label: NOVA }, NOVA], [{ label: SOMMELIER }, NOVA],
  ]);
});

test("motethansen: everyone else keeps 'molbot, an AI writer'", async () => {
  await assertAiBylines([
    { kind: "bot", name: "Juno" }, { label: "Juno, AI orchestrator" }, { kind: "bot", name: "Somebody" }, { label: "Somebody, AI writer" },
    { kind: "bot", name: "molly" }, { kind: "bot", name: "Molly " }, { kind: "bot", name: "Molly, AI Dispatcher" },
    { label: "molly" }, { label: "Molly " }, { label: "Molly, AI Dispatcher" }, { label: "Molly" }, { label: "" },
    { kind: "bot", name: "Somebody", label: MOLLY }, { kind: "bot", name: "Somebody", label: SOMMELIER },
  ].map(row => [row, DEFAULT]));
});

test("motethansen: a v1 row with no label at all keeps the site's own label", async () => {
  const env = seed([{}]);
  const prepare = env.DB.prepare.bind(env.DB);
  env.DB.prepare = sql => {
    const statement = prepare(sql);
    if (!sql.startsWith("SELECT * FROM bot_posts")) return statement;
    return { bind: (...args) => ({ first: async () => {
      const { src_author_label, ...row } = await statement.bind(...args).first();
      return row;
    } }) };
  };
  assert.equal(beforeDate((await page(env, "motethansen.com", "/blog/p-0")).byline), aiByline(DEFAULT));
});

test("motethansen: a bot byline never carries text from the post", async () => {
  await assertAiBylines([
    [{ kind: "bot", name: "Molly", label: "Zzz other label", editor: "Zzz editor" }, MOLLY],
    [{ kind: "bot", name: "Molly", label: '"><script>zzz()</script>', editor: "<b>zzz</b>" }, MOLLY],
    [{ kind: "bot", name: "<b>zzz</b>", label: "<script>zzz()</script>", editor: "Zzz editor" }, DEFAULT],
    [{ label: `${MOLLY}<script>zzz()</script>`, editor: "Zzz editor" }, DEFAULT],
  ]);
});

test("motethansen: owner posts keep their own label and optional editor line, with no AI chip", async () => {
  const rows = [
    { kind: "owner", name: "Molly", label: "An Owner" }, { kind: "owner", name: "An Owner", label: MOLLY, editor: "Zzz editor" },
    { kind: "owner", name: "Tilda", label: TILDA }, { kind: "owner", name: "Chef Nova", label: SOMMELIER, editor: "Zzz editor" },
  ];
  const env = seed(rows);
  for (const [i, row] of rows.entries()) {
    const { t, byline } = await page(env, "motethansen.com", `/blog/p-${i}`);
    const editor = row.editor ? `<span class="editor-label">${row.editor}</span>` : "";
    assert.equal(beforeDate(byline), `<span class="author-label">${escaped(row.label)}</span>${editor}`, JSON.stringify(row));
    assert.doesNotMatch(t, /ai-label|Written by AI|author-link|author-avatar|\/ai-team/, JSON.stringify(row));
  }
});

test("motethansen: /blog/_author/<slug>.json is 404 and vizneo keeps it", async () => {
  const env = seed([{ kind: "bot", name: "Molly" }, { site: "vizneo", kind: "bot", name: "Molly" }]);
  for (const slug of ["molly", "tilda", "chef-nova", "juno"]) {
    for (const host of MOTE_HOSTS) assert.equal((await page(env, host, `/blog/_author/${slug}.json`)).r.status, 404, `${host} ${slug}`);
    assert.equal((await page(env, "vizneo.com", `/blog/_author/${slug}.json`)).r.status, 200, slug);
  }
});
