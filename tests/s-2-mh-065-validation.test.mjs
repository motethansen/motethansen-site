// S-2 / MH-065 independent validation tests derived from acceptance criteria and public interfaces only.
import test, { after, before, describe } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const INDEX_PATH = path.join(PUBLIC_DIR, "index.html");
const SNAPSHOT_PATH = path.join(ROOT, "tests", "snapshots", "home.motethansen.sha256");
const HOME_CARDS_TEST_PATH = path.join(ROOT, "tests", "home-cards.test.mjs");

const EXPECTED_NEW_CARDS = [
  {
    index: 6,
    tag: "AI PLATFORM",
    title: "n-swarm.com",
    description:
      "A platform with distributed agents, which is planned to be used in many scenarios. Currently the development is focusing on a SCRUM team with an orchestrator.",
    href: "https://n-swarm.com",
    linkLabel: "n-swarm.com",
  },
  {
    index: 7,
    tag: "FINANCE",
    title: "budgetcanvas.app",
    description: "A personalised budget finance platform, based on a simple excel template.",
    href: "https://budgetcanvas.app",
    linkLabel: "budgetcanvas.app",
  },
  {
    index: 8,
    tag: "FINTECH",
    title: "simagent.trade",
    description:
      "A trading simulator using AI agents to process real time data and simulate user selected portfolio and examples.",
    href: "https://simagent.trade",
    linkLabel: "simagent.trade",
  },
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".txt": "text/plain; charset=utf-8",
};

function decodeHtmlEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&mdash;/g, "\u2014")
    .replace(/&ndash;/g, "\u2013")
    .replace(/&rarr;/g, "\u2192")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)));
}

function normalizeText(str) {
  return decodeHtmlEntities(str.replace(/<[^>]+>/g, ""))
    .replace(/\s+/g, " ")
    .trim();
}

function parseAttributes(openTag) {
  const attrs = {};
  const attrRe = /([A-Za-z_:][-A-Za-z0-9_:.]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const withoutTagName = openTag.replace(/^<\s*[A-Za-z0-9-]+\s*/, "").replace(/\/?\s*>$/, "");
  for (const m of withoutTagName.matchAll(attrRe)) {
    attrs[m[1].toLowerCase()] = m[2] ?? m[3] ?? m[4] ?? "";
  }
  return attrs;
}

function hasClass(attrs, className) {
  return (attrs.class ?? "").split(/\s+/).includes(className);
}

function extractProjectsSection(html) {
  const match = html.match(/<section\b[^>]*\bid=(["'])projects\1[^>]*>[\s\S]*?<\/section>/i);
  assert.ok(match, 'public/index.html must contain a <section id="projects"> section');
  return match[0];
}

function extractBalancedElement(html, startIdx, tagName) {
  const openTagEnd = html.indexOf(">", startIdx);
  if (openTagEnd === -1) return null;
  const openTag = html.slice(startIdx, openTagEnd + 1);
  const tagTokenRe = new RegExp(`<(\\/)?${tagName}\\b[^>]*>`, "gi");
  tagTokenRe.lastIndex = openTagEnd + 1;
  let depth = 1;
  let m;
  while ((m = tagTokenRe.exec(html))) {
    const isClose = Boolean(m[1]);
    const isSelfClose = !isClose && /\/\s*>$/.test(m[0]);
    if (isSelfClose) continue;
    depth += isClose ? -1 : 1;
    if (depth === 0) {
      return {
        openTag,
        innerHtml: html.slice(openTagEnd + 1, m.index),
        endIdx: tagTokenRe.lastIndex,
      };
    }
  }
  return null;
}

function parseProjectCardsFromHtml(html) {
  const section = extractProjectsSection(html);
  const cards = [];
  const cardOpenRe = /<([a-z0-9-]+)\b([^>]*\bclass=(["'])[^"']*\bcard\b[^"']*\3[^>]*)>/gi;
  let cm;
  while ((cm = cardOpenRe.exec(section))) {
    const rootTag = cm[1].toLowerCase();
    const rootAttrs = parseAttributes(cm[0]);
    if (!hasClass(rootAttrs, "card")) continue;
    const balancedCard = extractBalancedElement(section, cm.index, rootTag);
    if (!balancedCard) continue;
    cardOpenRe.lastIndex = balancedCard.endIdx;
    const inner = balancedCard.innerHtml;

    const childElements = [];
    const childOpenRe = /<([a-z0-9-]+)\b([^>]*\bclass=(["'])[^"']*\bcard__[a-z]+\b[^"']*\3[^>]*)>/gi;
    let chm;
    while ((chm = childOpenRe.exec(inner))) {
      const tag = chm[1].toLowerCase();
      const attrs = parseAttributes(chm[0]);
      const cardClass = (attrs.class ?? "").split(/\s+/).find((c) => c.startsWith("card__"));
      const balancedChild = extractBalancedElement(inner, chm.index, tag);
      if (!balancedChild) continue;
      childOpenRe.lastIndex = balancedChild.endIdx;
      childElements.push({
        tag,
        attrs,
        cardClass,
        innerHtml: balancedChild.innerHtml,
        text: normalizeText(balancedChild.innerHtml),
      });
    }

    const byClass = Object.fromEntries(childElements.map((c) => [c.cardClass, c]));
    const linkEl = byClass.card__link;
    let arrowSpan = null;
    let linkLabel = "";
    if (linkEl) {
      const spanMatch = linkEl.innerHtml.match(/<span\b([^>]*)>([\s\S]*?)<\/span>/i);
      if (spanMatch) {
        arrowSpan = {
          attrs: parseAttributes(`<span${spanMatch[1]}>`),
          text: normalizeText(spanMatch[2]),
        };
        linkLabel = normalizeText(linkEl.innerHtml.replace(spanMatch[0], ""));
      } else {
        linkLabel = linkEl.text;
      }
    }

    cards.push({
      rootTag,
      rootAttrs,
      childElements,
      tag: byClass.card__tag?.text ?? "",
      title: byClass.card__title?.text ?? "",
      description: byClass.card__body?.text ?? "",
      linkLabel,
      arrowSpan,
    });
  }
  return cards;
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

  static async launch(exe) {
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

  async openPage({ width = 1280, height = 900 } = {}) {
    const { browserContextId } = await this.send("Target.createBrowserContext");
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    await this.send("Page.enable", {}, sessionId);
    await this.send("Network.enable", {}, sessionId);
    await this.send("Runtime.enable", {}, sessionId);
    // Block third-party challenge widgets so static page loads are deterministic and fast.
    await this.send(
      "Network.setBlockedURLs",
      { urls: ["*://challenges.cloudflare.com/*"] },
      sessionId,
    );

    const setViewport = async (w, h = 900) => {
      await this.send(
        "Emulation.setDeviceMetricsOverride",
        { width: w, height: h, deviceScaleFactor: 1, mobile: w <= 480 },
        sessionId,
      );
    };
    await setViewport(width, height);

    const navigateAndWait = async (url) => {
      const loaded = new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          this.eventHandlers.delete(onEvent);
          reject(new Error(`Timed out waiting for loadEventFired on ${url}`));
        }, 15000);
        const onEvent = (msg) => {
          if (msg.sessionId === sessionId && msg.method === "Page.loadEventFired") {
            clearTimeout(timer);
            this.eventHandlers.delete(onEvent);
            resolve();
          }
        };
        this.eventHandlers.add(onEvent);
      });
      await this.send("Page.navigate", { url }, sessionId);
      await loaded;
    };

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

    const captureScreenshot = async () => {
      const { data } = await this.send("Page.captureScreenshot", { format: "png" }, sessionId);
      return Buffer.from(data, "base64");
    };

    return {
      setViewport,
      navigateAndWait,
      evaluate,
      captureScreenshot,
      close: async () => {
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

async function startStaticPublicServer() {
  const server = http.createServer((req, res) => {
    const reqUrl = new URL(req.url || "/", "http://localhost");
    let relPath = decodeURIComponent(reqUrl.pathname).replace(/^\/+/, "");
    if (!relPath || relPath.endsWith("/")) relPath += "index.html";
    const fullPath = path.resolve(PUBLIC_DIR, relPath);
    if (!fullPath.startsWith(PUBLIC_DIR + path.sep) && fullPath !== PUBLIC_DIR) {
      res.writeHead(403, { "content-type": "text/plain" });
      res.end("Forbidden");
      return;
    }
    if (!existsSync(fullPath) || !statSync(fullPath).isFile()) {
      res.writeHead(404, { "content-type": "text/plain" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(fullPath).toLowerCase();
    res.writeHead(200, { "content-type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(readFileSync(fullPath));
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://localhost:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

// ---------------------------------------------------------------------------
// Static HTML, unit-test, and snapshot checks (AC 1-5, AC 8, AC 9)
// ---------------------------------------------------------------------------

test("S-2 (AC 1): public/index.html has nine project cards with the three new ones after the six existing ones using the same element structure and classes", () => {
  const html = readFileSync(INDEX_PATH, "utf8");
  const cards = parseProjectCardsFromHtml(html);

  assert.equal(cards.length, 9, `expected 9 project cards, found ${cards.length}`);

  const newTitles = EXPECTED_NEW_CARDS.map((c) => c.title);
  const existingCards = cards.slice(0, 6);
  const newCards = cards.slice(6);

  for (const existing of existingCards) {
    assert.ok(
      !newTitles.includes(existing.title),
      `existing card slot should not contain new card ${existing.title}`,
    );
  }
  assert.deepEqual(
    newCards.map((c) => c.title),
    newTitles,
    "three new cards must appear after the six existing ones in the specified order",
  );

  // Verify structural parity across all 9 cards relative to the existing cards.
  const structureOf = (c) => ({
    rootTag: c.rootTag,
    children: c.childElements.map((ch) => ({ tag: ch.tag, cardClass: ch.cardClass })),
    arrowAriaHidden: c.arrowSpan?.attrs["aria-hidden"] ?? null,
    arrowText: c.arrowSpan?.text ?? null,
  });

  const baseline = structureOf(existingCards[0]);
  assert.deepEqual(
    baseline.children.map((ch) => ch.cardClass),
    ["card__tag", "card__title", "card__body", "card__link"],
    "card must contain card__tag, card__title, card__body, and card__link in order",
  );
  assert.ok(baseline.arrowText && baseline.arrowText.length > 0, "card__link must contain an arrow span");

  for (let i = 0; i < cards.length; i++) {
    assert.deepEqual(
      structureOf(cards[i]),
      baseline,
      `card #${i + 1} (${cards[i].title}) structure must match the existing card structure`,
    );
  }
});

for (const [idx, expected] of EXPECTED_NEW_CARDS.entries()) {
  const acNum = idx + 2;
  test(`S-2 (AC ${acNum}): new card ${idx + 1} (${expected.title}) has exact tag, title, description, href, and visible link text`, () => {
    const html = readFileSync(INDEX_PATH, "utf8");
    const cards = parseProjectCardsFromHtml(html);
    assert.equal(cards.length, 9, "expected 9 project cards");

    const card = cards[expected.index];
    assert.equal(card.tag, expected.tag, `card ${idx + 1} tag`);
    assert.equal(card.title, expected.title, `card ${idx + 1} title`);
    assert.equal(card.description, expected.description, `card ${idx + 1} description`);
    assert.equal(card.rootAttrs.href, expected.href, `card ${idx + 1} href`);
    assert.equal(card.linkLabel, expected.linkLabel, `card ${idx + 1} visible link text`);
  });
}

test('S-2 (AC 5): each of the three new cards has target="_blank" and rel="noopener"', () => {
  const html = readFileSync(INDEX_PATH, "utf8");
  const cards = parseProjectCardsFromHtml(html);
  assert.equal(cards.length, 9, "expected 9 project cards");

  for (const expected of EXPECTED_NEW_CARDS) {
    const card = cards[expected.index];
    assert.equal(card.title, expected.title);
    assert.equal(card.rootAttrs.target, "_blank", `${expected.title} target attribute`);
    assert.equal(card.rootAttrs.rel, "noopener", `${expected.title} rel attribute`);
  }
});

test('S-2 (AC 8): tests/home-cards.test.mjs checks the three new links with rel="noopener" and checks the two old addresses are absent from public/', () => {
  assert.ok(existsSync(HOME_CARDS_TEST_PATH), "tests/home-cards.test.mjs must exist");
  const src = readFileSync(HOME_CARDS_TEST_PATH, "utf8");

  for (const domain of ["n-swarm.com", "budgetcanvas.app", "simagent.trade"]) {
    assert.ok(src.includes(domain), `tests/home-cards.test.mjs must check ${domain}`);
  }
  assert.ok(src.includes('rel="noopener"'), 'tests/home-cards.test.mjs must check rel="noopener"');
  for (const oldAddr of ["winedragons.asia", "academictool.vizneo.com"]) {
    assert.ok(src.includes(oldAddr), `tests/home-cards.test.mjs must check absence of ${oldAddr}`);
  }

  // Execute tests/home-cards.test.mjs itself in a clean env (outside parent test context) and confirm it passes.
  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  const out = execFileSync(process.execPath, ["--test", "--test-reporter=tap", HOME_CARDS_TEST_PATH], {
    cwd: ROOT,
    env: childEnv,
    encoding: "utf8",
  });
  assert.match(out, /^# fail 0$/m, `tests/home-cards.test.mjs must pass with 0 failures:\n${out}`);
  assert.match(out, /^# pass [1-9]\d*$/m, `tests/home-cards.test.mjs must run passing tests:\n${out}`);
});

test("S-2 (AC 9): tests/snapshots/home.motethansen.sha256 matches the SHA-256 of public/index.html", () => {
  assert.ok(existsSync(SNAPSHOT_PATH), "tests/snapshots/home.motethansen.sha256 must exist");
  const recorded = readFileSync(SNAPSHOT_PATH, "utf8").trim();
  assert.match(recorded, /^[0-9a-f]{64}$/, "snapshot must contain a 64-character hex SHA-256 digest");
  const actual = createHash("sha256").update(readFileSync(INDEX_PATH)).digest("hex");
  assert.equal(actual, recorded, "SHA-256 of public/index.html must match tests/snapshots/home.motethansen.sha256");
});

// ---------------------------------------------------------------------------
// Browser layout & visual checks (AC 6, AC 7)
// ---------------------------------------------------------------------------

const BROWSER_EXE = findBrowserExecutable();

describe("S-2 browser layout and rendering validation (AC 6, AC 7)", {
  skip: !BROWSER_EXE && "Chromium executable not found",
}, () => {
  let server;
  let browser;

  before(async () => {
    server = await startStaticPublicServer();
    browser = await HeadlessBrowser.launch(BROWSER_EXE);
  });

  after(async () => {
    if (browser) await browser.close();
    if (server) await server.close();
  });

  async function measureAtWidth(width) {
    const page = await browser.openPage({ width, height: 900 });
    try {
      await page.navigateAndWait(`${server.baseUrl}/`);
      // Wait for fonts (if any) and one layout frame to settle.
      await page.evaluate(`(async () => {
        if (document.fonts && document.fonts.ready) {
          await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 2000))]);
        }
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      })()`);

      const metrics = await page.evaluate(`(() => {
        const innerWidth = window.innerWidth;
        const docScrollWidth = document.documentElement.scrollWidth;
        const bodyScrollWidth = document.body.scrollWidth;
        const cards = [...document.querySelectorAll('#projects .card')];

        const cardMetrics = cards.map((card, index) => {
          const rect = card.getBoundingClientRect();
          const title = (card.querySelector('.card__title')?.textContent || '').trim();
          const href = card.getAttribute('href') || '';
          const linkEl = card.querySelector('.card__link');

          // Check every non-whitespace text node inside the card via Range bounding rects.
          const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
          const textOverflows = [];
          let node;
          while ((node = walker.nextNode())) {
            if (!node.nodeValue || !node.nodeValue.trim()) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const r of range.getClientRects()) {
              if (r.width === 0 && r.height === 0) continue;
              if (
                r.left < rect.left - 1 ||
                r.right > rect.right + 1 ||
                r.top < rect.top - 1 ||
                r.bottom > rect.bottom + 1
              ) {
                textOverflows.push({
                  text: node.nodeValue.trim().slice(0, 80),
                  rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom },
                  cardRect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
                });
              }
            }
          }

          // Check every element with a rendered box for horizontal/vertical clipping or overflow.
          const elemOverflows = [];
          for (const el of card.querySelectorAll('*')) {
            if (el.getClientRects().length === 0) continue;
            const er = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            const clipsX = cs.overflowX === 'hidden' || cs.overflowX === 'clip';
            const clipsY = cs.overflowY === 'hidden' || cs.overflowY === 'clip';
            if (
              er.left < rect.left - 1 ||
              er.right > rect.right + 1 ||
              er.top < rect.top - 1 ||
              er.bottom > rect.bottom + 1 ||
              (clipsX && el.scrollWidth > el.clientWidth + 1) ||
              (clipsY && el.scrollHeight > el.clientHeight + 1)
            ) {
              elemOverflows.push({
                tag: el.tagName.toLowerCase(),
                cls: el.className,
                scrollWidth: el.scrollWidth,
                clientWidth: el.clientWidth,
                rect: { left: er.left, right: er.right, top: er.top, bottom: er.bottom },
                cardRect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom },
              });
            }
          }

          const linkOverflow = linkEl
            ? {
                scrollWidth: linkEl.scrollWidth,
                clientWidth: linkEl.clientWidth,
                rightExceedsCard: linkEl.getBoundingClientRect().right > rect.right + 1,
                leftExceedsCard: linkEl.getBoundingClientRect().left < rect.left - 1,
              }
            : null;

          return {
            index,
            title,
            href,
            rect: { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, width: rect.width, height: rect.height },
            scrollWidth: card.scrollWidth,
            clientWidth: card.clientWidth,
            scrollHeight: card.scrollHeight,
            clientHeight: card.clientHeight,
            textOverflows,
            elemOverflows,
            linkOverflow,
          };
        });

        return { innerWidth, docScrollWidth, bodyScrollWidth, cards: cardMetrics };
      })()`);

      const screenshot = await page.captureScreenshot();
      return { metrics, screenshot };
    } finally {
      await page.close();
    }
  }

  test("S-2 (AC 6): above 880px wide (881px and 1280px) the project cards form three rows of three", async () => {
    for (const width of [881, 1280]) {
      const { metrics } = await measureAtWidth(width);
      assert.equal(metrics.cards.length, 9, `width ${width}: expected 9 project cards`);

      // Group cards into rows by top coordinate (within 2px tolerance).
      const rows = [];
      for (const card of metrics.cards) {
        const existingRow = rows.find((row) => Math.abs(row[0].rect.top - card.rect.top) <= 2);
        if (existingRow) existingRow.push(card);
        else rows.push([card]);
      }

      assert.deepEqual(
        rows.map((r) => r.length),
        [3, 3, 3],
        `width ${width}: expected 3 rows of 3 cards, got row counts ${JSON.stringify(rows.map((r) => r.length))}`,
      );

      // Verify left-to-right ordering in each row and non-overlapping vertical stacking across rows.
      for (let r = 0; r < rows.length; r++) {
        for (let c = 0; c < 3; c++) {
          assert.equal(
            rows[r][c].index,
            r * 3 + c,
            `width ${width}: row ${r} col ${c} should hold card index ${r * 3 + c}`,
          );
          if (c > 0) {
            assert.ok(
              rows[r][c - 1].rect.right <= rows[r][c].rect.left + 1,
              `width ${width}: row ${r} cards ${c - 1} and ${c} must not overlap horizontally`,
            );
          }
          if (r > 0) {
            assert.ok(
              Math.abs(rows[r][c].rect.left - rows[0][c].rect.left) <= 2,
              `width ${width}: col ${c} left alignment mismatch between row 0 and row ${r}`,
            );
            assert.ok(
              Math.abs(rows[r][c].rect.width - rows[0][c].rect.width) <= 2,
              `width ${width}: col ${c} width mismatch between row 0 and row ${r}`,
            );
          }
        }
        if (r > 0) {
          const prevMaxBottom = Math.max(...rows[r - 1].map((c) => c.rect.bottom));
          const currMinTop = Math.min(...rows[r].map((c) => c.rect.top));
          assert.ok(
            prevMaxBottom <= currMinTop + 1,
            `width ${width}: row ${r - 1} overlaps row ${r} vertically`,
          );
        }
      }
    }
  });

  test("S-2 (AC 6): at 880px and below (360px, 800px, and 880px) the project cards form one column", async () => {
    for (const width of [360, 800, 880]) {
      const { metrics } = await measureAtWidth(width);
      assert.equal(metrics.cards.length, 9, `width ${width}: expected 9 project cards`);

      const firstLeft = metrics.cards[0].rect.left;
      const firstWidth = metrics.cards[0].rect.width;
      for (let i = 0; i < metrics.cards.length; i++) {
        const card = metrics.cards[i];
        assert.ok(
          Math.abs(card.rect.left - firstLeft) <= 2,
          `width ${width}: card ${i} left (${card.rect.left}) must align with column left (${firstLeft})`,
        );
        assert.ok(
          Math.abs(card.rect.width - firstWidth) <= 2,
          `width ${width}: card ${i} width (${card.rect.width}) must match column width (${firstWidth})`,
        );
        if (i > 0) {
          const prev = metrics.cards[i - 1];
          assert.ok(
            card.rect.top >= prev.rect.bottom - 1,
            `width ${width}: card ${i} top (${card.rect.top}) must sit below card ${i - 1} bottom (${prev.rect.bottom})`,
          );
        }
      }
    }
  });

  test("S-2 (AC 7): at 360px, 800px, 881px, and 1280px screenshots render with no clipped or overflowing card text including the long github.com link", async () => {
    for (const width of [360, 800, 881, 1280]) {
      const { metrics, screenshot } = await measureAtWidth(width);
      assert.ok(screenshot.length > 1000, `width ${width}: screenshot PNG should be non-empty`);
      assert.equal(metrics.cards.length, 9, `width ${width}: expected 9 project cards`);

      const githubCards = metrics.cards.filter((c) => c.index < 6 && c.href.includes("github.com"));
      assert.ok(githubCards.length >= 1, `width ${width}: expected an existing card with a github.com link`);

      for (const card of metrics.cards) {
        assert.ok(
          card.rect.left >= -1 && card.rect.right <= metrics.innerWidth + 1,
          `width ${width}: card "${card.title}" [${card.rect.left}, ${card.rect.right}] exceeds viewport [0, ${metrics.innerWidth}]`,
        );
        assert.ok(
          card.scrollWidth <= card.clientWidth + 1,
          `width ${width}: card "${card.title}" clips horizontally (scrollWidth=${card.scrollWidth}, clientWidth=${card.clientWidth})`,
        );
        assert.ok(
          card.scrollHeight <= card.clientHeight + 1,
          `width ${width}: card "${card.title}" clips vertically (scrollHeight=${card.scrollHeight}, clientHeight=${card.clientHeight})`,
        );
        assert.deepEqual(
          card.textOverflows,
          [],
          `width ${width}: card "${card.title}" has overflowing/clipped text nodes: ${JSON.stringify(card.textOverflows)}`,
        );
        assert.deepEqual(
          card.elemOverflows,
          [],
          `width ${width}: card "${card.title}" has overflowing/clipped elements: ${JSON.stringify(card.elemOverflows)}`,
        );
        assert.ok(card.linkOverflow, `width ${width}: card "${card.title}" missing .card__link`);
        assert.equal(
          card.linkOverflow.rightExceedsCard,
          false,
          `width ${width}: card "${card.title}" link overflows right edge`,
        );
        assert.equal(
          card.linkOverflow.leftExceedsCard,
          false,
          `width ${width}: card "${card.title}" link overflows left edge`,
        );
      }
    }
  });

  test("S-2 (AC 7): at 360px, 800px, 881px, and 1280px the page has no horizontal scroll", async () => {
    const failures = [];
    for (const width of [360, 800, 881, 1280]) {
      const { metrics } = await measureAtWidth(width);
      const maxScroll = Math.max(metrics.docScrollWidth, metrics.bodyScrollWidth);
      if (maxScroll > metrics.innerWidth) {
        failures.push(
          `width ${width}px: scrollWidth=${maxScroll} > innerWidth=${metrics.innerWidth}`,
        );
      }
    }
    assert.deepEqual(failures, [], `Horizontal scroll detected:\n  ${failures.join("\n  ")}`);
  });
});
