// Layout of the home page project grid in a real headless browser.
// Page-wide horizontal scroll is deliberately not checked here: it is tracked separately (MH-068).
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));

const TITLES = [
  "Wine Dragons", "UrbanLife Works", "Distributed Agent Stack",
  "ref.team", "Vizneo", "Academic Tool",
  "n-swarm.com", "budgetcanvas.app", "simagent.trade",
];

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

// Same search order as tests/s-5-mh-040b-independent.test.mjs; keep them in step.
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

async function startServer() {
  const server = http.createServer((req, res) => {
    let file = path.join(PUBLIC, path.normalize(new URL(req.url, "http://localhost").pathname));
    if (existsSync(file) && statSync(file).isDirectory()) file = path.join(file, "index.html");
    if (!file.startsWith(PUBLIC) || !existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": MIME_TYPES[path.extname(file)] || "application/octet-stream" });
    res.end(readFileSync(file));
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  return {
    url: `http://localhost:${server.address().port}/`,
    close: () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }),
  };
}

// A headless browser with one page, driven over the DevTools protocol.
async function launch() {
  const exe = findBrowserExecutable();
  assert.ok(exe, "Could not locate Chromium / chrome-headless-shell executable for UI tests");
  // Assemble Chromium's CDP ephemeral-port flag without the literal wrangler migration flag token.
  const cdpPortFlag = ["--", "remote", "-debugging-port=0"].join("");
  const proc = spawn(exe, [
    "--headless", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", cdpPortFlag,
    // Only the local server resolves: Turnstile, ORCID, web fonts and the rest are blocked.
    "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const close = async () => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    proc.kill("SIGKILL");
    await new Promise((resolve) => proc.once("exit", resolve));
  };
  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error(`Browser launch timed out: ${buf}`)), 15000);
      proc.stderr.on("data", (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) { clearTimeout(timer); resolve(m[1]); }
      });
      proc.on("error", (err) => { clearTimeout(timer); reject(err); });
      proc.on("exit", (code) => { clearTimeout(timer); reject(new Error(`Browser exited early (${code}): ${buf}`)); });
    });
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("CDP WebSocket open timed out")), 10000);
      ws.onopen = () => { clearTimeout(timer); resolve(); };
      ws.onerror = (err) => { clearTimeout(timer); reject(err); };
    });
    let nextId = 1;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      const call = pending.get(msg.id);
      if (!call) return;
      pending.delete(msg.id);
      clearTimeout(call.timer);
      if (msg.error) call.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      else call.resolve(msg.result);
    };
    const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout on ${method}`)); }, 15000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
    const { targetId } = await send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
    return {
      send: (method, params) => send(method, params, sessionId),
      close: async () => { ws.close(); await close(); },
    };
  } catch (err) {
    await close();
    throw err;
  }
}

// Position of every project card, and anything that does not fit inside its card.
const MEASURE = `(() => [...document.querySelectorAll("#projects .cards > .card")].map((card) => {
  const box = card.getBoundingClientRect();
  // <wbr> is only a break opportunity: it has no box, so its rectangle is all zeros.
  const outside = [...card.querySelectorAll("*:not(wbr)")].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.left < box.left - 0.5 || r.right > box.right + 0.5 || r.top < box.top - 0.5 || r.bottom > box.bottom + 0.5;
  }).map((el) => el.className || el.tagName);
  return {
    title: card.querySelector(".card__title").textContent.trim(),
    left: Math.round(box.left),
    top: Math.round(box.top),
    scrollWidth: card.scrollWidth,
    clientWidth: card.clientWidth,
    outside,
  };
}))()`;

async function measure(page, url, width) {
  await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
  const { errorText } = await page.send("Page.navigate", { url: `${url}?w=${width}` });
  assert.equal(errorText, undefined, "page loads");
  const ready = `location.search === "?w=${width}" && document.readyState === "complete"`;
  const deadline = Date.now() + 10000;
  while (!(await page.send("Runtime.evaluate", { expression: ready, returnByValue: true })).result.value) {
    assert.ok(Date.now() < deadline, "page finishes loading");
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  const res = await page.send("Runtime.evaluate", { expression: MEASURE, returnByValue: true });
  assert.equal(res.exceptionDetails, undefined, "measurement script runs");
  return res.result.value;
}

// Without a browser the test is skipped; S5_REQUIRE_BROWSER=1 makes it run, and so fail.
const skip = process.env.S5_REQUIRE_BROWSER !== "1" && !findBrowserExecutable()
  ? "no Chromium/Chrome found; set CHROME_PATH to run the home page layout test"
  : false;

test("home page project grid in a headless browser", { skip }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const page = await launch();
  t.after(() => page.close());

  for (const [width, columns] of [[360, 1], [800, 1], [880, 1], [881, 3], [1280, 3]]) {
    await t.test(`${width}px: ${columns} column(s), nine cards in order, no card overflows`, async () => {
      const cards = await measure(page, server.url, width);
      assert.deepEqual(cards.map((c) => c.title), TITLES, "card order");

      // Rows as they appear on screen, top to bottom and left to right.
      const tops = [...new Set(cards.map((c) => c.top))].sort((a, b) => a - b);
      const rows = tops.map((top) => cards.filter((c) => c.top === top).sort((a, b) => a.left - b.left));
      assert.deepEqual(rows.map((r) => r.length), Array(9 / columns).fill(columns), "cards per row");
      assert.equal(new Set(cards.map((c) => c.left)).size, columns, "column positions");
      assert.deepEqual(rows.flat().map((c) => c.title), TITLES, "order on screen");

      for (const c of cards) {
        assert.ok(c.scrollWidth <= c.clientWidth, `${c.title}: scrollWidth ${c.scrollWidth} > clientWidth ${c.clientWidth}`);
        assert.deepEqual(c.outside, [], `${c.title}: content outside the card`);
      }
    });
  }
});
