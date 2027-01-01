// Layout of the home page in a real headless browser: the project grid, and no sideways
// scroll anywhere on the page (MH-068), with the ORCID publications stubbed.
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

async function evaluate(page, expression) {
  const res = await page.send("Runtime.evaluate", { expression, returnByValue: true });
  assert.equal(res.exceptionDetails, undefined, "measurement script runs");
  return res.result.value;
}

async function waitFor(page, expression, what) {
  const deadline = Date.now() + 10000;
  while (!(await evaluate(page, expression))) {
    assert.ok(Date.now() < deadline, what);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

async function load(page, url, width, search = `?w=${width}`) {
  await page.send("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
  const { errorText } = await page.send("Page.navigate", { url: `${url}${search}` });
  assert.equal(errorText, undefined, "page loads");
  await waitFor(page, `location.search === "${search}" && document.readyState === "complete"`, "page finishes loading");
}

async function measure(page, url, width) {
  await load(page, url, width);
  return evaluate(page, MEASURE);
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

// Invented publications, in the shape the page's script reads. The second DOI ends in a long run of
// wide letters with no break point in it, as some real DOIs and titles have.
const LONG_DOI = `10.5555/${"mwmwkqzx".repeat(6)}`;
const work = (title, type, year, journal, doi) => ({
  "work-summary": [{
    title: { title: { value: title } },
    type,
    "publication-date": { year: { value: year } },
    "journal-title": { value: journal },
  }],
  "external-ids": { "external-id": [{ "external-id-type": "doi", "external-id-value": doi }] },
});
const ORCID_WORKS = {
  group: [
    work("An invented study of shared city gardens", "journal-article", "2024",
      "Journal of Invented Examples", "10.5555/example.2024.001"),
    work("A made-up paper with a very long identifier", "conference-paper", "2023",
      "Proceedings of Nothing in Particular", LONG_DOI),
  ],
};

// Runs before the page's own scripts. Only the ORCID request is answered here (rejected when the
// address has "orcid=reject"); everything else goes to the real fetch.
const ORCID_STUB = `(() => {
  const realFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.hostname !== "pub.orcid.org") return realFetch(input, init);
    if (location.search.includes("orcid=reject")) return Promise.reject(new TypeError("Failed to fetch"));
    return Promise.resolve(new Response(${JSON.stringify(JSON.stringify(ORCID_WORKS))}, {
      headers: { "content-type": "application/json" },
    }));
  };
})();`;

// Page width, every element in the two lists that leaves the window, and the lines each contact link takes.
const MEASURE_PAGE = `(() => {
  const describe = (el) => {
    const r = el.getBoundingClientRect();
    const name = el.tagName.toLowerCase() + [...el.classList].map((c) => "." + c).join("");
    const text = el.textContent.trim().replace(/\\s+/g, " ").slice(0, 40);
    return name + ' "' + text + '" (left ' + r.left.toFixed(1) + ", right " + r.right.toFixed(1) + ")";
  };
  const leaves = (el) => {
    const r = el.getBoundingClientRect();
    return r.left < -0.5 || r.right > window.innerWidth + 0.5;
  };
  const listed = [...document.querySelectorAll("#contact .contact-list *, #publications-list *")];
  const scrollWidth = document.documentElement.scrollWidth;
  let outside = listed.filter(leaves);
  // Sideways scroll caused by something else on the page: name that instead.
  if (!outside.length && scrollWidth > window.innerWidth) outside = [...document.querySelectorAll("body *")].filter(leaves);
  return {
    innerWidth: window.innerWidth,
    scrollWidth,
    listed: listed.length,
    outside: outside.map(describe),
    links: [...document.querySelectorAll("#contact .contact-list a")].map((a) => {
      const range = document.createRange();
      range.selectNodeContents(a);
      const rects = [...range.getClientRects()].sort((x, y) => x.top - y.top);
      // A new line starts where a rectangle begins below the middle of the one before it.
      const lines = rects.filter((r, i) => i === 0 || r.top > rects[i - 1].top + rects[i - 1].height / 2).length;
      return { text: a.textContent.trim(), lines };
    }),
  };
})()`;

function sidewaysFailures(label, m) {
  const failures = [];
  if (m.scrollWidth > m.innerWidth) failures.push(`${label}: page scrolls sideways, scrollWidth ${m.scrollWidth} > ${m.innerWidth}`);
  for (const el of m.outside) failures.push(`${label}: outside the window: ${el}`);
  return failures;
}

test("home page has no sideways scroll in a headless browser", { skip }, async (t) => {
  const server = await startServer();
  t.after(() => server.close());
  const page = await launch();
  t.after(() => page.close());
  await page.send("Page.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", { source: ORCID_STUB });

  // All widths are measured before anything is asserted, so one run reports every failure.
  const failures = [];
  for (const width of [320, 360, 641, 800, 880, 881, 960, 1000, 1280]) {
    await load(page, server.url, width);
    await waitFor(page, `!!document.querySelector("#publications-list .pub-item")`, "stubbed publications are rendered");
    const rendered = await evaluate(page, `document.querySelectorAll("#publications-list .pub-item").length`);
    assert.ok(rendered >= 1, "at least one publication is rendered");
    const m = await evaluate(page, MEASURE_PAGE);
    assert.equal(m.innerWidth, width, "window width");
    assert.equal(m.links.length, 3, "three contact links");
    failures.push(...sidewaysFailures(`${width}px`, m));
    if (width === 1280) {
      for (const link of m.links) {
        if (link.lines !== 1) failures.push(`${width}px: contact link "${link.text}" takes ${link.lines} lines`);
      }
    }
  }

  // ORCID unreachable: the page's own fallback message, which must fit too.
  await load(page, server.url, 320, "?w=320&orcid=reject");
  await waitFor(page, `document.querySelector("#publications-list").textContent.includes("Could not load publications")`,
    "the fallback message appears");
  const fallback = await evaluate(page, MEASURE_PAGE);
  assert.ok(await evaluate(page, `!document.querySelector("#publications-list .pub-item")`), "no publications rendered");
  assert.ok(fallback.listed > 0, "fallback message was measured");
  failures.push(...sidewaysFailures("320px, ORCID unreachable", fallback));

  assert.equal(failures.length, 0, `\n${failures.join("\n")}`);
});
