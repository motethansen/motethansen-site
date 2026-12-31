// Independent acceptance tests for story S-2 (MH-065):
// Add the n-swarm.com, budgetcanvas.app and simagent.trade project cards.
// Written strictly from the acceptance criteria and public interfaces.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(REPO_ROOT, "public");
const INDEX_HTML_PATH = path.join(PUBLIC_DIR, "index.html");
const SNAPSHOT_PATH = path.join(REPO_ROOT, "tests", "snapshots", "home.motethansen.sha256");
const HOME_CARDS_TEST_PATH = path.join(REPO_ROOT, "tests", "home-cards.test.mjs");

const EXPECTED_NEW_CARDS = [
  {
    tag: "AI PLATFORM",
    title: "n-swarm.com",
    description:
      "A platform with distributed agents, which is planned to be used in many scenarios. Currently the development is focusing on a SCRUM team with an orchestrator.",
    href: "https://n-swarm.com",
    linkText: "n-swarm.com",
  },
  {
    tag: "FINANCE",
    title: "budgetcanvas.app",
    description: "A personalised budget finance platform, based on a simple excel template.",
    href: "https://budgetcanvas.app",
    linkText: "budgetcanvas.app",
  },
  {
    tag: "FINTECH",
    title: "simagent.trade",
    description:
      "A trading simulator using AI agents to process real time data and simulate user selected portfolio and examples.",
    href: "https://simagent.trade",
    linkText: "simagent.trade",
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
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

function decodeEntities(str) {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&rarr;/g, "\u2192")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#([0-9]+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)));
}

function normalizeText(htmlFragment) {
  return decodeEntities(htmlFragment.replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function parseAttributes(attrString) {
  const attrs = {};
  const re = /([a-zA-Z0-9:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    const name = m[1].toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[name] = decodeEntities(val);
  }
  return attrs;
}

function hasClass(attrMap, className) {
  return (attrMap.class || "").split(/\s+/).includes(className);
}

function extractProjectsSection(html) {
  const match = html.match(/<section\b[^>]*\bid=["']projects["'][^>]*>([\s\S]*?)<\/section>/i);
  assert.ok(match, 'public/index.html should contain a <section id="projects"> section');
  return match[1];
}

function parseChildElement(cardInner, className) {
  const openRe = new RegExp(
    `<([a-zA-Z0-9-]+)\\b([^>]*\\bclass=["'][^"']*\\b${className}\\b[^"']*["'][^>]*)>`,
    "i",
  );
  const m = cardInner.match(openRe);
  if (!m) return null;
  const tag = m[1].toLowerCase();
  const contentStart = m.index + m[0].length;
  const tagTokenRe = new RegExp(`<(\\/?)${tag}\\b[^>]*>`, "gi");
  tagTokenRe.lastIndex = contentStart;
  let depth = 1;
  let tok;
  while ((tok = tagTokenRe.exec(cardInner)) !== null) {
    if (tok[1] === "/") {
      depth--;
      if (depth === 0) {
        return {
          tag,
          attrs: parseAttributes(m[2]),
          inner: cardInner.slice(contentStart, tok.index),
          index: m.index,
        };
      }
    } else if (!tok[0].endsWith("/>")) {
      depth++;
    }
  }
  return null;
}

function parseProjectCards(html) {
  const section = extractProjectsSection(html);
  // Match top-level anchor elements inside #projects that carry the `card` class.
  const cards = [];
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(section)) !== null) {
    const attrs = parseAttributes(m[1]);
    if (!hasClass(attrs, "card")) continue;
    const inner = m[2];
    const tagEl = parseChildElement(inner, "card__tag");
    const titleEl = parseChildElement(inner, "card__title");
    const bodyEl = parseChildElement(inner, "card__body");
    const linkEl = parseChildElement(inner, "card__link");

    let arrowSpan = null;
    let linkLabel = null;
    if (linkEl) {
      const spanMatch = linkEl.inner.match(/<span\b([^>]*)>([\s\S]*?)<\/span>/i);
      if (spanMatch) {
        arrowSpan = {
          attrs: parseAttributes(spanMatch[1]),
          text: normalizeText(spanMatch[2]),
        };
        const withoutSpan =
          linkEl.inner.slice(0, spanMatch.index) +
          linkEl.inner.slice(spanMatch.index + spanMatch[0].length);
        linkLabel = normalizeText(withoutSpan);
      } else {
        linkLabel = normalizeText(linkEl.inner);
      }
    }

    cards.push({
      tag: "a",
      attrs,
      inner,
      tagEl,
      titleEl,
      bodyEl,
      linkEl,
      arrowSpan,
      tagText: tagEl ? normalizeText(tagEl.inner) : null,
      titleText: titleEl ? normalizeText(titleEl.inner) : null,
      bodyText: bodyEl ? normalizeText(bodyEl.inner) : null,
      linkLabel,
    });
  }
  return cards;
}

// ============================================================================
// Static HTML, test-file, and snapshot acceptance tests (AC1-AC5, AC8, AC9)
// ============================================================================

test("AC1: public/index.html has 9 project cards, with the 3 new ones after the 6 existing ones using the same structure and classes", () => {
  const html = readFileSync(INDEX_HTML_PATH, "utf8");
  const cards = parseProjectCards(html);

  assert.equal(cards.length, 9, `Expected 9 project cards in #projects, found ${cards.length}`);

  const newTitles = new Set(EXPECTED_NEW_CARDS.map((c) => c.title));
  const existingCards = cards.slice(0, 6);
  const addedCards = cards.slice(6, 9);

  for (const existing of existingCards) {
    assert.ok(
      !newTitles.has(existing.titleText),
      `New card "${existing.titleText}" must come after the 6 existing cards`,
    );
  }

  assert.deepEqual(
    addedCards.map((c) => c.titleText),
    EXPECTED_NEW_CARDS.map((c) => c.title),
    "The 3 new cards must appear after the 6 existing ones in the specified order",
  );

  const structuralSignature = (card) => {
    assert.ok(card.tagEl, `Card "${card.titleText}" missing .card__tag`);
    assert.ok(card.titleEl, `Card "${card.titleText}" missing .card__title`);
    assert.ok(card.bodyEl, `Card "${card.titleText}" missing .card__body`);
    assert.ok(card.linkEl, `Card "${card.titleText}" missing .card__link`);
    assert.ok(card.arrowSpan, `Card "${card.titleText}" missing arrow <span> inside .card__link`);
    assert.ok(
      card.tagEl.index < card.titleEl.index &&
        card.titleEl.index < card.bodyEl.index &&
        card.bodyEl.index < card.linkEl.index,
      `Card "${card.titleText}" child elements must appear in order: card__tag, card__title, card__body, card__link`,
    );
    return {
      outerTag: card.tag,
      outerClass: card.attrs.class,
      tagEl: `${card.tagEl.tag}.${card.tagEl.attrs.class}`,
      titleEl: `${card.titleEl.tag}.${card.titleEl.attrs.class}`,
      bodyEl: `${card.bodyEl.tag}.${card.bodyEl.attrs.class}`,
      linkEl: `${card.linkEl.tag}.${card.linkEl.attrs.class}`,
      arrowAriaHidden: card.arrowSpan.attrs["aria-hidden"] ?? null,
      arrowText: card.arrowSpan.text,
    };
  };

  const baselineSig = structuralSignature(existingCards[0]);
  for (let i = 1; i < existingCards.length; i++) {
    assert.deepEqual(
      structuralSignature(existingCards[i]),
      baselineSig,
      `Existing card #${i + 1} (${existingCards[i].titleText}) structure baseline check`,
    );
  }

  for (let i = 0; i < addedCards.length; i++) {
    assert.deepEqual(
      structuralSignature(addedCards[i]),
      baselineSig,
      `New card #${i + 1} (${addedCards[i].titleText}) must use the same element structure and classes as existing cards`,
    );
  }
});

test("AC2: first new card (n-swarm.com) has exact tag, title, description, link href and display text", () => {
  const html = readFileSync(INDEX_HTML_PATH, "utf8");
  const cards = parseProjectCards(html);
  assert.ok(cards.length >= 7, "Expected at least 7 cards");
  const card = cards[6];
  const expected = EXPECTED_NEW_CARDS[0];

  assert.equal(card.tagText, expected.tag);
  assert.equal(card.titleText, expected.title);
  assert.equal(card.bodyText, expected.description);
  assert.equal(card.attrs.href, expected.href);
  assert.equal(card.linkLabel, expected.linkText);
});

test("AC3: second new card (budgetcanvas.app) has exact tag, title, description, link href and display text", () => {
  const html = readFileSync(INDEX_HTML_PATH, "utf8");
  const cards = parseProjectCards(html);
  assert.ok(cards.length >= 8, "Expected at least 8 cards");
  const card = cards[7];
  const expected = EXPECTED_NEW_CARDS[1];

  assert.equal(card.tagText, expected.tag);
  assert.equal(card.titleText, expected.title);
  assert.equal(card.bodyText, expected.description);
  assert.equal(card.attrs.href, expected.href);
  assert.equal(card.linkLabel, expected.linkText);
});

test("AC4: third new card (simagent.trade) has exact tag, title, description, link href and display text", () => {
  const html = readFileSync(INDEX_HTML_PATH, "utf8");
  const cards = parseProjectCards(html);
  assert.ok(cards.length >= 9, "Expected at least 9 cards");
  const card = cards[8];
  const expected = EXPECTED_NEW_CARDS[2];

  assert.equal(card.tagText, expected.tag);
  assert.equal(card.titleText, expected.title);
  assert.equal(card.bodyText, expected.description);
  assert.equal(card.attrs.href, expected.href);
  assert.equal(card.linkLabel, expected.linkText);
});

test('AC5: each new card has target="_blank" and rel="noopener"', () => {
  const html = readFileSync(INDEX_HTML_PATH, "utf8");
  const cards = parseProjectCards(html);
  assert.equal(cards.length, 9);

  for (let i = 0; i < EXPECTED_NEW_CARDS.length; i++) {
    const card = cards[6 + i];
    const title = EXPECTED_NEW_CARDS[i].title;
    assert.equal(card.attrs.target, "_blank", `${title} must have target="_blank"`);
    assert.equal(card.attrs.rel, "noopener", `${title} must have rel="noopener"`);
  }
});

test('AC8: tests/home-cards.test.mjs checks the three new links with rel="noopener" and keeps checking the two old addresses are absent from public/', () => {
  const src = readFileSync(HOME_CARDS_TEST_PATH, "utf8");

  for (const domain of ["n-swarm.com", "budgetcanvas.app", "simagent.trade"]) {
    assert.ok(src.includes(domain), `tests/home-cards.test.mjs must check ${domain}`);
  }
  assert.ok(src.includes('rel="noopener"'), 'tests/home-cards.test.mjs must check rel="noopener"');
  assert.ok(src.includes("winedragons.asia"), "tests/home-cards.test.mjs must still check winedragons.asia");
  assert.ok(
    src.includes("academictool.vizneo.com"),
    "tests/home-cards.test.mjs must still check academictool.vizneo.com",
  );
  assert.match(src, /public\//i, "tests/home-cards.test.mjs must scan public/");
});

test("AC9: tests/snapshots/home.motethansen.sha256 matches public/index.html", () => {
  const snapshot = readFileSync(SNAPSHOT_PATH, "utf8").trim();
  assert.match(snapshot, /^[0-9a-f]{64}$/, "Snapshot file should contain a 64-char hex sha256 digest");
  const actual = createHash("sha256").update(readFileSync(INDEX_HTML_PATH)).digest("hex");
  assert.equal(actual, snapshot, "public/index.html sha256 must match tests/snapshots/home.motethansen.sha256");
});

// ============================================================================
// Real browser layout tests (AC6 and AC7) in headless Chromium
// ============================================================================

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
    assert.ok(exe, "Could not locate Chromium / chrome-headless-shell executable");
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
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = (err) => {
        clearTimeout(timer);
        reject(err);
      };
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
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      this.ws.send(JSON.stringify(payload));
    });
  }

  async openPage() {
    const { browserContextId } = await this.send("Target.createBrowserContext");
    const { targetId } = await this.send("Target.createTarget", { url: "about:blank", browserContextId });
    const { sessionId } = await this.send("Target.attachToTarget", { targetId, flatten: true });
    await this.send("Page.enable", {}, sessionId);
    await this.send("Network.enable", {}, sessionId);
    await this.send("Runtime.enable", {}, sessionId);
    await this.send(
      "Network.setBlockedURLs",
      { urls: ["*challenges.cloudflare.com*", "*pub.orcid.org*"] },
      sessionId,
    );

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

    const loadAtWidth = async (url, width, height = 1000) => {
      await this.send(
        "Emulation.setDeviceMetricsOverride",
        { width, height, deviceScaleFactor: 1, mobile: false },
        sessionId,
      );
      const loadDone = new Promise((resolve) => {
        const timer = setTimeout(() => {
          this.eventHandlers.delete(onLoad);
          resolve();
        }, 8000);
        const onLoad = (msg) => {
          if (msg.sessionId === sessionId && msg.method === "Page.loadEventFired") {
            clearTimeout(timer);
            this.eventHandlers.delete(onLoad);
            resolve();
          }
        };
        this.eventHandlers.add(onLoad);
      });
      await this.send("Page.navigate", { url }, sessionId);
      await loadDone;
      await evaluate(`(async () => {
        if (document.fonts && document.fonts.ready) {
          await Promise.race([document.fonts.ready, new Promise(r => setTimeout(r, 2000))]);
        }
        await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
      })()`);
    };

    return {
      sessionId,
      loadAtWidth,
      evaluate,
      close: async () => {
        await this.send("Target.disposeBrowserContext", { browserContextId }).catch(() => {});
      },
    };
  }

  async close() {
    try {
      this.ws.close();
    } catch {}
    if (!this.proc.killed) {
      this.proc.kill("SIGKILL");
      await new Promise((resolve) => this.proc.once("exit", resolve));
    }
  }
}

async function startPublicServer() {
  const server = http.createServer((req, res) => {
    const u = new URL(req.url || "/", "http://localhost");
    let rel = decodeURIComponent(u.pathname).replace(/^\/+/, "");
    if (!rel || rel.endsWith("/")) rel += "index.html";
    const full = path.resolve(PUBLIC_DIR, rel);
    if (!full.startsWith(PUBLIC_DIR + path.sep) || !existsSync(full)) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("Not found");
      return;
    }
    const ext = path.extname(full).toLowerCase();
    res.writeHead(200, { "content-type": MIME_TYPES[ext] || "application/octet-stream" });
    res.end(readFileSync(full));
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address();
  return {
    baseUrl: `http://localhost:${port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

function groupIntoRows(rects, tolerance = 4) {
  const sorted = [...rects].sort((a, b) => (Math.abs(a.top - b.top) <= tolerance ? a.left - b.left : a.top - b.top));
  const rows = [];
  for (const r of sorted) {
    const lastRow = rows[rows.length - 1];
    if (lastRow && Math.abs(lastRow[0].top - r.top) <= tolerance) {
      lastRow.push(r);
    } else {
      rows.push([r]);
    }
  }
  return rows;
}

const skipBrowser =
  process.env.S2_REQUIRE_BROWSER !== "1" && !findBrowserExecutable()
    ? "no Chromium/Chrome found; set CHROME_PATH to run layout tests"
    : false;

test("AC6 & AC7 (browser): home page project grid layout, card text clipping, and horizontal scroll", { skip: skipBrowser }, async (t) => {
  const srv = await startPublicServer();
  const browser = await HeadlessBrowser.launch();
  t.after(async () => {
    await browser.close();
    await srv.close();
  });

  const measureAt = async (width) => {
    const page = await browser.openPage();
    try {
      await page.loadAtWidth(`${srv.baseUrl}/`, width);
      return await page.evaluate(`(() => {
        const cards = [...document.querySelectorAll('#projects .card')];
        const cardData = cards.map((card, idx) => {
          const r = card.getBoundingClientRect();
          const title = card.querySelector('.card__title')?.textContent?.trim() || '';
          const href = card.getAttribute('href') || '';
          const parts = ['.card__tag', '.card__title', '.card__body', '.card__link'].map((sel) => {
            const el = card.querySelector(sel);
            if (!el) return { sel, missing: true };
            const er = el.getBoundingClientRect();
            const cs = getComputedStyle(el);
            // Measure rendered text ranges so inline spans also detect horizontal overflow.
            const range = document.createRange();
            range.selectNodeContents(el);
            const tr = range.getBoundingClientRect();
            return {
              sel,
              missing: false,
              text: el.textContent.trim(),
              left: er.left,
              right: er.right,
              top: er.top,
              bottom: er.bottom,
              textLeft: tr.left,
              textRight: tr.right,
              clientWidth: el.clientWidth,
              scrollWidth: el.scrollWidth,
              clientHeight: el.clientHeight,
              scrollHeight: el.scrollHeight,
              overflowX: cs.overflowX,
              overflowY: cs.overflowY,
            };
          });
          return {
            idx,
            title,
            href,
            left: r.left,
            right: r.right,
            top: r.top,
            bottom: r.bottom,
            width: r.width,
            height: r.height,
            clientWidth: card.clientWidth,
            scrollWidth: card.scrollWidth,
            clientHeight: card.clientHeight,
            scrollHeight: card.scrollHeight,
            parts,
          };
        });

        const vw = window.innerWidth;
        const culprits = [];
        for (const el of document.querySelectorAll('body *')) {
          const r = el.getBoundingClientRect();
          if (r.width > 0 && r.right > vw + 1) {
            culprits.push({
              tag: el.tagName.toLowerCase(),
              id: el.id || null,
              cls: typeof el.className === 'string' ? el.className : '',
              right: Math.round(r.right * 10) / 10,
              section: el.closest('section, header, footer, main')?.id || el.closest('section, header, footer, main')?.tagName.toLowerCase() || null,
            });
          }
        }

        return {
          innerWidth: vw,
          docScrollWidth: document.documentElement.scrollWidth,
          bodyScrollWidth: document.body.scrollWidth,
          cardData,
          culprits: culprits.slice(0, 10),
        };
      })()`);
    } finally {
      await page.close();
    }
  };

  await t.test("AC6: above 880px wide (881px and 1280px) the 9 project cards form three rows of three", async () => {
    for (const width of [881, 1280]) {
      const m = await measureAt(width);
      assert.equal(m.cardData.length, 9, `At ${width}px expected 9 project cards`);
      const rows = groupIntoRows(m.cardData);
      assert.equal(
        rows.length,
        3,
        `At ${width}px expected 3 rows of project cards, got ${rows.length} rows (${rows.map((r) => r.length).join(", ")})`,
      );
      for (let r = 0; r < rows.length; r++) {
        assert.equal(rows[r].length, 3, `At ${width}px row ${r + 1} expected 3 cards, got ${rows[r].length}`);
        for (let c = 0; c < rows[r].length; c++) {
          assert.ok(rows[r][c].width > 50 && rows[r][c].height > 50, `Card ${rows[r][c].title} must have non-zero size`);
          if (c + 1 < rows[r].length) {
            assert.ok(
              rows[r][c].right <= rows[r][c + 1].left + 1,
              `At ${width}px row ${r + 1} cards ${c} and ${c + 1} overlap horizontally`,
            );
          }
        }
        if (r + 1 < rows.length) {
          const maxBottom = Math.max(...rows[r].map((x) => x.bottom));
          const minTop = Math.min(...rows[r + 1].map((x) => x.top));
          assert.ok(maxBottom <= minTop + 1, `At ${width}px rows ${r + 1} and ${r + 2} overlap vertically`);
        }
      }
    }
  });

  await t.test("AC6: at 880px and below (360px, 800px, 880px) the 9 project cards form one column", async () => {
    for (const width of [360, 800, 880]) {
      const m = await measureAt(width);
      assert.equal(m.cardData.length, 9, `At ${width}px expected 9 project cards`);
      const rows = groupIntoRows(m.cardData);
      assert.equal(
        rows.length,
        9,
        `At ${width}px expected 9 single-card rows (1 column), got ${rows.length} rows (${rows.map((r) => r.length).join(", ")})`,
      );
      const firstLeft = m.cardData[0].left;
      const firstWidth = m.cardData[0].width;
      for (let i = 0; i < m.cardData.length; i++) {
        const card = m.cardData[i];
        assert.ok(
          Math.abs(card.left - firstLeft) <= 2,
          `At ${width}px card #${i + 1} (${card.title}) left=${card.left} differs from first card left=${firstLeft}`,
        );
        assert.ok(
          Math.abs(card.width - firstWidth) <= 2,
          `At ${width}px card #${i + 1} (${card.title}) width=${card.width} differs from first card width=${firstWidth}`,
        );
        if (i > 0) {
          assert.ok(
            m.cardData[i - 1].bottom <= card.top + 1,
            `At ${width}px card #${i} overlaps card #${i + 1} vertically`,
          );
        }
      }
    }
  });

  await t.test("AC7: at 360px, 800px, 881px and 1280px no project card text is clipped or overflows, including the long github.com link", async () => {
    for (const width of [360, 800, 881, 1280]) {
      const m = await measureAt(width);
      const githubCards = m.cardData.filter((c) => c.href.includes("github.com"));
      assert.ok(githubCards.length >= 1, "Expected at least one existing project card linking to github.com");

      for (const card of m.cardData) {
        assert.ok(
          card.scrollWidth <= card.clientWidth + 1,
          `At ${width}px card "${card.title}" overflows horizontally: scrollWidth=${card.scrollWidth} > clientWidth=${card.clientWidth}`,
        );
        assert.ok(
          card.right <= m.innerWidth + 1,
          `At ${width}px card "${card.title}" extends past viewport: right=${card.right} > innerWidth=${m.innerWidth}`,
        );
        assert.ok(
          card.left >= -1,
          `At ${width}px card "${card.title}" extends left of viewport: left=${card.left}`,
        );

        for (const part of card.parts) {
          assert.equal(part.missing, false, `At ${width}px card "${card.title}" missing ${part.sel}`);
          if (part.clientWidth > 0) {
            assert.ok(
              part.scrollWidth <= part.clientWidth + 1,
              `At ${width}px card "${card.title}" ${part.sel} text clipped/overflows horizontally: scrollWidth=${part.scrollWidth} > clientWidth=${part.clientWidth}`,
            );
          }
          if (part.overflowY === "hidden" || part.overflowY === "clip") {
            assert.ok(
              part.scrollHeight <= part.clientHeight + 1,
              `At ${width}px card "${card.title}" ${part.sel} text clipped vertically: scrollHeight=${part.scrollHeight} > clientHeight=${part.clientHeight}`,
            );
          }
          assert.ok(
            part.right <= card.right + 1 && part.textRight <= card.right + 1,
            `At ${width}px card "${card.title}" ${part.sel} ("${part.text}") overflows right edge of card: right=${part.right}, textRight=${part.textRight}, cardRight=${card.right}`,
          );
          assert.ok(
            part.left >= card.left - 1 && part.textLeft >= card.left - 1,
            `At ${width}px card "${card.title}" ${part.sel} overflows left edge of card: left=${part.left}, textLeft=${part.textLeft}, cardLeft=${card.left}`,
          );
          assert.ok(
            part.bottom <= card.bottom + 1,
            `At ${width}px card "${card.title}" ${part.sel} overflows bottom edge of card: bottom=${part.bottom}, cardBottom=${card.bottom}`,
          );
        }
      }
    }
  });

  await t.test("AC7: at 360px, 800px, 881px and 1280px page has no horizontal scroll", async () => {
    const failures = [];
    for (const width of [360, 800, 881, 1280]) {
      const m = await measureAt(width);
      if (m.docScrollWidth > m.innerWidth || m.bodyScrollWidth > m.innerWidth) {
        failures.push(
          `${width}px: docScrollWidth=${m.docScrollWidth}, bodyScrollWidth=${m.bodyScrollWidth}, innerWidth=${m.innerWidth}, overflowing=${JSON.stringify(m.culprits)}`,
        );
      }
    }
    assert.equal(
      failures.length,
      0,
      `Horizontal scroll detected:\n  ${failures.join("\n  ")}`,
    );
  });
});
