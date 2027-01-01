// Independent acceptance tests for S-1 (MH-068: home page has no horizontal scroll at any tested width).
// Written from the acceptance criteria and public interfaces only.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = path.join(ROOT, "public");
const EVIDENCE_DIR = path.join(ROOT, "docs", "evidence", "MH-068");

const PRIMARY_WIDTHS = [320, 360, 800, 880, 881, 1280];
const REGRESSION_WIDTHS = [641, 960, 1000];
const ALL_WIDTHS = [...new Set([...PRIMARY_WIDTHS, ...REGRESSION_WIDTHS])].sort((a, b) => a - b);

const LONG_UNBROKEN_DOI = "10.12345/unbrokenlongdoiidentifierwithnonaturalbreakpoint0123456789abcdef";

const SYNTHETIC_ORCID = {
  group: [
    {
      "work-summary": [
        {
          title: { title: { value: "Smart City Citizen Engagement and AI Systems" } },
          "publication-date": { year: { value: "2026" } },
          "journal-title": { value: "International Journal of Applied Research" },
          type: "journal-article",
          url: { value: `https://doi.org/${LONG_UNBROKEN_DOI}` },
        },
      ],
      "external-ids": {
        "external-id": [
          { "external-id-type": "doi", "external-id-value": LONG_UNBROKEN_DOI },
        ],
      },
    },
    {
      "work-summary": [
        {
          title: { title: { value: "Facilitating Organisational Adoption of Generative AI" } },
          "publication-date": { year: { value: "2025" } },
          "journal-title": { value: "Southeast Asia Innovation Review" },
          type: "conference-paper",
          url: { value: "https://example.org/paper-2025" },
        },
      ],
      "external-ids": {
        "external-id": [
          { "external-id-type": "doi", "external-id-value": "10.5555/short.doi.2025" },
        ],
      },
    },
  ],
};

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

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

async function startStaticServer() {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, "http://localhost").pathname;
    let file = path.join(PUBLIC, path.normalize(pathname));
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

async function launchBrowserPage() {
  const exe = findBrowserExecutable();
  assert.ok(exe, "Could not locate Chromium / chrome-headless-shell executable; set CHROME_PATH");
  const cdpPortFlag = ["--", "remote", "-debugging-port=0"].join("");
  const proc = spawn(exe, [
    "--headless", "--disable-gpu", "--no-sandbox", "--hide-scrollbars", cdpPortFlag,
    "--no-proxy-server", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
    "about:blank",
  ], { stdio: ["ignore", "ignore", "pipe"] });
  const killProc = async () => {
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
      close: async () => { ws.close(); await killProc(); },
    };
  } catch (err) {
    await killProc();
    throw err;
  }
}

const MEASURE_EXPR = `(() => {
  const describe = (el) => {
    const cls = typeof el.className === "string" && el.className.trim() ? "." + el.className.trim().split(/\\s+/).join(".") : "";
    return el.tagName.toLowerCase() + cls;
  };
  const inspectTree = (rootSelector) => {
    const root = document.querySelector(rootSelector);
    if (!root) return { found: false, elements: [] };
    const nodes = [root, ...root.querySelectorAll("*:not(wbr)")];
    return {
      found: true,
      elements: nodes.map((el) => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return {
          desc: describe(el),
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
          overflowX: cs.overflowX,
          overflowY: cs.overflowY,
          textOverflow: cs.textOverflow,
        };
      }),
    };
  };
  const contactLinks = [...document.querySelectorAll("#contact .contact-list a")].map((a) => {
    const range = document.createRange();
    range.selectNodeContents(a);
    const rects = [...range.getClientRects()].filter((r) => r.width > 0.5 && r.height > 0.5);
    const lineTops = [];
    for (const r of rects) {
      if (!lineTops.some((t) => Math.abs(t - r.top) <= 2)) lineTops.push(r.top);
    }
    return {
      text: a.textContent.trim(),
      lineCount: lineTops.length,
      rectCount: rects.length,
    };
  });
  return {
    innerWidth: window.innerWidth,
    scrollWidth: document.documentElement.scrollWidth,
    pubItemCount: document.querySelectorAll("#publications-list .pub-item").length,
    doiTexts: [...document.querySelectorAll("#publications-list .pub-item__doi")].map((e) => e.textContent.trim()),
    contactTree: inspectTree("#contact .contact-list"),
    pubTree: inspectTree("#publications-list"),
    contactLinks,
  };
})()`;

async function loadAndMeasure(page, baseUrl, width) {
  await page.send("Emulation.setDeviceMetricsOverride", {
    width,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });
  const { errorText } = await page.send("Page.navigate", { url: `${baseUrl}?mh068=${width}` });
  assert.equal(errorText, undefined, `page loads at ${width}px`);

  const readyExpr = `location.search === "?mh068=${width}" && document.readyState === "complete" && document.querySelectorAll("#publications-list .pub-item").length >= 1`;
  const deadline = Date.now() + 10000;
  let ready = false;
  while (Date.now() < deadline) {
    const r = await page.send("Runtime.evaluate", { expression: readyExpr, returnByValue: true });
    if (r.result?.value === true) {
      ready = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
  assert.ok(ready, `at ${width}px, page finished loading and rendered at least one #publications-list .pub-item`);

  const res = await page.send("Runtime.evaluate", { expression: MEASURE_EXPR, returnByValue: true });
  assert.equal(res.exceptionDetails, undefined, `measurement script ran cleanly at ${width}px`);
  return res.result.value;
}

const skipBrowser =
  process.env.S5_REQUIRE_BROWSER !== "1" && !findBrowserExecutable()
    ? "no Chromium/Chrome found; set CHROME_PATH to run MH-068 independent layout tests"
    : false;

test("MH-068 independent: home page has no horizontal scroll, no clipping, and single-line contact links at 1280px", { skip: skipBrowser }, async (t) => {
  const server = await startStaticServer();
  t.after(() => server.close());
  const page = await launchBrowserPage();
  t.after(() => page.close());

  await page.send("Page.enable");
  await page.send("Page.addScriptToEvaluateOnNewDocument", {
    source: `(() => {
      const orcidPayload = ${JSON.stringify(SYNTHETIC_ORCID)};
      const origFetch = window.fetch.bind(window);
      window.fetch = (input, init) => {
        const url = typeof input === "string" ? input : input?.url || "";
        if (url.startsWith("https://pub.orcid.org/")) {
          return Promise.resolve(new Response(JSON.stringify(orcidPayload), {
            status: 200,
            headers: { "content-type": "application/json" },
          }));
        }
        return origFetch(input, init);
      };
    })();`,
  });

  for (const width of ALL_WIDTHS) {
    const m = await loadAndMeasure(page, server.url, width);

    // AC 2: synthetic ORCID publication with long unbroken DOI rendered before measuring
    assert.ok(m.pubItemCount >= 1, `at ${width}px, expected at least one .pub-item, got ${m.pubItemCount}`);
    assert.ok(
      m.doiTexts.some((txt) => txt.includes(LONG_UNBROKEN_DOI)),
      `at ${width}px, expected long synthetic DOI to be rendered in .pub-item__doi (got ${JSON.stringify(m.doiTexts)})`,
    );

    // AC 1: no horizontal scroll at any tested width
    assert.equal(m.innerWidth, width, `viewport innerWidth should equal ${width}`);
    assert.ok(
      m.scrollWidth <= m.innerWidth,
      `at ${width}px, expected documentElement.scrollWidth (${m.scrollWidth}) <= innerWidth (${m.innerWidth})`,
    );

    // AC 4: no clipping inside #contact .contact-list and #publications-list
    assert.ok(m.contactTree.found, `at ${width}px, #contact .contact-list must exist`);
    assert.ok(m.pubTree.found, `at ${width}px, #publications-list must exist`);

    for (const [label, tree] of [["#contact .contact-list", m.contactTree], ["#publications-list", m.pubTree]]) {
      assert.ok(tree.elements.length > 1, `at ${width}px, ${label} must have child elements`);
      for (const el of tree.elements) {
        assert.ok(
          el.left >= -0.5,
          `at ${width}px, ${label} -> ${el.desc} has left=${el.left} < -0.5`,
        );
        assert.ok(
          el.right <= m.innerWidth + 0.5,
          `at ${width}px, ${label} -> ${el.desc} has right=${el.right} > ${m.innerWidth + 0.5}`,
        );
        assert.ok(
          el.overflowX !== "hidden" && el.overflowX !== "clip" && el.overflowY !== "hidden" && el.overflowY !== "clip",
          `at ${width}px, ${label} -> ${el.desc} must not hide/clip overflow (overflowX=${el.overflowX}, overflowY=${el.overflowY})`,
        );
        assert.notEqual(
          el.textOverflow,
          "ellipsis",
          `at ${width}px, ${label} -> ${el.desc} must not truncate text with text-overflow: ellipsis`,
        );
      }
    }

    // AC 5: at 1280px, the three contact links each stay on one line
    if (width === 1280) {
      assert.equal(m.contactLinks.length, 3, "at 1280px, expected 3 links in #contact .contact-list");
      for (const link of m.contactLinks) {
        assert.equal(
          link.lineCount,
          1,
          `at 1280px, contact link "${link.text}" wrapped onto ${link.lineCount} lines instead of 1`,
        );
      }
    }
  }
});

test("MH-068 independent: evidence screenshots exist in docs/evidence/MH-068/ for 320, 800, 881, and 1280px", () => {
  assert.ok(existsSync(EVIDENCE_DIR), `Expected evidence directory to exist: ${EVIDENCE_DIR}`);
  const files = readdirSync(EVIDENCE_DIR).filter((f) => !f.startsWith("."));
  assert.ok(files.length > 0, "Expected screenshot files in docs/evidence/MH-068/");

  const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const width of ["320", "800", "881", "1280"]) {
    const matches = files.filter((f) => f.includes(width) && /\.(png|jpe?g|webp)$/i.test(f));
    assert.ok(matches.length >= 1, `Expected at least one screenshot for ${width}px in docs/evidence/MH-068/ (found: ${files.join(", ")})`);
    for (const file of matches) {
      const data = readFileSync(path.join(EVIDENCE_DIR, file));
      assert.ok(data.length > 100, `Screenshot ${file} is unexpectedly small (${data.length} bytes)`);
      if (file.toLowerCase().endsWith(".png")) {
        assert.deepEqual(data.subarray(0, 8), PNG_SIG, `Screenshot ${file} is not a valid PNG`);
      }
    }
  }
});
