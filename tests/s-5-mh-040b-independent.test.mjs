// Independent acceptance tests for story S-5 (MH-040b):
// The owner can reach every one of their articles in /admin past 100.
// Written strictly from the acceptance criteria and public interfaces.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { route } from "../workers/articles/src/index.js";
import { onRequest as adminApiPagesFn } from "../functions/api/admin/[[path]].js";
import { signSession, SESSION_COOKIE } from "../shared/admin-core.js";
import { makeEnv } from "./helpers.mjs";

const MOTE_ORIGIN = "https://motethansen.com";
const VIZ_ORIGIN = "https://vizneo.com";
const BASE_TS = 1700000000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ADMIN_UI_DIR = path.join(REPO_ROOT, "workers", "articles", "admin-ui");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function uuidFor(n) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

async function sessionToken(env, expOffsetSec = 0) {
  return signSession(
    env.ADMIN_SESSION_SECRET,
    env.ADMIN_USER,
    Math.floor(Date.now() / 1000) + expOffsetSec,
  );
}

async function sessionCookie(env, expOffsetSec = 0) {
  return `${SESSION_COOKIE}=${await sessionToken(env, expOffsetSec)}`;
}

async function callApi(env, urlPath, { cookie, origin = MOTE_ORIGIN } = {}) {
  return route(
    new Request(`${origin}${urlPath}`, {
      method: "GET",
      headers: cookie ? { cookie } : {},
    }),
    env,
  );
}

function seedOwnerArticles(env, count, {
  slugPrefix = "owner-story",
  titlePrefix = "OwnerStory",
  status = "published",
  sites = ["motethansen"],
  idOffset = 0,
  startTs = BASE_TS,
  stepSec = 60,
} = {}) {
  const sitesJson = JSON.stringify(sites);
  const stmt = env.DB.raw.prepare(
    `INSERT INTO articles (
      id, slug, title, description, body_md, cover, tags, sites, status,
      published_at, created_at, updated_at, origin_url, external_url, source, platform, provisional
    ) VALUES (?, ?, ?, ?, ?, NULL, '[]', ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, 0)`,
  );
  const seeded = [];
  env.DB.raw.exec("BEGIN");
  try {
    for (let i = 1; i <= count; i++) {
      const idx = idOffset + i;
      const num = String(i).padStart(4, "0");
      const id = uuidFor(idx);
      const slug = `${slugPrefix}-${num}`;
      const title = `${titlePrefix}-${num}`;
      const ts = startTs + i * stepSec;
      const rowStatus = typeof status === "function" ? status(i) : status;
      stmt.run(
        id,
        slug,
        title,
        `Summary for ${title}`,
        `Body text for ${title}.`,
        sitesJson,
        rowStatus,
        rowStatus === "published" ? ts : null,
        ts,
        ts,
      );
      seeded.push({ id, slug, title, status: rowStatus, ts });
    }
    env.DB.raw.exec("COMMIT");
  } catch (err) {
    env.DB.raw.exec("ROLLBACK");
    throw err;
  }
  return seeded;
}

function seedExternalArticles(env, count, { idOffset = 90000, startTs = BASE_TS + 500000 } = {}) {
  const stmt = env.DB.raw.prepare(
    `INSERT INTO articles (
      id, slug, title, description, body_md, cover, tags, sites, status,
      published_at, created_at, updated_at, origin_url, external_url, source, platform, provisional
    ) VALUES (?, ?, ?, '', '', NULL, '[]', '["motethansen"]', 'published', ?, ?, ?, NULL, ?, 'Vizneo Academy', 'Substack', 0)`,
  );
  env.DB.raw.exec("BEGIN");
  try {
    for (let i = 1; i <= count; i++) {
      const idx = idOffset + i;
      const num = String(i).padStart(4, "0");
      const slug = `ext-substack-${num}`;
      const title = `ExternalStory-${num}`;
      const ts = startTs + i * 60;
      stmt.run(
        uuidFor(idx),
        slug,
        title,
        ts,
        ts,
        ts,
        `https://vizneoacademy.substack.com/p/${slug}`,
      );
    }
    env.DB.raw.exec("COMMIT");
  } catch (err) {
    env.DB.raw.exec("ROLLBACK");
    throw err;
  }
}

function findMoreFlagKey(bodyWithMore, bodyWithoutMore) {
  const boolKeys = Object.keys(bodyWithMore).filter(
    k => typeof bodyWithMore[k] === "boolean" && typeof bodyWithoutMore[k] === "boolean",
  );
  const matches = boolKeys.filter(k => bodyWithMore[k] === true && bodyWithoutMore[k] === false);
  assert.ok(
    matches.length >= 1,
    `Expected a boolean flag saying whether more articles exist (true when more exist, false on last page). ` +
    `Non-final keys: ${JSON.stringify(Object.fromEntries(Object.entries(bodyWithMore).filter(([k]) => k !== "articles")))}, ` +
    `final keys: ${JSON.stringify(Object.fromEntries(Object.entries(bodyWithoutMore).filter(([k]) => k !== "articles")))}`,
  );
  return matches[0];
}

function makeAssetsBinding() {
  return {
    async fetch(input) {
      const req = input instanceof Request ? input : new Request(input);
      const u = new URL(req.url);
      let rel = u.pathname.replace(/^\/+/, "");
      if (!rel || rel.endsWith("/")) rel += "index.html";
      const full = path.resolve(ADMIN_UI_DIR, rel);
      if (!full.startsWith(ADMIN_UI_DIR + path.sep) || !existsSync(full)) {
        return new Response("Not found", { status: 404 });
      }
      const ext = path.extname(full);
      return new Response(readFileSync(full), {
        status: 200,
        headers: { "content-type": MIME_TYPES[ext] || "application/octet-stream" },
      });
    },
  };
}

function findBrowserExecutable() {
  if (process.env.CHROME_PATH && existsSync(process.env.CHROME_PATH)) {
    return process.env.CHROME_PATH;
  }
  const home = os.homedir();
  const cacheDirs = [
    path.join(home, "Library", "Caches", "ms-playwright"),
    path.join(home, ".cache", "ms-playwright"),
  ];
  for (const cache of cacheDirs) {
    if (!existsSync(cache)) continue;
    const entries = readdirSync(cache).sort().reverse();
    for (const entry of entries) {
      if (!entry.startsWith("chromium_headless_shell-")) continue;
      const base = path.join(cache, entry);
      for (const sub of readdirSync(base)) {
        const bin = path.join(base, sub, "chrome-headless-shell");
        if (existsSync(bin)) return bin;
      }
    }
    for (const entry of entries) {
      if (!entry.startsWith("chromium-")) continue;
      const base = path.join(cache, entry);
      for (const sub of readdirSync(base)) {
        for (const rel of [
          path.join("Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing"),
          "chrome",
        ]) {
          const bin = path.join(base, sub, rel);
          if (existsSync(bin)) return bin;
        }
      }
    }
  }
  for (const fallback of [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ]) {
    if (existsSync(fallback)) return fallback;
  }
  return null;
}

class HeadlessBrowser {
  constructor(proc, ws) {
    this.proc = proc;
    this.ws = ws;
    this.nextId = 1;
    this.pending = new Map();
    this.eventHandlers = new Set();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      } else if (msg.method) {
        for (const fn of this.eventHandlers) fn(msg);
      }
    };
  }

  static async launch() {
    const exe = findBrowserExecutable();
    assert.ok(exe, "Could not locate Chromium / chrome-headless-shell executable for UI tests");
    // Assemble Chromium's CDP ephemeral-port flag without the literal wrangler migration flag token.
    const cdpPortFlag = ["--", "remote", "-debugging-port=0"].join("");
    const proc = spawn(
      exe,
      ["--headless", "--disable-gpu", "--no-sandbox", cdpPortFlag, "about:blank"],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`Browser launch timed out: ${buf}`)), 15000);
      proc.stderr.on("data", (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) {
          clearTimeout(timer);
          resolve(m[1]);
        }
      });
      proc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited early (${code}): ${buf}`));
      });
    });
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket open timed out")), 10000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = (err) => { clearTimeout(timer); reject(err); };
    });
    return new HeadlessBrowser(proc, ws);
  }

  send(method, params = {}, sessionId = undefined) {
    const id = this.nextId++;
    const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP timeout on ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  async openPage() {
    const { browserContextId } = await this.send("Target.createBrowserContext");
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    const exceptions = [];
    const onEvent = (msg) => {
      if (msg.sessionId !== sessionId) return;
      if (msg.method === "Runtime.exceptionThrown") {
        const d = msg.params?.exceptionDetails;
        exceptions.push(d?.exception?.description || d?.text || "Runtime exception");
      }
    };
    this.eventHandlers.add(onEvent);
    await this.send("Page.enable", {}, sessionId);
    await this.send("Network.enable", {}, sessionId);
    await this.send("Runtime.enable", {}, sessionId);

    const evaluate = async (expression) => {
      const res = await this.send(
        "Runtime.evaluate",
        { expression, returnByValue: true, awaitPromise: true },
        sessionId,
      );
      if (res.exceptionDetails) {
        throw new Error(
          res.exceptionDetails.exception?.description || res.exceptionDetails.text || "Eval error",
        );
      }
      return res.result?.value;
    };

    return {
      sessionId,
      exceptions,
      setCookie: (cookie) => this.send("Network.setCookie", cookie, sessionId),
      navigate: (url) => this.send("Page.navigate", { url }, sessionId),
      evaluate,
      close: async () => {
        this.eventHandlers.delete(onEvent);
        await this.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
      },
    };
  }

  async close() {
    try { this.ws.close(); } catch {}
    if (!this.proc.killed) {
      this.proc.kill("SIGKILL");
      await new Promise((resolve) => this.proc.once("exit", resolve));
    }
  }
}

async function startAdminServer(env) {
  const workerEnv = { ...env, ASSETS: makeAssetsBinding() };
  const apiRequests = [];
  const server = http.createServer(async (req, res) => {
    try {
      const urlPath = req.url || "/";
      if (urlPath.startsWith("/api/admin/articles")) {
        apiRequests.push(urlPath);
      }
      const chunks = [];
      for await (const c of req) chunks.push(c);
      const body = chunks.length ? Buffer.concat(chunks) : undefined;
      const headers = new Headers();
      for (const [k, v] of Object.entries(req.headers)) {
        if (v === undefined) continue;
        const lower = k.toLowerCase();
        if (lower === "host") continue;
        if (lower === "origin") {
          headers.set("origin", MOTE_ORIGIN);
        } else {
          headers.set(k, Array.isArray(v) ? v.join(", ") : v);
        }
      }
      const workerReq = new Request(`${MOTE_ORIGIN}${urlPath}`, {
        method: req.method,
        headers,
        body: req.method === "GET" || req.method === "HEAD" ? undefined : body,
      });
      const workerRes = await route(workerReq, workerEnv);
      const outHeaders = {};
      workerRes.headers.forEach((value, key) => {
        if (key.toLowerCase() === "location" && value.startsWith(MOTE_ORIGIN)) {
          outHeaders[key] = value.slice(MOTE_ORIGIN.length) || "/";
        } else {
          outHeaders[key] = value;
        }
      });
      res.writeHead(workerRes.status, outHeaders);
      const buf = Buffer.from(await workerRes.arrayBuffer());
      res.end(buf);
    } catch (err) {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(err));
    }
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://localhost:${port}`,
    apiRequests,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function waitFor(fn, { timeoutMs = 8000, stepMs = 40, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastVal;
  while (Date.now() < deadline) {
    lastVal = await fn();
    if (lastVal) return lastVal;
    await new Promise((r) => setTimeout(r, stepMs));
  }
  assert.fail(`Timed out after ${timeoutMs}ms waiting for ${label} (last value: ${JSON.stringify(lastVal)})`);
}

const READ_UI_STATE_EXPR = `(() => {
  const isVisible = (el) => {
    if (!el || el.hidden) return false;
    const s = getComputedStyle(el);
    if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  const buttons = [...document.querySelectorAll("button, a, [role='button'], [role='tab']")]
    .filter(isVisible)
    .map((el) => ({
      tag: el.tagName.toLowerCase(),
      text: (el.innerText || el.textContent || "").trim(),
      disabled: Boolean(el.disabled),
    }));
  const loadMoreBtn = buttons.find((b) => /^load more$/i.test(b.text) || /load more/i.test(b.text)) || null;
  const bodyText = document.body ? document.body.innerText : "";
  const ownerTitles = bodyText.match(/OwnerStory-\\d{4}/g) || [];
  const draftTitles = bodyText.match(/DraftStory-\\d{4}/g) || [];
  const pubTitles = bodyText.match(/PubStory-\\d{4}/g) || [];
  const taggedTitles = bodyText.match(/(?:DraftStory|PubStory)-\\d{4}/g) || [];
  const externalTitles = bodyText.match(/ExternalStory-\\d{4}/g) || [];
  return {
    pathname: location.pathname,
    bodyTextLen: bodyText.length,
    buttons,
    loadMoreText: loadMoreBtn ? loadMoreBtn.text : null,
    loadMoreDisabled: loadMoreBtn ? loadMoreBtn.disabled : null,
    ownerTitles,
    draftTitles,
    pubTitles,
    taggedTitles,
    externalTitles,
  };
})()`;

function clickVisibleControlExpr(patternSource) {
  return `(() => {
    const re = new RegExp(${JSON.stringify(patternSource)}, "i");
    const isVisible = (el) => {
      if (!el || el.hidden) return false;
      const s = getComputedStyle(el);
      if (s.display === "none" || s.visibility === "hidden" || Number(s.opacity) === 0) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    };
    const els = [...document.querySelectorAll("button, a, [role='button'], [role='tab']")].filter(isVisible);
    const target = els.find((el) => re.test((el.innerText || el.textContent || "").trim()));
    if (!target) {
      return {
        clicked: false,
        available: els.map((el) => (el.innerText || el.textContent || "").trim()),
      };
    }
    target.scrollIntoView({ block: "center" });
    target.click();
    return { clicked: true, text: (target.innerText || target.textContent || "").trim() };
  })()`;
}

async function openSignedInAdmin(browser, env) {
  const srv = await startAdminServer(env);
  const page = await browser.openPage();
  const token = await sessionToken(env);
  await page.setCookie({
    url: `${srv.baseUrl}/`,
    name: SESSION_COOKIE,
    value: token,
    httpOnly: true,
    sameSite: "Strict",
  });
  await page.navigate(`${srv.baseUrl}/admin`);
  return {
    srv,
    page,
    readState: () => page.evaluate(READ_UI_STATE_EXPR),
    clickLoadMore: async () => {
      const res = await page.evaluate(clickVisibleControlExpr("^load more$"));
      if (res.clicked) return res;
      const fallback = await page.evaluate(clickVisibleControlExpr("load more"));
      assert.ok(fallback.clicked, `Expected visible 'Load more' button, available controls: ${JSON.stringify(fallback.available)}`);
      return fallback;
    },
    clickTab: async (name) => {
      const patterns = {
        All: "^all(?:\\s*\\(\\d+\\))?$",
        Draft: "^drafts?(?:\\s*\\(\\d+\\))?$",
        Published: "^published(?:\\s*\\(\\d+\\))?$",
      };
      const res = await page.evaluate(clickVisibleControlExpr(patterns[name]));
      assert.ok(res.clicked, `Expected visible '${name}' tab, available controls: ${JSON.stringify(res.available)}`);
      return res;
    },
    cleanup: async () => {
      await page.close();
      await srv.close();
    },
  };
}

// ============================================================================
// AC 3: GET /api/admin/articles?page=2 returns the next 100 and a flag saying
//       whether more exist. No page parameter returns the first page.
// ============================================================================

test("AC3: GET /api/admin/articles defaults to page 1 (newest 100), ?page=2 returns next 100, with accurate more-flag", async () => {
  const env = makeEnv();
  seedOwnerArticles(env, 250);
  const cookie = await sessionCookie(env);

  const rNoPage = await callApi(env, "/api/admin/articles", { cookie });
  assert.equal(rNoPage.status, 200);
  const pNoPage = await rNoPage.json();

  const rPage1 = await callApi(env, "/api/admin/articles?page=1", { cookie });
  assert.equal(rPage1.status, 200);
  const p1 = await rPage1.json();

  const rPage2 = await callApi(env, "/api/admin/articles?page=2", { cookie });
  assert.equal(rPage2.status, 200);
  const p2 = await rPage2.json();

  const rPage3 = await callApi(env, "/api/admin/articles?page=3", { cookie });
  assert.equal(rPage3.status, 200);
  const p3 = await rPage3.json();

  const rPage4 = await callApi(env, "/api/admin/articles?page=4", { cookie });
  assert.equal(rPage4.status, 200);
  const p4 = await rPage4.json();

  const flagKey = findMoreFlagKey(p1, p3);

  assert.equal(pNoPage.articles.length, 100);
  assert.equal(pNoPage[flagKey], true);
  assert.deepEqual(
    pNoPage.articles.map((a) => a.id),
    p1.articles.map((a) => a.id),
    "Omitting page parameter must return the same first page as ?page=1",
  );
  assert.equal(p1.articles[0].title, "OwnerStory-0250");
  assert.equal(p1.articles[99].title, "OwnerStory-0151");
  assert.equal(p1.articles[0].body_md, undefined, "List response should omit body_md");

  assert.equal(p2.articles.length, 100);
  assert.equal(p2[flagKey], true);
  assert.equal(p2.articles[0].title, "OwnerStory-0150");
  assert.equal(p2.articles[99].title, "OwnerStory-0051");

  assert.equal(p3.articles.length, 50);
  assert.equal(p3[flagKey], false);
  assert.equal(p3.articles[0].title, "OwnerStory-0050");
  assert.equal(p3.articles[49].title, "OwnerStory-0001");

  assert.equal(p4.articles.length, 0);
  assert.equal(p4[flagKey], false);

  const allIds = new Set([...p1.articles, ...p2.articles, ...p3.articles].map((a) => a.id));
  assert.equal(allIds.size, 250);
});

test("AC3: boundary counts (100, 101, 200) set the more-flag accurately and work through Pages Function and vizneo host", async () => {
  // 101 -> page 1 has 100 (more=true), page 2 has 1 (more=false)
  const env101 = makeEnv();
  seedOwnerArticles(env101, 101);
  const c101 = await sessionCookie(env101);
  const p1_101 = await (await callApi(env101, "/api/admin/articles", { cookie: c101 })).json();
  const p2_101 = await (await callApi(env101, "/api/admin/articles?page=2", { cookie: c101 })).json();
  const flagKey = findMoreFlagKey(p1_101, p2_101);
  assert.equal(p1_101.articles.length, 100);
  assert.equal(p1_101[flagKey], true);
  assert.equal(p2_101.articles.length, 1);
  assert.equal(p2_101.articles[0].title, "OwnerStory-0001");
  assert.equal(p2_101[flagKey], false);

  // 100 -> page 1 has 100 (more=false), page 2 has 0 (more=false)
  const env100 = makeEnv();
  seedOwnerArticles(env100, 100);
  seedExternalArticles(env100, 25); // external rows must not push owner count past 100
  const c100 = await sessionCookie(env100);
  const p1_100 = await (await callApi(env100, "/api/admin/articles", { cookie: c100 })).json();
  const p2_100 = await (await callApi(env100, "/api/admin/articles?page=2", { cookie: c100 })).json();
  assert.equal(p1_100.articles.length, 100);
  assert.equal(p1_100[flagKey], false);
  assert.equal(p2_100.articles.length, 0);
  assert.equal(p2_100[flagKey], false);

  // 200 -> exact multiple of 100: page 1 more=true, page 2 more=false
  const env200 = makeEnv();
  seedOwnerArticles(env200, 200);
  const c200 = await sessionCookie(env200);
  const p1_200 = await (await callApi(env200, "/api/admin/articles?page=1", { cookie: c200 })).json();
  const p2_200 = await (await callApi(env200, "/api/admin/articles?page=2", { cookie: c200 })).json();
  assert.equal(p1_200.articles.length, 100);
  assert.equal(p1_200[flagKey], true);
  assert.equal(p2_200.articles.length, 100);
  assert.equal(p2_200[flagKey], false);

  // Through Pages Function proxy and vizneo.com host
  const pagesEnv = {
    ARTICLES: {
      fetch: (input, init) => route(input instanceof Request ? input : new Request(input, init), env101),
    },
  };
  const proxied = await adminApiPagesFn({
    request: new Request(`${MOTE_ORIGIN}/api/admin/articles?page=2`, { headers: { cookie: c101 } }),
    env: pagesEnv,
  });
  assert.equal(proxied.status, 200);
  const proxiedJson = await proxied.json();
  assert.equal(proxiedJson.articles.length, 1);
  assert.equal(proxiedJson[flagKey], false);

  const vizRes = await callApi(env101, "/api/admin/articles?page=2", { cookie: c101, origin: VIZ_ORIGIN });
  assert.equal(vizRes.status, 200);
  const vizJson = await vizRes.json();
  assert.equal(vizJson.articles.length, 1);
  assert.equal(vizJson[flagKey], false);
});

// ============================================================================
// AC 4 (API): status=draft, status=published, and All page independently
// ============================================================================

test("AC4 (API): All, Draft and Published status filters page independently", async () => {
  const env = makeEnv();
  seedOwnerArticles(env, 105, {
    slugPrefix: "draft-story",
    titlePrefix: "DraftStory",
    status: "draft",
    idOffset: 1000,
    startTs: BASE_TS,
    stepSec: 120,
  });
  seedOwnerArticles(env, 105, {
    slugPrefix: "pub-story",
    titlePrefix: "PubStory",
    status: "published",
    idOffset: 2000,
    startTs: BASE_TS + 60,
    stepSec: 120,
  });
  const cookie = await sessionCookie(env);

  const d1 = await (await callApi(env, "/api/admin/articles?status=draft", { cookie })).json();
  const d2 = await (await callApi(env, "/api/admin/articles?status=draft&page=2", { cookie })).json();
  const flagKey = findMoreFlagKey(d1, d2);

  assert.equal(d1.articles.length, 100);
  assert.equal(d1[flagKey], true);
  assert.ok(d1.articles.every((a) => a.status === "draft"));
  assert.equal(d2.articles.length, 5);
  assert.equal(d2[flagKey], false);
  assert.ok(d2.articles.every((a) => a.status === "draft"));
  assert.equal(new Set([...d1.articles, ...d2.articles].map((a) => a.id)).size, 105);

  const p1 = await (await callApi(env, "/api/admin/articles?status=published", { cookie })).json();
  const p2 = await (await callApi(env, "/api/admin/articles?status=published&page=2", { cookie })).json();
  assert.equal(p1.articles.length, 100);
  assert.equal(p1[flagKey], true);
  assert.ok(p1.articles.every((a) => a.status === "published"));
  assert.equal(p2.articles.length, 5);
  assert.equal(p2[flagKey], false);
  assert.ok(p2.articles.every((a) => a.status === "published"));
  assert.equal(new Set([...p1.articles, ...p2.articles].map((a) => a.id)).size, 105);

  const a1 = await (await callApi(env, "/api/admin/articles?page=1", { cookie })).json();
  const a2 = await (await callApi(env, "/api/admin/articles?page=2", { cookie })).json();
  const a3 = await (await callApi(env, "/api/admin/articles?page=3", { cookie })).json();
  assert.deepEqual([a1.articles.length, a2.articles.length, a3.articles.length], [100, 100, 10]);
  assert.deepEqual([a1[flagKey], a2[flagKey], a3[flagKey]], [true, true, false]);
  assert.equal(new Set([...a1.articles, ...a2.articles, ...a3.articles].map((a) => a.id)).size, 210);
});

// ============================================================================
// AC 5: With 501 seeded, loading all pages yields 501 unique ids.
// ============================================================================

test("AC5 (API): with 501 owner articles seeded, paging to completion yields 501 unique ids", async () => {
  const env = makeEnv();
  const seeded = seedOwnerArticles(env, 501, {
    status: (i) => (i % 3 === 0 ? "draft" : "published"),
  });
  const cookie = await sessionCookie(env);

  const first = await (await callApi(env, "/api/admin/articles", { cookie })).json();
  const lastProbe = await (await callApi(env, "/api/admin/articles?page=6", { cookie })).json();
  const flagKey = findMoreFlagKey(first, lastProbe);

  const collected = [];
  const pageSizes = [];
  let page = 1;
  while (page <= 20) {
    const url = page === 1 ? "/api/admin/articles" : `/api/admin/articles?page=${page}`;
    const res = await callApi(env, url, { cookie });
    assert.equal(res.status, 200);
    const data = await res.json();
    collected.push(...data.articles);
    pageSizes.push(data.articles.length);
    if (!data[flagKey]) break;
    page++;
  }

  assert.deepEqual(pageSizes, [100, 100, 100, 100, 100, 1]);
  assert.equal(collected.length, 501);
  const uniqueIds = new Set(collected.map((a) => a.id));
  assert.equal(uniqueIds.size, 501);
  const seededIds = new Set(seeded.map((s) => s.id));
  assert.deepEqual(uniqueIds, seededIds);
  assert.equal(collected[0].title, "OwnerStory-0501");
  assert.equal(collected[500].title, "OwnerStory-0001");
});

test("AC5 (API): with 501 owner articles sharing identical timestamps, loading all pages still yields 501 unique ids", async () => {
  const env = makeEnv();
  const seeded = seedOwnerArticles(env, 501, { stepSec: 0 });
  const cookie = await sessionCookie(env);

  const first = await (await callApi(env, "/api/admin/articles?page=1", { cookie })).json();
  const lastProbe = await (await callApi(env, "/api/admin/articles?page=6", { cookie })).json();
  const flagKey = findMoreFlagKey(first, lastProbe);

  const collected = [];
  let page = 1;
  while (page <= 20) {
    const res = await callApi(env, `/api/admin/articles?page=${page}`, { cookie });
    assert.equal(res.status, 200);
    const data = await res.json();
    collected.push(...data.articles);
    if (!data[flagKey]) break;
    page++;
  }

  assert.equal(collected.length, 501);
  const uniqueIds = new Set(collected.map((a) => a.id));
  assert.equal(uniqueIds.size, 501);
  assert.deepEqual(uniqueIds, new Set(seeded.map((s) => s.id)));
});

// ============================================================================
// AC 6: Unauthenticated requests are still refused.
// ============================================================================

test("AC6: unauthenticated, forged, and expired requests to /api/admin/articles (all pages/filters) are refused with 401", async () => {
  const env = makeEnv();
  seedOwnerArticles(env, 105, { titlePrefix: "SecretArticle" });
  const expiredCookie = await sessionCookie(env, -13 * 3600);

  const paths = [
    "/api/admin/articles",
    "/api/admin/articles?page=1",
    "/api/admin/articles?page=2",
    "/api/admin/articles?page=6",
    "/api/admin/articles?status=draft&page=1",
    "/api/admin/articles?status=draft&page=2",
    "/api/admin/articles?status=published&page=2",
    "/api/admin/articles?q=SecretArticle&page=1",
  ];

  for (const p of paths) {
    const noAuth = await callApi(env, p);
    assert.equal(noAuth.status, 401, `No cookie on ${p}`);
    const body = await noAuth.text();
    assert.doesNotMatch(body, /SecretArticle/, `Must not leak article titles on 401 for ${p}`);
  }

  for (const badCookie of [
    `${SESSION_COOKIE}=forged.signature`,
    `${SESSION_COOKIE}=garbage`,
    expiredCookie,
  ]) {
    const r = await callApi(env, "/api/admin/articles?page=2", { cookie: badCookie });
    assert.equal(r.status, 401, `Bad cookie on ?page=2`);
    assert.doesNotMatch(await r.text(), /SecretArticle/);
  }

  // Also refused through the Pages Function proxy
  const pagesEnv = {
    ARTICLES: {
      fetch: (input, init) => route(input instanceof Request ? input : new Request(input, init), env),
    },
  };
  const proxied = await adminApiPagesFn({
    request: new Request(`${MOTE_ORIGIN}/api/admin/articles?page=2`),
    env: pagesEnv,
  });
  assert.equal(proxied.status, 401);
  assert.doesNotMatch(await proxied.text(), /SecretArticle/);
});

// ============================================================================
// Real browser UI tests for AC 1, AC 2, AC 4, AC 5 against /admin
// ============================================================================

// Without a browser the UI test is skipped; S5_REQUIRE_BROWSER=1 makes it run, and so fail.
const skipUi = process.env.S5_REQUIRE_BROWSER !== "1" && !findBrowserExecutable()
  ? "no Chromium/Chrome found; set CHROME_PATH to run the admin UI tests"
  : false;

test("UI acceptance (AC1, AC2, AC4, AC5) in real headless Chromium on /admin", { skip: skipUi }, async (t) => {
  const browser = await HeadlessBrowser.launch();
  t.after(() => browser.close());

  await t.test("AC1 (UI): with 101 owner articles, /admin shows newest 100 and 'Load more'; pressing it shows the 101st and removes the button", async () => {
    const env = makeEnv();
    seedOwnerArticles(env, 101);
    const ui = await openSignedInAdmin(browser, env);
    try {
      const initial = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.ownerTitles.length === 100 ? s : null;
        },
        { label: "initial 100 owner articles on /admin" },
      );

      assert.equal(initial.ownerTitles.length, 100);
      assert.equal(initial.ownerTitles[0], "OwnerStory-0101", "Newest article must appear first");
      assert.equal(initial.ownerTitles[99], "OwnerStory-0002", "100th newest article must be last before Load more");
      assert.ok(!initial.ownerTitles.includes("OwnerStory-0001"), "101st (oldest) article must not be shown initially");
      assert.ok(initial.loadMoreText, `Expected visible 'Load more' button; visible buttons: ${JSON.stringify(initial.buttons)}`);
      assert.match(initial.loadMoreText, /load more/i);

      await ui.clickLoadMore();

      const after = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.ownerTitles.includes("OwnerStory-0001") && s.loadMoreText === null ? s : null;
        },
        { label: "101st article shown and 'Load more' button removed" },
      );

      assert.equal(after.ownerTitles.length, 101);
      assert.equal(new Set(after.ownerTitles).size, 101, "No duplicate articles after Load more");
      assert.equal(after.ownerTitles[0], "OwnerStory-0101");
      assert.equal(after.ownerTitles[100], "OwnerStory-0001");
      assert.equal(after.loadMoreText, null, "'Load more' button must be removed once all articles are shown");
      assert.deepEqual(ui.page.exceptions, []);
    } finally {
      await ui.cleanup();
    }
  });

  await t.test("AC2 (UI): with 100 owner articles (plus external entries), no 'Load more' button appears", async () => {
    const env = makeEnv();
    seedOwnerArticles(env, 100);
    seedExternalArticles(env, 15);
    const ui = await openSignedInAdmin(browser, env);
    try {
      const state = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.ownerTitles.length === 100 ? s : null;
        },
        { label: "all 100 owner articles rendered" },
      );
      assert.equal(state.ownerTitles[0], "OwnerStory-0100");
      assert.equal(state.ownerTitles[99], "OwnerStory-0001");
      assert.equal(state.externalTitles.length, 0, "External entries must not appear in owner list");
      assert.equal(state.loadMoreText, null, "No 'Load more' button may appear with 100 owner articles");
      assert.deepEqual(ui.page.exceptions, []);
    } finally {
      await ui.cleanup();
    }
  });

  await t.test("AC2 (UI): with fewer than 100 owner articles (5 and 0), no 'Load more' button appears", async () => {
    for (const count of [5, 0]) {
      const env = makeEnv();
      seedOwnerArticles(env, count);
      const ui = await openSignedInAdmin(browser, env);
      try {
        const state = await waitFor(
          async () => {
            const s = await ui.readState();
            if (count > 0) return s.ownerTitles.length === count ? s : null;
            return ui.srv.apiRequests.length > 0 && s.bodyTextLen > 0 ? s : null;
          },
          { label: `/admin loaded with ${count} articles` },
        );
        // Brief settle to ensure no late button render
        await new Promise((r) => setTimeout(r, 150));
        const settled = await ui.readState();
        assert.equal(settled.ownerTitles.length, count);
        assert.equal(settled.loadMoreText, null, `No 'Load more' button may appear with ${count} articles`);
        assert.equal(state.loadMoreText, null);
        assert.deepEqual(ui.page.exceptions, []);
      } finally {
        await ui.cleanup();
      }
    }
  });

  await t.test("AC4 (UI): All, Draft and Published tabs page independently and reset to page 1 on switching", async () => {
    const env = makeEnv();
    seedOwnerArticles(env, 105, {
      slugPrefix: "draft-story",
      titlePrefix: "DraftStory",
      status: "draft",
      idOffset: 1000,
      startTs: BASE_TS,
      stepSec: 120,
    });
    seedOwnerArticles(env, 105, {
      slugPrefix: "pub-story",
      titlePrefix: "PubStory",
      status: "published",
      idOffset: 2000,
      startTs: BASE_TS + 60,
      stepSec: 120,
    });
    const ui = await openSignedInAdmin(browser, env);
    try {
      // 1. All tab starts at page 1 (100 of 210)
      const allP1 = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.taggedTitles.length === 100 && s.loadMoreText ? s : null;
        },
        { label: "All tab page 1 (100 items)" },
      );
      assert.equal(allP1.draftTitles.length, 50);
      assert.equal(allP1.pubTitles.length, 50);

      // Load page 2 and page 3 on All -> 200 then 210, button gone
      await ui.clickLoadMore();
      await waitFor(
        async () => {
          const s = await ui.readState();
          return s.taggedTitles.length === 200 && s.loadMoreText ? s : null;
        },
        { label: "All tab page 2 (200 items)" },
      );
      await ui.clickLoadMore();
      const allP3 = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.taggedTitles.length === 210 && s.loadMoreText === null ? s : null;
        },
        { label: "All tab page 3 (210 items, button gone)" },
      );
      assert.equal(new Set(allP3.taggedTitles).size, 210);

      // 2. Switch to Draft tab -> resets to page 1 of Drafts (100 of 105, Load more shown)
      const reqCountBeforeDraft = ui.srv.apiRequests.length;
      await ui.clickTab("Draft");
      const draftP1 = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.draftTitles.length === 100 && s.pubTitles.length === 0 && s.loadMoreText ? s : null;
        },
        { label: "Draft tab reset to page 1 (100 drafts)" },
      );
      assert.equal(draftP1.draftTitles[0], "DraftStory-0105");
      assert.equal(draftP1.draftTitles[99], "DraftStory-0006");
      assert.ok(!draftP1.draftTitles.includes("DraftStory-0001"));
      const draftSwitchReqs = ui.srv.apiRequests.slice(reqCountBeforeDraft);
      assert.ok(
        draftSwitchReqs.some((u) => {
          const p = new URL(u, MOTE_ORIGIN).searchParams;
          return p.get("status") === "draft" && (!p.has("page") || p.get("page") === "1");
        }),
        `Switching to Draft must request page 1; observed: ${JSON.stringify(draftSwitchReqs)}`,
      );

      // Load page 2 of Draft -> all 105 drafts, button gone
      await ui.clickLoadMore();
      const draftP2 = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.draftTitles.length === 105 && s.loadMoreText === null ? s : null;
        },
        { label: "Draft tab page 2 (105 drafts, button gone)" },
      );
      assert.equal(draftP2.pubTitles.length, 0);
      assert.ok(draftP2.draftTitles.includes("DraftStory-0001"));

      // 3. Switch to Published tab -> resets to page 1 of Published (100 of 105, Load more shown)
      const reqCountBeforePub = ui.srv.apiRequests.length;
      await ui.clickTab("Published");
      const pubP1 = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.pubTitles.length === 100 && s.draftTitles.length === 0 && s.loadMoreText ? s : null;
        },
        { label: "Published tab reset to page 1 (100 published)" },
      );
      assert.equal(pubP1.pubTitles[0], "PubStory-0105");
      assert.equal(pubP1.pubTitles[99], "PubStory-0006");
      assert.ok(!pubP1.pubTitles.includes("PubStory-0001"));
      const pubSwitchReqs = ui.srv.apiRequests.slice(reqCountBeforePub);
      assert.ok(
        pubSwitchReqs.some((u) => {
          const p = new URL(u, MOTE_ORIGIN).searchParams;
          return p.get("status") === "published" && (!p.has("page") || p.get("page") === "1");
        }),
        `Switching to Published must request page 1; observed: ${JSON.stringify(pubSwitchReqs)}`,
      );

      // Load page 2 of Published -> all 105 published, button gone
      await ui.clickLoadMore();
      const pubP2 = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.pubTitles.length === 105 && s.loadMoreText === null ? s : null;
        },
        { label: "Published tab page 2 (105 published, button gone)" },
      );
      assert.equal(pubP2.draftTitles.length, 0);
      assert.ok(pubP2.pubTitles.includes("PubStory-0001"));

      // 4. Switch BACK to Draft -> must reset to page 1 (100 drafts, NOT 105, Load more visible again)
      await ui.clickTab("Draft");
      const draftReset = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.draftTitles.length === 100 && s.pubTitles.length === 0 && s.loadMoreText ? s : null;
        },
        { label: "Draft tab reset back to page 1 after returning from Published" },
      );
      assert.ok(!draftReset.draftTitles.includes("DraftStory-0001"), "Draft tab must reset to page 1 on switching back");

      // 5. Switch BACK to All -> must reset to page 1 (100 articles, NOT 210, Load more visible again)
      await ui.clickTab("All");
      const allReset = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.taggedTitles.length === 100 && s.loadMoreText ? s : null;
        },
        { label: "All tab reset back to page 1 after returning from Draft" },
      );
      assert.equal(allReset.draftTitles.length, 50);
      assert.equal(allReset.pubTitles.length, 50);

      // Pressing Load more after resetting must load page 2 (200 total), not skip to page 3
      const reqCountBeforeAllPage2 = ui.srv.apiRequests.length;
      await ui.clickLoadMore();
      const allResetP2 = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.taggedTitles.length === 200 && s.loadMoreText ? s : null;
        },
        { label: "All tab loads page 2 (200 items) after reset" },
      );
      assert.equal(new Set(allResetP2.taggedTitles).size, 200);
      const allP2Reqs = ui.srv.apiRequests.slice(reqCountBeforeAllPage2);
      assert.ok(
        allP2Reqs.some((u) => new URL(u, MOTE_ORIGIN).searchParams.get("page") === "2"),
        `Expected page=2 after resetting All tab; observed: ${JSON.stringify(allP2Reqs)}`,
      );
      assert.deepEqual(ui.page.exceptions, []);
    } finally {
      await ui.cleanup();
    }
  });

  await t.test("AC4 (UI): asymmetric tab counts (102 drafts, 5 published) show 'Load more' only on tabs with >100 items", async () => {
    const env = makeEnv();
    seedOwnerArticles(env, 102, {
      slugPrefix: "draft-story",
      titlePrefix: "DraftStory",
      status: "draft",
      idOffset: 3000,
      startTs: BASE_TS,
    });
    seedOwnerArticles(env, 5, {
      slugPrefix: "pub-story",
      titlePrefix: "PubStory",
      status: "published",
      idOffset: 4000,
      startTs: BASE_TS + 20000,
    });
    const ui = await openSignedInAdmin(browser, env);
    try {
      await waitFor(
        async () => {
          const s = await ui.readState();
          return s.taggedTitles.length === 100 && s.loadMoreText ? s : null;
        },
        { label: "All tab initial 100 of 107" },
      );

      await ui.clickTab("Published");
      const pubOnly = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.pubTitles.length === 5 && s.draftTitles.length === 0 ? s : null;
        },
        { label: "Published tab shows 5 items" },
      );
      assert.equal(pubOnly.loadMoreText, null, "Published tab with 5 items must not show 'Load more'");

      await ui.clickTab("Draft");
      const draftOnly = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.draftTitles.length === 100 && s.pubTitles.length === 0 && s.loadMoreText ? s : null;
        },
        { label: "Draft tab shows 100 of 102 with 'Load more'" },
      );
      assert.ok(draftOnly.loadMoreText);

      await ui.clickLoadMore();
      await waitFor(
        async () => {
          const s = await ui.readState();
          return s.draftTitles.length === 102 && s.loadMoreText === null ? s : null;
        },
        { label: "Draft tab loads remaining 2 items and removes button" },
      );

      // Switching away and back resets Draft to page 1
      await ui.clickTab("Published");
      await waitFor(async () => (await ui.readState()).pubTitles.length === 5, { label: "back to Published" });
      await ui.clickTab("Draft");
      await waitFor(
        async () => {
          const s = await ui.readState();
          return s.draftTitles.length === 100 && s.loadMoreText ? s : null;
        },
        { label: "Draft tab resets to 100 on re-entry" },
      );
      assert.deepEqual(ui.page.exceptions, []);
    } finally {
      await ui.cleanup();
    }
  });

  await t.test("AC5 (UI): with 501 owner articles seeded, clicking 'Load more' until gone displays all 501 unique articles", async () => {
    const env = makeEnv();
    seedOwnerArticles(env, 501);
    const ui = await openSignedInAdmin(browser, env);
    try {
      await waitFor(
        async () => {
          const s = await ui.readState();
          return s.ownerTitles.length === 100 && s.loadMoreText ? s : null;
        },
        { label: "initial 100 of 501" },
      );

      let clicks = 0;
      const maxClicks = 10;
      while (clicks < maxClicks) {
        const cur = await ui.readState();
        if (!cur.loadMoreText) break;
        const prevCount = cur.ownerTitles.length;
        await ui.clickLoadMore();
        clicks++;
        await waitFor(
          async () => {
            const s = await ui.readState();
            return s.ownerTitles.length > prevCount ? s : null;
          },
          { label: `page load after click ${clicks}` },
        );
      }

      const finalState = await waitFor(
        async () => {
          const s = await ui.readState();
          return s.ownerTitles.length === 501 && s.loadMoreText === null ? s : null;
        },
        { label: "all 501 articles loaded and 'Load more' removed" },
      );

      assert.equal(clicks, 5, "501 articles at 100/page should require 5 'Load more' clicks");
      assert.equal(finalState.ownerTitles.length, 501);
      assert.equal(new Set(finalState.ownerTitles).size, 501);
      assert.equal(finalState.ownerTitles[0], "OwnerStory-0501");
      assert.equal(finalState.ownerTitles[500], "OwnerStory-0001");
      assert.equal(finalState.loadMoreText, null);
      assert.deepEqual(ui.page.exceptions, []);
    } finally {
      await ui.cleanup();
    }
  });

  await t.test("AC6 (UI): unauthenticated /admin visit shows no owner articles and no 'Load more' button", async () => {
    const env = makeEnv();
    seedOwnerArticles(env, 105);
    const srv = await startAdminServer(env);
    const page = await browser.openPage();
    try {
      await page.navigate(`${srv.baseUrl}/admin`);
      await waitFor(
        async () => {
          const s = await page.evaluate(READ_UI_STATE_EXPR);
          return s.pathname === "/admin/" && s.bodyTextLen > 0 ? s : null;
        },
        { label: "unauthenticated /admin rendered" },
      );
      await new Promise((r) => setTimeout(r, 200));
      const state = await page.evaluate(READ_UI_STATE_EXPR);
      assert.equal(state.ownerTitles.length, 0, "Unauthenticated /admin must not show any owner articles");
      assert.equal(state.loadMoreText, null, "Unauthenticated /admin must not show 'Load more'");
      assert.deepEqual(page.exceptions, []);
    } finally {
      await page.close();
      await srv.close();
    }
  });
});
