// Independent acceptance tests for story S-4 (MH-040a):
// Public article lists show every article past 500, on both sites.
// Written strictly from the acceptance criteria and public interfaces.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

import { route } from "../workers/articles/src/index.js";
import { onRequestGet as apiWritingGet } from "../functions/api/writing.js";
import { makeEnv } from "./helpers.mjs";

const MOTE_ORIGIN = "https://motethansen.com";
const VIZ_ORIGIN = "https://vizneo.com";
const BASE_TS = 1700000000;

const EXPECTED_ARTICLE_KEYS = [
  "date",
  "description",
  "image",
  "platform",
  "slug",
  "source",
  "sourceId",
  "sourceLink",
  "tags",
  "title",
  "url",
];

function uuidFor(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

function seedArticles(env, count, {
  sites = ["motethansen"],
  slugPrefix = "art",
  titlePrefix = "Article",
  idOffset = 0,
  startTs = BASE_TS,
  stepSec = 60,
  status = "published",
  withDescription = true,
  withCover = false,
  withInlineImage = false,
  externalEvery = 0,
  externalSource = "Vizneo Academy",
  externalHost = "vizneoacademy.substack.com",
  externalPlatform = "Substack",
} = {}) {
  const sitesJson = JSON.stringify(sites);
  const stmt = env.DB.raw.prepare(
    `INSERT INTO articles (
      id, slug, title, description, body_md, cover, tags, sites, status,
      published_at, created_at, updated_at, origin_url, external_url, source, platform, provisional
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  );
  env.DB.raw.exec("BEGIN");
  try {
    for (let i = 1; i <= count; i++) {
      const idx = idOffset + i;
      const num = String(i).padStart(4, "0");
      const slug = `${slugPrefix}-${num}`;
      const title = `${titlePrefix} ${num}`;
      const ts = startTs + i * stepSec;
      const isExternal = externalEvery > 0 && i % externalEvery === 0;
      const externalUrl = isExternal ? `https://${externalHost}/p/${slug}` : null;
      const desc = withDescription ? `Summary for ${title}.` : "";
      const bodyMd = isExternal
        ? ""
        : (withInlineImage
            ? `Opening paragraph for ${title} with unique marker${num}.\n\n![img](/media/2026/11/${uuidFor(idx)}.png)\n\nMore text.`
            : `Opening paragraph for ${title} with unique marker${num}.`);
      const cover = withCover
        ? (isExternal ? `https://substackcdn.com/image/fetch/${slug}.png` : `/media/2026/11/${uuidFor(idx)}.png`)
        : null;
      stmt.run(
        uuidFor(idx),
        slug,
        title,
        desc,
        bodyMd,
        cover,
        JSON.stringify(["ai", "writing"]),
        sitesJson,
        status,
        status === "published" ? ts : null,
        ts,
        ts,
        null,
        externalUrl,
        isExternal ? externalSource : null,
        isExternal ? externalPlatform : null,
      );
    }
    env.DB.raw.exec("COMMIT");
  } catch (e) {
    env.DB.raw.exec("ROLLBACK");
    throw e;
  }
}

function insertSingleArticle(env, fields) {
  const ts = fields.published_at ?? BASE_TS + 999999;
  env.DB.raw.prepare(
    `INSERT INTO articles (
      id, slug, title, description, body_md, cover, tags, sites, status,
      published_at, created_at, updated_at, origin_url, external_url, source, platform, provisional
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
  ).run(
    fields.id,
    fields.slug,
    fields.title,
    fields.description ?? "",
    fields.body_md ?? "",
    fields.cover ?? null,
    JSON.stringify(fields.tags ?? []),
    JSON.stringify(fields.sites ?? ["motethansen"]),
    fields.status ?? "published",
    fields.status === "draft" ? null : ts,
    fields.created_at ?? ts,
    fields.updated_at ?? ts,
    fields.origin_url ?? null,
    fields.external_url ?? null,
    fields.source ?? null,
    fields.platform ?? null,
  );
}

function makePagesEnv(workerEnv) {
  return {
    ARTICLES: {
      fetch: (input, init) => {
        const req = input instanceof Request ? input : new Request(input, init);
        return route(req, workerEnv);
      },
    },
  };
}

function instrumentD1(db) {
  const queries = [];
  return {
    queries,
    raw: db.raw,
    prepare(sql) {
      const inner = db.prepare(sql);
      const stmt = {
        bind(...args) { inner.bind(...args); return stmt; },
        first: async () => { queries.push({ op: "first", sql }); return inner.first(); },
        all: async () => { queries.push({ op: "all", sql }); return inner.all(); },
        run: async () => { queries.push({ op: "run", sql }); return inner.run(); },
      };
      return stmt;
    },
    batch(stmts) {
      return db.batch(stmts);
    },
  };
}

function assertNewestFirstNoDuplicates(items, expectedCount, { label, expectedNewestTitle, expectedOldestTitle }) {
  assert.equal(items.length, expectedCount, `${label}: expected ${expectedCount} items, got ${items.length}`);
  const urls = new Set();
  const slugs = new Set();
  let prevTime = Infinity;
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const t = Date.parse(item.date);
    assert.ok(Number.isFinite(t), `${label}[${i}]: invalid date ${item.date}`);
    assert.ok(t <= prevTime, `${label}[${i}]: not newest-first (${item.date} > previous)`);
    prevTime = t;
    assert.ok(!urls.has(item.url), `${label}[${i}]: duplicate url ${item.url}`);
    urls.add(item.url);
    assert.ok(!slugs.has(item.slug), `${label}[${i}]: duplicate slug ${item.slug}`);
    slugs.add(item.slug);
  }
  if (expectedNewestTitle) assert.equal(items[0].title, expectedNewestTitle, `${label}: newest title`);
  if (expectedOldestTitle) assert.equal(items[items.length - 1].title, expectedOldestTitle, `${label}: oldest title`);
}

// ---------- minimal DOM sandbox for public static pages ----------

function escHtml(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function serializeNode(node) {
  if (node == null) return "";
  if (typeof node === "string") return escHtml(node);
  if (node._text !== undefined) return escHtml(node._text);
  const tag = node.tagName.toLowerCase();
  const attrs = [...node.attrs.entries()].map(([k, v]) => ` ${k}="${escHtml(v)}"`).join("");
  const inner = node.children.length ? node.children.map(serializeNode).join("") : node._innerHTML;
  return `<${tag}${attrs}>${inner}</${tag}>`;
}

function textOfNode(node) {
  if (node == null) return "";
  if (typeof node === "string") return node;
  if (node._text !== undefined) return node._text;
  if (node.children.length) return node.children.map(textOfNode).join("");
  return node._textContent;
}

class FakeElement {
  constructor(tag = "div", id = "") {
    this.tagName = tag.toUpperCase();
    this.id = id;
    this.value = "";
    this.attrs = new Map();
    this.children = [];
    this._innerHTML = "";
    this._textContent = "";
    this.listeners = new Map();
    this.style = {};
    this.dataset = {};
    this.classList = {
      _set: new Set(),
      add: (...c) => c.forEach(x => this.classList._set.add(x)),
      remove: (...c) => c.forEach(x => this.classList._set.delete(x)),
      toggle: (c, f) => (f === undefined ? (this.classList._set.has(c) ? this.classList._set.delete(c) : this.classList._set.add(c)) : (f ? this.classList._set.add(c) : this.classList._set.delete(c))),
      contains: (c) => this.classList._set.has(c),
    };
  }
  get className() { return this.attrs.get("class") ?? [...this.classList._set].join(" "); }
  set className(v) { this.attrs.set("class", String(v)); }
  get href() { return this.attrs.get("href") ?? ""; }
  set href(v) { this.attrs.set("href", String(v)); }
  get src() { return this.attrs.get("src") ?? ""; }
  set src(v) { this.attrs.set("src", String(v)); }
  get target() { return this.attrs.get("target") ?? ""; }
  set target(v) { this.attrs.set("target", String(v)); }
  get rel() { return this.attrs.get("rel") ?? ""; }
  set rel(v) { this.attrs.set("rel", String(v)); }
  get alt() { return this.attrs.get("alt") ?? ""; }
  set alt(v) { this.attrs.set("alt", String(v)); }
  get loading() { return this.attrs.get("loading") ?? ""; }
  set loading(v) { this.attrs.set("loading", String(v)); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  appendChild(child) {
    if (child && child._isFragment) {
      this.children.push(...child.children);
      child.children = [];
    } else if (child != null) {
      this.children.push(child);
    }
    return child;
  }
  append(...nodes) {
    for (const n of nodes) this.appendChild(typeof n === "string" ? { _text: n } : n);
  }
  replaceChildren(...nodes) {
    this.children = [];
    this._innerHTML = "";
    this._textContent = "";
    this.append(...nodes);
  }
  get innerHTML() {
    return this.children.length ? this.children.map(serializeNode).join("") : this._innerHTML;
  }
  set innerHTML(v) {
    this.children = [];
    this._innerHTML = String(v);
    this._textContent = this._innerHTML.replace(/<[^>]*>/g, "");
  }
  get textContent() {
    return this.children.length ? this.children.map(textOfNode).join("") : this._textContent;
  }
  set textContent(v) {
    this.children = [];
    this._textContent = String(v);
    this._innerHTML = escHtml(this._textContent);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatchEvent(ev) {
    const type = typeof ev === "string" ? ev : ev.type;
    const eventObj = typeof ev === "string" ? { type, target: this, preventDefault() {} } : { target: this, preventDefault() {}, ...ev };
    for (const fn of this.listeners.get(type) ?? []) fn(eventObj);
    return true;
  }
  querySelector() { return null; }
  querySelectorAll() { return []; }
}

function runStaticPage(htmlPath, { pagesEnv, pageUrl }) {
  const html = readFileSync(new URL(htmlPath, import.meta.url), "utf8");
  const elements = new Map();
  for (const m of html.matchAll(/\bid="([^"]+)"/g)) {
    elements.set(m[1], new FakeElement("div", m[1]));
  }
  const docListeners = new Map();
  const document = {
    readyState: "complete",
    body: new FakeElement("body"),
    documentElement: new FakeElement("html"),
    getElementById: (id) => elements.get(id) ?? null,
    querySelector: (sel) => (sel.startsWith("#") ? elements.get(sel.slice(1)) ?? null : null),
    querySelectorAll: () => [],
    createElement: (tag) => new FakeElement(tag),
    createTextNode: (t) => ({ _text: String(t) }),
    createDocumentFragment: () => ({ _isFragment: true, children: [], appendChild(c) { this.children.push(c); return c; }, append(...ns) { for (const n of ns) this.children.push(typeof n === "string" ? { _text: n } : n); } }),
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
  };
  const fetchCalls = [];
  const customFetch = async (input, init) => {
    const urlStr = typeof input === "string" ? input : input.url;
    fetchCalls.push(urlStr);
    const full = new URL(urlStr, pageUrl);
    if (full.pathname === "/api/writing") {
      return apiWritingGet({ request: new Request(full.toString(), init), env: pagesEnv });
    }
    return new Response(JSON.stringify({ group: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const sandbox = {
    document,
    fetch: customFetch,
    URL,
    URLSearchParams,
    Date,
    Intl,
    Math,
    JSON,
    Object,
    Array,
    String,
    Number,
    Boolean,
    RegExp,
    Error,
    Promise,
    Set,
    Map,
    setTimeout,
    clearTimeout,
    queueMicrotask,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    cancelAnimationFrame: clearTimeout,
    console: { log() {}, warn() {}, error() {} },
    location: new URL(pageUrl),
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    addEventListener() {},
    removeEventListener() {},
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);

  const scripts = [...html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .filter(m => !/\bsrc\s*=/i.test(m[1] || ""))
    .map(m => m[2]);
  assert.ok(scripts.length > 0, `Expected inline script in ${htmlPath}`);
  for (const code of scripts) {
    vm.runInContext(code, ctx);
  }
  for (const fn of docListeners.get("DOMContentLoaded") ?? []) fn({ type: "DOMContentLoaded" });
  return { elements, fetchCalls };
}

async function waitFor(predicate, timeoutMs = 2000, stepMs = 15) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(r => setTimeout(r, stepMs));
  }
  assert.ok(predicate(), `Condition not met within ${timeoutMs}ms`);
}

// ============================================================================
// AC 1: With 501 and with 1,001 published articles seeded for a site,
//       /writing/index.json returns all of them, newest first, with no duplicates.
// ============================================================================

for (const [site, origin] of [["motethansen", MOTE_ORIGIN], ["vizneo", VIZ_ORIGIN]]) {
  for (const count of [501, 1001]) {
    test(`AC1: ${site} /writing/index.json returns all ${count} published articles, newest first, no duplicates`, async () => {
      const env = makeEnv();
      const otherSite = site === "motethansen" ? "vizneo" : "motethansen";
      seedArticles(env, count, {
        sites: [site],
        slugPrefix: `${site}-art`,
        titlePrefix: `${site} Article`,
        externalEvery: 50,
        externalSource: "Vizneo Academy",
      });
      // Noise: drafts for this site + published articles for the other site only
      seedArticles(env, 5, { sites: [site], slugPrefix: `${site}-draft`, titlePrefix: "Draft", idOffset: 5000, status: "draft" });
      seedArticles(env, 7, { sites: [otherSite], slugPrefix: `${otherSite}-only`, titlePrefix: "Other", idOffset: 6000, status: "published" });

      const res = await route(new Request(`${origin}/writing/index.json`), env);
      assert.equal(res.status, 200);
      const data = await res.json();
      assertNewestFirstNoDuplicates(data.articles, count, {
        label: `${site} ${count}`,
        expectedNewestTitle: `${site} Article ${String(count).padStart(4, "0")}`,
        expectedOldestTitle: `${site} Article 0001`,
      });
    });
  }
}

test("AC1: /writing/index.json with tied timestamps and null published_at past 500 returns exact count with no duplicates", async () => {
  const env = makeEnv();
  // Seed 505 articles where all share the same published_at timestamp, plus 1 undated external entry
  seedArticles(env, 505, { sites: ["motethansen"], slugPrefix: "tied", titlePrefix: "Tied", stepSec: 0 });
  env.DB.raw.prepare(
    `INSERT INTO articles (id, slug, title, description, body_md, tags, sites, status, published_at, created_at, updated_at, external_url, source, platform, provisional)
     VALUES (?, ?, ?, '', '', '[]', '["motethansen"]', 'published', NULL, ?, ?, ?, 'Vizneo Academy', 'Substack', 0)`
  ).run(uuidFor(90001), "undated-ext", "Undated External", BASE_TS - 10, BASE_TS - 10, "https://vizneoacademy.substack.com/p/undated-ext");

  const res = await route(new Request(`${MOTE_ORIGIN}/writing/index.json`), env);
  assert.equal(res.status, 200);
  const data = await res.json();
  assertNewestFirstNoDuplicates(data.articles, 506, { label: "tied-505-plus-undated" });
  assert.ok(data.articles.some(a => a.slug === "undated-ext"), "Undated published external entry must be included");
});

// ============================================================================
// AC 2: /api/writing?all=1 returns the same count in `total` and `posts`.
//       The motethansen.com /writing page shows that count and search finds the oldest article.
// ============================================================================

for (const count of [501, 1001]) {
  test(`AC2: /api/writing?all=1 returns ${count} in both total and posts, newest first, no duplicates`, async () => {
    const workerEnv = makeEnv();
    seedArticles(workerEnv, count, {
      sites: ["motethansen"],
      slugPrefix: "mote-item",
      titlePrefix: "Essay",
      externalEvery: 100,
    });
    const pagesEnv = makePagesEnv(workerEnv);

    const res = await apiWritingGet({
      request: new Request(`${MOTE_ORIGIN}/api/writing?all=1`),
      env: pagesEnv,
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.total, count);
    assert.equal(body.posts.length, count);
    assertNewestFirstNoDuplicates(body.posts, count, {
      label: `/api/writing?all=1 (${count})`,
      expectedNewestTitle: `Essay ${String(count).padStart(4, "0")}`,
      expectedOldestTitle: "Essay 0001",
    });
  });

  test(`AC2: motethansen.com /writing page shows count ${count} and search finds the oldest article`, async () => {
    const workerEnv = makeEnv();
    seedArticles(workerEnv, count, {
      sites: ["motethansen"],
      slugPrefix: "archive-post",
      titlePrefix: "Archive Post",
    });
    // Give the oldest article a distinctive title so search unambiguously targets it
    workerEnv.DB.raw.prepare("UPDATE articles SET title = ?, description = ? WHERE slug = ?")
      .run("Genesis Essay Vintage-Oldest-Unique", "The very first archived essay.", "archive-post-0001");

    const pagesEnv = makePagesEnv(workerEnv);
    const { elements, fetchCalls } = runStaticPage("../public/writing/index.html", {
      pagesEnv,
      pageUrl: `${MOTE_ORIGIN}/writing/`,
    });

    const grid = elements.get("archive-grid");
    const search = elements.get("archive-search");
    const countEl = elements.get("archive-count");
    assert.ok(grid && search && countEl, "Expected #archive-grid, #archive-search, and #archive-count in public/writing/index.html");

    await waitFor(() => /\b(?:501|1,?001)\b/.test(countEl.textContent));
    assert.ok(fetchCalls.some(u => u.includes("/api/writing?all=1")), "Page should fetch /api/writing?all=1");
    const countRe = count === 1001 ? /\b1,?001\b/ : /\b501\b/;
    assert.match(countEl.textContent, countRe, `Expected archive count to display ${count}, got: ${countEl.textContent}`);
    assert.ok(grid.innerHTML.includes("Genesis Essay Vintage-Oldest-Unique"), "Initial full archive should include the oldest article");
    assert.ok(grid.innerHTML.includes(`Archive Post ${String(count).padStart(4, "0")}`), "Initial full archive should include the newest article");

    // Search for the oldest article (works whether search is immediate or debounced)
    search.value = "Vintage-Oldest-Unique";
    search.dispatchEvent("input");

    await waitFor(() =>
      grid.innerHTML.includes("Genesis Essay Vintage-Oldest-Unique") &&
      !grid.innerHTML.includes(`Archive Post ${String(count).padStart(4, "0")}`)
    );
    assert.ok(grid.innerHTML.includes("/writing/archive-post-0001/"), "Search result should link to the oldest article");
    assert.match(countEl.textContent, new RegExp(`\\b1\\b.*${countRe.source}`), `Expected filtered count to show 1 of ${count}, got: ${countEl.textContent}`);

    // Clearing the search restores all articles and the full count
    search.value = "";
    search.dispatchEvent("input");
    await waitFor(() =>
      grid.innerHTML.includes(`Archive Post ${String(count).padStart(4, "0")}`) &&
      grid.innerHTML.includes("Genesis Essay Vintage-Oldest-Unique") &&
      countRe.test(countEl.textContent)
    );
  });
}

// ============================================================================
// AC 3: The vizneo.com /writing page, rendered by the Worker, lists all of them.
// ============================================================================

for (const count of [501, 1001]) {
  test(`AC3: vizneo.com /writing page lists all ${count} published articles, newest first, no duplicates`, async () => {
    const env = makeEnv();
    seedArticles(env, count, {
      sites: ["vizneo"],
      slugPrefix: "viz-art",
      titlePrefix: "Vizneo Piece",
      withDescription: false,
      withInlineImage: true,
      externalEvery: 100,
      externalSource: "Vizneo Academy",
    });
    // Noise: motethansen-only published + vizneo draft
    seedArticles(env, 4, { sites: ["motethansen"], slugPrefix: "mote-only", titlePrefix: "Mote Only", idOffset: 8000 });
    seedArticles(env, 3, { sites: ["vizneo"], slugPrefix: "viz-draft", titlePrefix: "Viz Draft", idOffset: 9000, status: "draft" });

    const res = await route(new Request(`${VIZ_ORIGIN}/writing/`), env);
    assert.equal(res.status, 200);
    const html = await res.text();

    // Extract titles in rendered order from card links
    const titles = [...html.matchAll(/card__title"><a [^>]*>([^<]+)<\/a>/g)].map(m => m[1]);
    assert.equal(titles.length, count, `Expected ${count} rendered cards on vizneo.com/writing/, got ${titles.length}`);
    assert.equal(new Set(titles).size, count, "No duplicate titles on vizneo.com/writing/");
    assert.equal(titles[0], `Vizneo Piece ${String(count).padStart(4, "0")}`, "Newest article must be first");
    assert.equal(titles[titles.length - 1], "Vizneo Piece 0001", "Oldest article must be last");

    // Verify full newest-to-oldest ordering across all items
    for (let i = 0; i < count; i++) {
      const expectedNum = String(count - i).padStart(4, "0");
      assert.equal(titles[i], `Vizneo Piece ${expectedNum}`, `Position ${i} out of order`);
    }

    assert.ok(html.includes(`${VIZ_ORIGIN}/writing/viz-art-0001/`), "Oldest article URL must appear");
    assert.ok(!html.includes("Mote Only"), "motethansen-only articles must not appear");
    assert.ok(!html.includes("Viz Draft"), "Draft articles must not appear");

    // Also check /writing without trailing slash for 501
    if (count === 501) {
      const noSlash = await route(new Request(`${VIZ_ORIGIN}/writing`), env);
      assert.equal(noSlash.status, 200);
      const noSlashTitles = [...(await noSlash.text()).matchAll(/card__title"><a [^>]*>([^<]+)<\/a>/g)];
      assert.equal(noSlashTitles.length, 501);
    }
  });
}

// ============================================================================
// AC 4: The number of database queries to render that page is a small constant,
//       the same for 10 and 501 articles, asserted by a test.
// ============================================================================

test("AC4: database query count to render vizneo.com /writing is a small constant, identical for 10 and 501 articles", async () => {
  async function measureQueries(count) {
    const baseEnv = makeEnv();
    // Deliberately omit descriptions and covers so the renderer must derive briefs and inline images from article bodies.
    seedArticles(baseEnv, count, {
      sites: ["vizneo"],
      slugPrefix: "qtest",
      titlePrefix: "Query Test",
      withDescription: false,
      withCover: false,
      withInlineImage: true,
      externalEvery: 5,
    });
    const trackedDb = instrumentD1(baseEnv.DB);
    const env = { ...baseEnv, DB: trackedDb };

    const res = await route(new Request(`${VIZ_ORIGIN}/writing/`), env);
    assert.equal(res.status, 200);
    const html = await res.text();
    const cards = [...html.matchAll(/card__title"><a [^>]*>([^<]+)<\/a>/g)];
    assert.equal(cards.length, count, `Expected ${count} cards rendered`);
    // Verify body-derived excerpt & inline image actually rendered for native articles without description/cover
    assert.ok(html.includes("marker0001"), `Expected body-derived brief for oldest article (count=${count})`);
    assert.ok(html.includes(`/media/2026/11/${uuidFor(1)}.png`), `Expected body-derived inline image for oldest article (count=${count})`);
    return trackedDb.queries.length;
  }

  const q10 = await measureQueries(10);
  const q501 = await measureQueries(501);
  const q1001 = await measureQueries(1001);

  assert.ok(q10 >= 1 && q10 <= 5, `Expected small constant query count (1..5) for 10 articles, got ${q10}`);
  assert.equal(q501, q10, `Query count must be identical for 10 (${q10}) and 501 (${q501}) articles`);
  assert.equal(q1001, q10, `Query count must be identical for 10 (${q10}) and 1,001 (${q1001}) articles`);
});

// ============================================================================
// AC 5: The home page still shows 9 and RSS still returns 30.
// ============================================================================

test("AC5: home page API and static home page still show 9 articles while reporting full total", async () => {
  const workerEnv = makeEnv();
  seedArticles(workerEnv, 505, { sites: ["motethansen"], slugPrefix: "home-art", titlePrefix: "Home Article" });
  const pagesEnv = makePagesEnv(workerEnv);

  // /api/writing (default home page endpoint, no ?all=1)
  const res = await apiWritingGet({
    request: new Request(`${MOTE_ORIGIN}/api/writing`),
    env: pagesEnv,
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.total, 505);
  assert.equal(data.posts.length, 9);
  assertNewestFirstNoDuplicates(data.posts, 9, {
    label: "home /api/writing",
    expectedNewestTitle: "Home Article 0505",
    expectedOldestTitle: "Home Article 0497",
  });

  // public/index.html renders those 9 cards and links to all 505
  const { elements } = runStaticPage("../public/index.html", {
    pagesEnv,
    pageUrl: `${MOTE_ORIGIN}/`,
  });
  const feed = elements.get("writing-feed");
  const more = elements.get("writing-more");
  assert.ok(feed && more, "Expected #writing-feed and #writing-more in public/index.html");
  await waitFor(() => feed.innerHTML.includes("Home Article 0505"));

  const renderedCards = [...feed.innerHTML.matchAll(/class="wcard"/g)];
  assert.equal(renderedCards.length, 9, `Home page should render 9 cards, got ${renderedCards.length}`);
  assert.ok(feed.innerHTML.includes("Home Article 0497"));
  assert.ok(!feed.innerHTML.includes("Home Article 0496"));
  assert.match(more.innerHTML, /href="\/writing\/"/);
  assert.match(more.innerHTML, /505/);
});

for (const [site, origin] of [["motethansen", MOTE_ORIGIN], ["vizneo", VIZ_ORIGIN]]) {
  test(`AC5: ${site} /writing/rss.xml still returns exactly 30 newest native items when 505+ exist`, async () => {
    const env = makeEnv();
    seedArticles(env, 505, { sites: [site], slugPrefix: `${site}-rss`, titlePrefix: "RSS Native" });
    // Also add newer external entries that must NOT appear in RSS
    insertSingleArticle(env, {
      id: uuidFor(99001),
      slug: `ext-newest-${site}`,
      title: "External Newest",
      sites: [site],
      status: "published",
      published_at: BASE_TS + 9999999,
      external_url: `https://vizneoacademy.substack.com/p/ext-newest-${site}`,
      source: "Vizneo Academy",
      platform: "Substack",
    });

    const res = await route(new Request(`${origin}/writing/rss.xml`), env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /application\/rss\+xml/);
    const xml = await res.text();

    const items = [...xml.matchAll(/<item>[\s\S]*?<title>([^<]+)<\/title>[\s\S]*?<\/item>/g)].map(m => m[1]);
    assert.equal(items.length, 30, `${site} RSS should have 30 items, got ${items.length}`);
    assert.equal(items[0], "RSS Native 0505");
    assert.equal(items[29], "RSS Native 0476");
    assert.equal(new Set(items).size, 30);
    assert.ok(!xml.includes("External Newest"), "Linked-out external entries must not appear in RSS");
  });
}

// ============================================================================
// AC 6: A linked-out entry that has a published local copy stays hidden.
// ============================================================================

test("AC6: linked-out entries with published local copies stay hidden across 501+ articles on both sites", async () => {
  const env = makeEnv();
  // Seed 505 native published articles on both sites
  seedArticles(env, 505, { sites: ["motethansen", "vizneo"], slugPrefix: "base", titlePrefix: "Base" });

  // External entry #1 (oldest, beyond 500) -> has a PUBLISHED local copy -> MUST STAY HIDDEN
  const oldExtUrl = "https://vizneoacademy.substack.com/p/migrated-oldest";
  insertSingleArticle(env, {
    id: uuidFor(70001),
    slug: "ext-migrated-oldest",
    title: "EXTERNAL-SHOULD-BE-HIDDEN-OLDEST",
    description: "Old external stub",
    sites: ["motethansen", "vizneo"],
    status: "published",
    published_at: BASE_TS - 1000,
    external_url: oldExtUrl,
    source: "Vizneo Academy",
    platform: "Substack",
  });
  insertSingleArticle(env, {
    id: uuidFor(70002),
    slug: "local-migrated-oldest",
    title: "Local Migrated Oldest",
    description: "Published local copy of oldest",
    body_md: "Local copy body.",
    sites: ["motethansen", "vizneo"],
    status: "published",
    published_at: BASE_TS - 900,
    origin_url: oldExtUrl,
  });

  // External entry #2 (newest) -> has a PUBLISHED local copy -> MUST STAY HIDDEN
  const newExtUrl = "https://www.linkedin.com/pulse/migrated-newest-entry";
  insertSingleArticle(env, {
    id: uuidFor(70003),
    slug: "ext-migrated-newest",
    title: "EXTERNAL-SHOULD-BE-HIDDEN-NEWEST",
    description: "New external stub",
    sites: ["motethansen", "vizneo"],
    status: "published",
    published_at: BASE_TS + 900000,
    external_url: newExtUrl,
    source: "LinkedIn",
    platform: "LinkedIn",
  });
  insertSingleArticle(env, {
    id: uuidFor(70004),
    slug: "local-migrated-newest",
    title: "Local Migrated Newest",
    description: "Published local copy of newest",
    body_md: "Local copy body.",
    sites: ["motethansen", "vizneo"],
    status: "published",
    published_at: BASE_TS + 900100,
    origin_url: newExtUrl,
  });

  // External entry #3 -> local copy is only a DRAFT -> linked-out entry MUST STAY VISIBLE
  const draftExtUrl = "https://vizneoacademy.substack.com/p/draft-local-only";
  insertSingleArticle(env, {
    id: uuidFor(70005),
    slug: "ext-with-draft-copy",
    title: "External With Draft Copy",
    description: "Still external",
    sites: ["motethansen", "vizneo"],
    status: "published",
    published_at: BASE_TS - 500,
    external_url: draftExtUrl,
    source: "Vizneo Academy",
    platform: "Substack",
  });
  insertSingleArticle(env, {
    id: uuidFor(70006),
    slug: "draft-local-copy",
    title: "Draft Local Copy",
    body_md: "Not published yet.",
    sites: ["motethansen", "vizneo"],
    status: "draft",
    origin_url: draftExtUrl,
  });

  // Expected visible count: 505 base + 2 published local copies + 1 external with draft copy = 508
  const expectedVisible = 508;

  // Check motethansen /writing/index.json and /api/writing?all=1
  const moteIdx = await (await route(new Request(`${MOTE_ORIGIN}/writing/index.json`), env)).json();
  assert.equal(moteIdx.articles.length, expectedVisible);
  assert.ok(!moteIdx.articles.some(a => a.title.includes("EXTERNAL-SHOULD-BE-HIDDEN")), "motethansen index.json must hide migrated external entries");
  assert.ok(!moteIdx.articles.some(a => a.url === oldExtUrl || a.url === newExtUrl), "migrated external URLs must not appear");
  assert.ok(moteIdx.articles.some(a => a.slug === "local-migrated-oldest" && a.sourceId === "native"));
  assert.ok(moteIdx.articles.some(a => a.slug === "local-migrated-newest" && a.sourceId === "native"));
  assert.ok(moteIdx.articles.some(a => a.url === draftExtUrl && a.sourceId === "external"));

  const pagesEnv = makePagesEnv(env);
  const apiBody = await (await apiWritingGet({ request: new Request(`${MOTE_ORIGIN}/api/writing?all=1`), env: pagesEnv })).json();
  assert.equal(apiBody.total, expectedVisible);
  assert.equal(apiBody.posts.length, expectedVisible);
  assert.ok(!apiBody.posts.some(a => a.title.includes("EXTERNAL-SHOULD-BE-HIDDEN")));

  // Check vizneo /writing/index.json and /writing/ HTML
  const vizIdx = await (await route(new Request(`${VIZ_ORIGIN}/writing/index.json`), env)).json();
  assert.equal(vizIdx.articles.length, expectedVisible);
  assert.ok(!vizIdx.articles.some(a => a.title.includes("EXTERNAL-SHOULD-BE-HIDDEN")), "vizneo index.json must hide migrated external entries");

  const vizHtml = await (await route(new Request(`${VIZ_ORIGIN}/writing/`), env)).text();
  const vizTitles = [...vizHtml.matchAll(/card__title"><a [^>]*>([^<]+)<\/a>/g)].map(m => m[1]);
  assert.equal(vizTitles.length, expectedVisible);
  assert.ok(!vizHtml.includes("EXTERNAL-SHOULD-BE-HIDDEN"), "vizneo /writing/ HTML must hide migrated external entries");
  assert.ok(!vizHtml.includes(oldExtUrl) && !vizHtml.includes(newExtUrl));
  assert.ok(vizHtml.includes("Local Migrated Oldest"));
  assert.ok(vizHtml.includes("Local Migrated Newest"));
  assert.ok(vizHtml.includes("External With Draft Copy"));
});

// ============================================================================
// AC 7: Existing response fields are unchanged.
// ============================================================================

test("AC7: /writing/index.json and /api/writing preserve exact response fields and types", async () => {
  const env = makeEnv();
  insertSingleArticle(env, {
    id: uuidFor(80001),
    slug: "native-schema-check",
    title: "Native Schema Check",
    description: "Native description",
    body_md: "Native body.",
    cover: "/media/2026/11/11111111-1111-4111-8111-111111111111.png",
    tags: ["systems", "ai"],
    sites: ["motethansen", "vizneo"],
    status: "published",
    published_at: 1700000200,
  });
  insertSingleArticle(env, {
    id: uuidFor(80002),
    slug: "ext-schema-check",
    title: "External Schema Check",
    description: "External description",
    cover: "https://substackcdn.com/image/fetch/sample.png",
    tags: [],
    sites: ["motethansen", "vizneo"],
    status: "published",
    published_at: 1700000100,
    external_url: "https://vizneoacademy.substack.com/p/ext-schema-check",
    source: "Vizneo Academy",
    platform: "Substack",
  });

  // 1. Worker /writing/index.json on both sites
  for (const [site, origin, siteName, siteHost] of [
    ["motethansen", MOTE_ORIGIN, "Michael Motet Hansen", "motethansen.com"],
    ["vizneo", VIZ_ORIGIN, "Vizneo", "vizneo.com"],
  ]) {
    const res = await route(new Request(`${origin}/writing/index.json`), env);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /application\/json/);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), ["articles"], `${site} index.json top-level keys`);
    assert.equal(body.articles.length, 2);

    const [nativeItem, extItem] = body.articles;
    assert.deepEqual(Object.keys(nativeItem).sort(), EXPECTED_ARTICLE_KEYS, `${site} native article keys`);
    assert.deepEqual(Object.keys(extItem).sort(), EXPECTED_ARTICLE_KEYS, `${site} external article keys`);

    assert.equal(nativeItem.title, "Native Schema Check");
    assert.equal(nativeItem.url, `${origin}/writing/native-schema-check/`);
    assert.equal(nativeItem.date, new Date(1700000200 * 1000).toISOString());
    assert.equal(nativeItem.image, `${origin}/media/2026/11/11111111-1111-4111-8111-111111111111.png`);
    assert.equal(nativeItem.description, "Native description");
    assert.equal(nativeItem.source, siteName);
    assert.equal(nativeItem.platform, siteHost);
    assert.equal(nativeItem.sourceLink, `${origin}/writing/`);
    assert.equal(nativeItem.sourceId, "native");
    assert.equal(nativeItem.slug, "native-schema-check");
    assert.deepEqual(nativeItem.tags, ["systems", "ai"]);

    assert.equal(extItem.url, "https://vizneoacademy.substack.com/p/ext-schema-check");
    assert.equal(extItem.image, "https://substackcdn.com/image/fetch/sample.png");
    assert.equal(extItem.source, "Vizneo Academy");
    assert.equal(extItem.platform, "Substack");
    assert.equal(extItem.sourceLink, "");
    assert.equal(extItem.sourceId, "external");
    assert.equal(extItem.slug, "ext-schema-check");
    assert.deepEqual(extItem.tags, []);
  }

  // 2. Pages /api/writing and /api/writing?all=1
  const pagesEnv = makePagesEnv(env);
  for (const path of ["/api/writing", "/api/writing?all=1"]) {
    const res = await apiWritingGet({ request: new Request(`${MOTE_ORIGIN}${path}`), env: pagesEnv });
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type"), /application\/json/);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
    const body = await res.json();
    assert.deepEqual(Object.keys(body).sort(), ["posts", "total"], `${path} top-level keys`);
    assert.equal(body.total, 2);
    assert.equal(body.posts.length, 2);
    for (const p of body.posts) {
      assert.deepEqual(Object.keys(p).sort(), EXPECTED_ARTICLE_KEYS, `${path} item keys`);
    }
    // Native image stays direct; Substack CDN image is proxied via /img?u=
    assert.equal(body.posts[0].image, `${MOTE_ORIGIN}/media/2026/11/11111111-1111-4111-8111-111111111111.png`);
    assert.equal(body.posts[1].image, `/img?u=${encodeURIComponent("https://substackcdn.com/image/fetch/sample.png")}`);
  }

  // 3. RSS XML preserves existing item elements and content-type
  const rssRes = await route(new Request(`${MOTE_ORIGIN}/writing/rss.xml`), env);
  assert.equal(rssRes.status, 200);
  assert.equal(rssRes.headers.get("content-type"), "application/rss+xml; charset=utf-8");
  const rssXml = await rssRes.text();
  for (const tag of ["<title>Native Schema Check</title>", "<link>https://motethansen.com/writing/native-schema-check/</link>", '<guid isPermaLink="true">', "<pubDate>", "<description>Native description</description>", "<content:encoded><![CDATA["]) {
    assert.ok(rssXml.includes(tag), `RSS missing expected element ${tag}`);
  }
});
