// Independent validation tests for story S-1 (MH-068):
// "The home page no longer scrolls sideways at any tested width."
// Derived strictly from the acceptance criteria and public interfaces.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from "node:fs";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const PUBLIC_DIR = path.join(ROOT, "public");

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
};

const SYSTEM_BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/chromium",
  "/usr/bin/google-chrome",
];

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
  for (const fallback of SYSTEM_BROWSERS) {
    if (existsSync(fallback)) return fallback;
  }
  return null;
}

async function startStaticServer() {
  const server = http.createServer((req, res) => {
    const reqPath = path.normalize(new URL(req.url, "http://localhost").pathname);
    let filePath = path.join(PUBLIC_DIR, reqPath);
    if (existsSync(filePath) && statSync(filePath).isDirectory()) {
      filePath = path.join(filePath, "index.html");
    }
    if (!filePath.startsWith(PUBLIC_DIR) || !existsSync(filePath)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, {
      "content-type": MIME_TYPES[path.extname(filePath)] || "application/octet-stream",
    });
    res.end(readFileSync(filePath));
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  return {
    url: `http://localhost:${server.address().port}/`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

async function launchBrowserPage() {
  const exe = findBrowserExecutable();
  assert.ok(exe, "No Chromium/Chrome executable found; set CHROME_PATH to enable browser validation");
  const cdpFlag = ["--", "remote", "-debugging-port=0"].join("");
  const proc = spawn(
    exe,
    [
      "--headless",
      "--disable-gpu",
      "--no-sandbox",
      "--hide-scrollbars",
      cdpFlag,
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost",
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );

  const killProc = async () => {
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    proc.kill("SIGKILL");
    await new Promise((resolve) => proc.once("exit", resolve));
  };

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let stderr = "";
      const timer = setTimeout(() => reject(new Error(`Browser launch timed out: ${stderr}`)), 15000);
      proc.stderr.on("data", (chunk) => {
        stderr += chunk.toString();
        const match = stderr.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (match) {
          clearTimeout(timer);
          resolve(match[1]);
        }
      });
      proc.on("error", (err) => {
        clearTimeout(timer);
        reject(err);
      });
      proc.on("exit", (code) => {
        clearTimeout(timer);
        reject(new Error(`Browser exited early (${code}): ${stderr}`));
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

    let nextId = 1;
    const pending = new Map();
    ws.onmessage = (ev) => {
      const msg = JSON.parse(String(ev.data));
      const req = pending.get(msg.id);
      if (!req) return;
      pending.delete(msg.id);
      clearTimeout(req.timer);
      if (msg.error) req.reject(new Error(`CDP ${msg.error.code}: ${msg.error.message}`));
      else req.resolve(msg.result);
    };

    const sendRaw = (method, params = {}, sessionId = undefined) =>
      new Promise((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP timeout on ${method}`));
        }, 15000);
        pending.set(id, { resolve, reject, timer });
        ws.send(JSON.stringify({ id, method, params, sessionId }));
      });

    const { targetId } = await sendRaw("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await sendRaw("Target.attachToTarget", { targetId, flatten: true });

    return {
      send: (method, params) => sendRaw(method, params, sessionId),
      close: async () => {
        ws.close();
        await killProc();
      },
    };
  } catch (err) {
    await killProc();
    throw err;
  }
}

async function evaluate(page, expression) {
  const res = await page.send("Runtime.evaluate", { expression, returnByValue: true });
  assert.equal(res.exceptionDetails, undefined, `evaluation failed: ${JSON.stringify(res.exceptionDetails)}`);
  return res.result.value;
}

async function waitFor(page, expression, description) {
  const deadline = Date.now() + 10000;
  while (!(await evaluate(page, expression))) {
    assert.ok(Date.now() < deadline, `timed out waiting for: ${description}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

const UNBREAKABLE_DOI = "10.9999/unbreakablelongdoistring0123456789abcdefghijklmnopqrstuvwxyz";

const SYNTHETIC_ORCID = {
  group: [
    {
      "work-summary": [
        {
          title: { title: { value: "Validation Study on Responsive Typography" } },
          type: "journal-article",
          "publication-date": { year: { value: "2025" } },
          "journal-title": { value: "Journal of Layout Verification" },
        },
      ],
      "external-ids": {
        "external-id": [
          { "external-id-type": "doi", "external-id-value": "10.9999/val.2025.001" },
        ],
      },
    },
    {
      "work-summary": [
        {
          title: { title: { value: "Synthetic Paper With Long Unbroken Identifier" } },
          type: "conference-paper",
          "publication-date": { year: { value: "2024" } },
          "journal-title": { value: "Proceedings of Edge Case Testing" },
        },
      ],
      "external-ids": {
        "external-id": [
          { "external-id-type": "doi", "external-id-value": UNBREAKABLE_DOI },
        ],
      },
    },
  ],
};

const ORCID_FETCH_INTERCEPTOR = `(() => {
  const origFetch = window.fetch.bind(window);
  window.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input), location.href);
    if (url.hostname === "pub.orcid.org") {
      return Promise.resolve(new Response(${JSON.stringify(JSON.stringify(SYNTHETIC_ORCID))}, {
        status: 200,
        headers: { "content-type": "application/json" },
      }));
    }
    return origFetch(input, init);
  };
})();`;

const TESTED_WIDTHS = [320, 360, 641, 800, 880, 881, 960, 1000, 1280];

const browserSkip =
  process.env.S5_REQUIRE_BROWSER !== "1" && !findBrowserExecutable()
    ? "no Chromium/Chrome found; set CHROME_PATH to run MH-068 browser validation"
    : false;

test(
  "MH-068 AC1/AC2/AC4/AC5/AC6: home page fits every tested width with synthetic ORCID data and preserves layout",
  { skip: browserSkip },
  async (t) => {
    const server = await startStaticServer();
    t.after(() => server.close());
    const page = await launchBrowserPage();
    t.after(() => page.close());

    await page.send("Page.enable");
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: ORCID_FETCH_INTERCEPTOR });

    for (const width of TESTED_WIDTHS) {
      await t.test(`width ${width}px: no sideways scroll, synthetic pubs rendered, no clipped elements`, async () => {
        const search = `?mh068_w=${width}`;
        await page.send("Emulation.setDeviceMetricsOverride", {
          width,
          height: 900,
          deviceScaleFactor: 1,
          mobile: false,
        });
        const { errorText } = await page.send("Page.navigate", { url: `${server.url}${search}` });
        assert.equal(errorText, undefined, `navigation failed at ${width}px: ${errorText}`);
        await waitFor(
          page,
          `location.search === ${JSON.stringify(search)} && document.readyState === "complete"`,
          `document ready at ${width}px`,
        );
        await waitFor(
          page,
          `document.querySelectorAll("#publications-list .pub-item").length >= 1`,
          `synthetic .pub-item rendered at ${width}px`,
        );

        const metrics = await evaluate(
          page,
          `(() => {
            const pubItems = [...document.querySelectorAll("#publications-list .pub-item")];
            const pubText = document.querySelector("#publications-list")?.textContent || "";
            const targets = [
              ...document.querySelectorAll("#contact .contact-list, #contact .contact-list *:not(wbr)"),
              ...document.querySelectorAll("#publications-list, #publications-list *:not(wbr)"),
            ];
            const outOfBounds = [];
            const clippedStyles = [];
            for (const el of targets) {
              const r = el.getBoundingClientRect();
              if (r.width === 0 && r.height === 0) continue;
              const desc = el.tagName.toLowerCase() +
                (el.id ? "#" + el.id : "") +
                [...el.classList].map((c) => "." + c).join("");
              if (r.left < -0.5 || r.right > window.innerWidth + 0.5) {
                outOfBounds.push({
                  desc,
                  left: Number(r.left.toFixed(2)),
                  right: Number(r.right.toFixed(2)),
                  innerWidth: window.innerWidth,
                });
              }
              const cs = getComputedStyle(el);
              if (cs.overflowX === "hidden" || cs.overflowX === "clip" || cs.textOverflow === "ellipsis") {
                clippedStyles.push({
                  desc,
                  overflowX: cs.overflowX,
                  textOverflow: cs.textOverflow,
                });
              }
            }
            const contactLinks = [...document.querySelectorAll("#contact .contact-list a")].map((a) => {
              const range = document.createRange();
              range.selectNodeContents(a);
              const rects = [...range.getClientRects()].sort((x, y) => x.top - y.top);
              const lines = rects.filter(
                (r, idx) => idx === 0 || r.top > rects[idx - 1].top + rects[idx - 1].height / 2,
              ).length;
              return { text: a.textContent.trim(), lines };
            });
            const cardLefts = [...new Set(
              [...document.querySelectorAll("#projects .cards > .card")].map((c) => Math.round(c.getBoundingClientRect().left)),
            )];
            return {
              innerWidth: window.innerWidth,
              scrollWidth: document.documentElement.scrollWidth,
              pubCount: pubItems.length,
              hasUnbreakableDoi: pubText.includes(${JSON.stringify(UNBREAKABLE_DOI)}),
              outOfBounds,
              clippedStyles,
              contactLinks,
              projectColumns: cardLefts.length,
            };
          })()`,
        );

        assert.equal(metrics.innerWidth, width, "viewport width matches requested width");
        assert.ok(metrics.pubCount >= 1, "at least one .pub-item must be rendered before measuring");
        assert.ok(metrics.hasUnbreakableDoi, "synthetic long unbroken DOI must be rendered");
        assert.ok(
          metrics.scrollWidth <= metrics.innerWidth,
          `sideways scroll at ${width}px: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
        );
        assert.deepEqual(
          metrics.outOfBounds,
          [],
          `elements outside viewport at ${width}px: ${JSON.stringify(metrics.outOfBounds)}`,
        );
        assert.deepEqual(
          metrics.clippedStyles,
          [],
          `clipping styles detected at ${width}px: ${JSON.stringify(metrics.clippedStyles)}`,
        );

        if (width === 1280) {
          assert.equal(metrics.contactLinks.length, 3, "expected 3 contact links at 1280px");
          for (const link of metrics.contactLinks) {
            assert.equal(
              link.lines,
              1,
              `contact link "${link.text}" wrapped to ${link.lines} lines at 1280px`,
            );
          }
        }

        const expectedCols = new Map([
          [360, 1],
          [800, 1],
          [880, 1],
          [881, 3],
          [1280, 3],
        ]);
        if (expectedCols.has(width)) {
          assert.equal(
            metrics.projectColumns,
            expectedCols.get(width),
            `project grid columns at ${width}px`,
          );
        }
      });
    }
  },
);

const hasSystemBrowser = SYSTEM_BROWSERS.some((bin) => existsSync(bin));

test(
  "MH-068 AC7: home-layout test skips with CHROME_PATH guidance without browser and fails when S5_REQUIRE_BROWSER=1",
  {
    skip: hasSystemBrowser
      ? "a global system Chrome/Chromium binary is installed, so no-browser environment cannot be isolated"
      : false,
  },
  async (t) => {
    const emptyHome = mkdtempSync(path.join(os.tmpdir(), "mh068-nobrowser-"));
    t.after(() => rmSync(emptyHome, { recursive: true, force: true }));

    const baseEnv = { ...process.env, HOME: emptyHome };
    delete baseEnv.CHROME_PATH;
    delete baseEnv.S5_REQUIRE_BROWSER;
    for (const key of Object.keys(baseEnv)) {
      if (key.startsWith("NODE_TEST_")) delete baseEnv[key];
    }

    const skippedRun = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", "tests/home-layout.test.mjs"],
      { cwd: ROOT, env: baseEnv, encoding: "utf8", timeout: 30000 },
    );
    assert.equal(
      skippedRun.status,
      0,
      `expected exit 0 when no browser and S5_REQUIRE_BROWSER unset; stdout:\n${skippedRun.stdout}\nstderr:\n${skippedRun.stderr}`,
    );
    assert.match(
      skippedRun.stdout,
      /home page has no sideways scroll in a headless browser # SKIP.*CHROME_PATH/,
      `expected sideways-scroll test to be skipped with CHROME_PATH guidance; got:\n${skippedRun.stdout}`,
    );

    const requiredRun = spawnSync(
      process.execPath,
      ["--test", "--test-reporter=tap", "tests/home-layout.test.mjs"],
      {
        cwd: ROOT,
        env: { ...baseEnv, S5_REQUIRE_BROWSER: "1" },
        encoding: "utf8",
        timeout: 30000,
      },
    );
    assert.notEqual(
      requiredRun.status,
      0,
      `expected non-zero exit when S5_REQUIRE_BROWSER=1 and no browser found; stdout:\n${requiredRun.stdout}\nstderr:\n${requiredRun.stderr}`,
    );
    assert.match(
      requiredRun.stdout,
      /not ok \d+ - home page has no sideways scroll in a headless browser/,
      `expected sideways-scroll test to fail when S5_REQUIRE_BROWSER=1; got:\n${requiredRun.stdout}`,
    );
  },
);

test("MH-068 AC8: public/index.html matches tests/snapshots/home.motethansen.sha256", () => {
  const actual = createHash("sha256")
    .update(readFileSync(path.join(PUBLIC_DIR, "index.html")))
    .digest("hex");
  const expected = readFileSync(
    path.join(ROOT, "tests", "snapshots", "home.motethansen.sha256"),
    "utf8",
  ).trim();
  assert.equal(actual, expected, "public/index.html SHA-256 must match snapshot");
});

test("MH-068 AC9: docs/evidence/MH-068/ contains valid screenshots for 320, 800, 881 and 1280px", () => {
  const evidenceDir = path.join(ROOT, "docs", "evidence", "MH-068");
  assert.ok(existsSync(evidenceDir), "docs/evidence/MH-068/ directory must exist");

  const files = readdirSync(evidenceDir);
  const isImageFile = (name) => {
    const buf = readFileSync(path.join(evidenceDir, name));
    if (buf.length < 16) return false;
    const isJpeg = buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    const isPng = buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    return isJpeg || isPng;
  };

  for (const width of ["320", "800", "881", "1280"]) {
    const matching = files.filter((f) => f.includes(width) && isImageFile(f));
    assert.ok(
      matching.length >= 1,
      `expected at least one valid screenshot image for width ${width}px in docs/evidence/MH-068/ (found: ${files.join(", ")})`,
    );
  }
});
