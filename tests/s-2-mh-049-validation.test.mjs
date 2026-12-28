// S-2 / MH-049 independent validation tests derived from acceptance criteria and public interfaces only.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir, hostname as osHostname } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { onRequestGet } from "../functions/api/health.js";
import { SYNC_PREFIX, SYNC_SOURCES } from "../shared/health-core.js";
import { makeKV } from "./helpers.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));

function git(args, cwd = ROOT) {
  return execFileSync("git", args, { cwd, maxBuffer: 64 * 1024 * 1024 });
}

// Assemble sensitive tokens dynamically so this test file never embeds literal addresses,
// paths, or machine names that would trigger repository hygiene checks.
const joinParts = (...parts) => parts.join("");
const ipv4Of = (...octets) => octets.join(".");

const KNOWN_MACHINE_NAMES = [
  joinParts("ma", "c-", "mi", "ni"),
  joinParts("ma", "cm", "in", "i"),
  joinParts("th", "in", "kp", "ad"),
  joinParts("ma", "cb", "oo", "k"),
  joinParts("wd", "-", "ub", "un", "tu"),
  joinParts("dr", "op", "le", "t"),
  joinParts("sy", "no", "lo", "gy"),
];

const LOCAL_HOST_SHORT = osHostname().split(".")[0];

function escapeRe(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const MACHINE_RE = new RegExp(
  "\\b(?:" +
    [...new Set([...KNOWN_MACHINE_NAMES, LOCAL_HOST_SHORT.toLowerCase()])]
      .filter(Boolean)
      .map(escapeRe)
      .join("|") +
    ")\\b",
  "gi",
);

const IPV4_RE = /\b(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)\b/g;

const PRIVATE_CIDR_RE = new RegExp(
  "\\b(?:" +
    "10\\.\\d{1,3}\\.\\d{1,3}\\.\\d{1,3}" +
    "|172\\.(?:1[6-9]|2\\d|3[01])\\.\\d{1,3}\\.\\d{1,3}" +
    "|192\\.168\\.\\d{1,3}\\.\\d{1,3}" +
    "|100\\.(?:6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\.\\d{1,3}\\.\\d{1,3}" +
    "|f[cd][0-9a-f]{2}:[0-9a-f:]*" +
    ")\\/\\d{1,3}\\b",
  "gi",
);

const TAILNET_RE = new RegExp("\\b[a-z0-9-]+\\.ts\\.net\\b", "gi");

const PERSONAL_PATH_RE = new RegExp(
  "(?:" +
    joinParts("/", "Us", "ers", "/") + "[A-Za-z0-9._-]+" +
    "|" + joinParts("/", "ho", "me", "/") + "[A-Za-z0-9._-]+" +
    "|" + joinParts("/", "ro", "ot", "/") + "[A-Za-z0-9._-]+" +
    "|[A-Z]:\\\\" + joinParts("Us", "ers") + "\\\\[A-Za-z0-9._-]+" +
    ")",
  "g",
);

// PR-documented test fixture and leak-detector exception files under tests/.
const ALLOWED_IPV4_FIXTURES = new Map([
  ["tests/admin.test.mjs", new Set([ipv4Of(1, 2, 3, 4)])],
  ["tests/turnstile.test.mjs", new Set([ipv4Of(1, 2, 3, 4)])],
  ["tests/articles.test.mjs", new Set([ipv4Of(8, 8, 8, 8), ipv4Of(9, 9, 9, 9), ipv4Of(169, 254, 169, 254)])],
  ["tests/s-11-mh-038-smoke-acceptance.test.mjs", new Set([ipv4Of(127, 0, 0, 1)])],
  ["tests/smoke-botblog.test.mjs", new Set([ipv4Of(127, 0, 0, 1)])],
]);

const DOCUMENTED_DETECTOR_FILES = new Set([
  "tests/mh-038-bot-blog.test.mjs",
  "tests/s-1-bot-blog-validation.test.mjs",
  "tests/s-1-mh-038-acceptance.test.mjs",
  "tests/s-1-mh-038-design-note.test.mjs",
]);

function isDetectorRegexLine(line) {
  return /\/[^/\n]+\/[gimsuy]*|new RegExp\(/.test(line);
}

function readHeadBlobs() {
  const tree = git(["ls-tree", "-r", "-z", "HEAD"]).toString("utf8");
  const entries = tree
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const tab = line.indexOf("\t");
      const meta = line.slice(0, tab).split(" ");
      return { type: meta[1], sha: meta[2], file: line.slice(tab + 1) };
    })
    .filter((e) => e.type === "blob");

  const batchInput = entries.map((e) => e.sha).join("\n") + "\n";
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: ROOT,
    input: batchInput,
    maxBuffer: 128 * 1024 * 1024,
  });

  const blobs = [];
  let offset = 0;
  for (const entry of entries) {
    const nl = out.indexOf(0x0a, offset);
    assert.notEqual(nl, -1, `malformed git cat-file header for ${entry.file}`);
    const header = out.subarray(offset, nl).toString("utf8").split(" ");
    const size = Number(header[2]);
    offset = nl + 1;
    const content = out.subarray(offset, offset + size);
    offset += size + 1; // trailing LF after each object
    blobs.push({ file: entry.file, content });
  }
  return blobs;
}

test("S2-AC1: tracked files at HEAD have no real IPv4, private CIDR, personal path, or operator machine name", () => {
  const blobs = readHeadBlobs();
  assert.ok(blobs.length > 0, "expected tracked files at HEAD");

  const violations = [];

  for (const { file, content: buf } of blobs) {
    if (buf.includes(0)) continue; // skip binary assets
    const lines = buf.toString("utf8").split("\n");

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const loc = `${file}:${i + 1}`;

      // 1. IPv4 addresses
      for (const m of line.matchAll(IPV4_RE)) {
        const allowed = ALLOWED_IPV4_FIXTURES.get(file);
        if (!allowed || !allowed.has(m[0])) {
          violations.push(`unexpected IPv4 at ${loc}`);
        }
      }

      // 2. Private CIDR ranges
      if (PRIVATE_CIDR_RE.test(line)) {
        PRIVATE_CIDR_RE.lastIndex = 0;
        violations.push(`private network range at ${loc}`);
      }
      PRIVATE_CIDR_RE.lastIndex = 0;

      // 3. Tailnet hostnames
      if (TAILNET_RE.test(line)) {
        TAILNET_RE.lastIndex = 0;
        if (!(DOCUMENTED_DETECTOR_FILES.has(file) && isDetectorRegexLine(line))) {
          violations.push(`tailnet hostname at ${loc}`);
        }
      }
      TAILNET_RE.lastIndex = 0;

      // 4. Personal filesystem paths
      if (PERSONAL_PATH_RE.test(line)) {
        PERSONAL_PATH_RE.lastIndex = 0;
        if (!(DOCUMENTED_DETECTOR_FILES.has(file) && isDetectorRegexLine(line))) {
          violations.push(`personal filesystem path at ${loc}`);
        }
      }
      PERSONAL_PATH_RE.lastIndex = 0;

      // 5. Operator machine names
      if (MACHINE_RE.test(line)) {
        MACHINE_RE.lastIndex = 0;
        if (!(DOCUMENTED_DETECTOR_FILES.has(file) && isDetectorRegexLine(line))) {
          violations.push(`operator machine name at ${loc}`);
        }
      }
      MACHINE_RE.lastIndex = 0;
    }
  }

  assert.deepEqual(violations, [], `infrastructure leaks found:\n${violations.join("\n")}`);
});

test("S2-AC2: git ls-files -ci --exclude-standard prints nothing and .wrangler/cache/pages.json is untracked", () => {
  const ignoredTracked = git(["ls-files", "-ci", "--exclude-standard"]).toString("utf8");
  assert.equal(ignoredTracked, "", `expected no tracked ignored files, got:\n${ignoredTracked}`);

  const wranglerIndex = git(["ls-files", ".wrangler", ".wrangler/cache/pages.json"]).toString("utf8");
  assert.equal(wranglerIndex, "", `expected no .wrangler files in index, got:\n${wranglerIndex}`);

  const wranglerHead = git(["ls-tree", "-r", "--name-only", "HEAD", "--", ".wrangler"]).toString("utf8");
  assert.equal(wranglerHead, "", `expected no .wrangler files in HEAD, got:\n${wranglerHead}`);
});

test("S2-AC3: superseded .scrum/ directory is removed from working tree, index, and HEAD", () => {
  assert.equal(existsSync(join(ROOT, ".scrum")), false, ".scrum/ must not exist on disk");
  assert.equal(git(["ls-files", ".scrum"]).toString("utf8"), "", ".scrum/ must not be in index");
  assert.equal(git(["ls-tree", "-r", "--name-only", "HEAD", "--", ".scrum"]).toString("utf8"), "", ".scrum/ must not be in HEAD");
});

test("S2-AC4: /api/health degraded messages for stale or missing Substack sync name no machine or host detail", async () => {
  const healthyArticles = { fetch: async () => new Response("[]", { status: 200 }) };
  const nowSec = Math.floor(Date.now() / 1000);
  const schedulerRe = /\b(?:laun?chd|launchctl|systemd|systemctl|crontab|cron\s+job|\.plist|\.service)\b/i;

  // Sanity check: fresh syncs report up with no errors.
  const freshSeed = Object.fromEntries(
    SYNC_SOURCES.map((id) => [SYNC_PREFIX + id, { ts: nowSec - 60, ok: true }]),
  );
  const freshRes = await onRequestGet({ env: { SITE_KV: makeKV(freshSeed), ARTICLES: healthyArticles } });
  assert.equal(freshRes.status, 200);
  const freshBody = await freshRes.json();
  assert.equal(freshBody.status, "up");
  assert.deepEqual(freshBody.errors, []);

  // Case 1: stale Substack syncs (10 days old).
  const staleSeed = Object.fromEntries(
    SYNC_SOURCES.map((id) => [SYNC_PREFIX + id, { ts: nowSec - 10 * 86400, ok: true }]),
  );
  const staleRes = await onRequestGet({ env: { SITE_KV: makeKV(staleSeed), ARTICLES: healthyArticles } });
  assert.equal(staleRes.status, 200);
  const staleBody = await staleRes.json();
  assert.equal(staleBody.status, "degraded");
  assert.ok(Array.isArray(staleBody.errors) && staleBody.errors.length >= SYNC_SOURCES.length);

  // Case 2: missing Substack sync records (never pulled).
  const missingRes = await onRequestGet({ env: { SITE_KV: makeKV({}), ARTICLES: healthyArticles } });
  assert.equal(missingRes.status, 200);
  const missingBody = await missingRes.json();
  assert.equal(missingBody.status, "degraded");
  assert.ok(Array.isArray(missingBody.errors) && missingBody.errors.length >= SYNC_SOURCES.length);

  for (const [label, body] of [["stale", staleBody], ["missing", missingBody]]) {
    const serialized = JSON.stringify(body);
    assert.doesNotMatch(serialized, MACHINE_RE, `${label} /api/health response must not name a machine`);
    assert.doesNotMatch(serialized, IPV4_RE, `${label} /api/health response must not contain an IPv4 address`);
    assert.doesNotMatch(serialized, PERSONAL_PATH_RE, `${label} /api/health response must not contain a personal path`);
    assert.doesNotMatch(serialized, TAILNET_RE, `${label} /api/health response must not contain a tailnet host`);
    assert.doesNotMatch(serialized, schedulerRe, `${label} /api/health response must not name a host scheduler`);
    for (const err of body.errors) {
      assert.match(err, /substack|sync/i, `${label} degraded error should describe the sync issue`);
    }
  }
});

test("S2-AC5: local hygiene check fails when an IPv4 address, listed machine name, or tracked .wrangler file is added", () => {
  const hygieneTest = "tests/repo-hygiene.test.mjs";
  assert.equal(
    git(["ls-files", hygieneTest]).toString("utf8").trim(),
    hygieneTest,
    "expected tests/repo-hygiene.test.mjs to be tracked",
  );

  const tmp = mkdtempSync(join(tmpdir(), "mh-049-s2-"));
  const cloneDir = join(tmp, "repo");
  try {
    git(["clone", "--local", "--no-hardlinks", "--quiet", ROOT, cloneDir]);

    const childEnv = { ...process.env };
    delete childEnv.NODE_TEST_CONTEXT;
    delete childEnv.NODE_TEST_WORKER_ID;
    delete childEnv.CI_RAN_LOG;
    delete childEnv.NODE_OPTIONS;

    const runHygiene = () =>
      spawnSync(process.execPath, ["--test", "--test-reporter=tap", hygieneTest], {
        cwd: cloneDir,
        env: childEnv,
        encoding: "utf8",
      });

    const commitFile = (relPath, content, forceAdd = false) => {
      const fullPath = join(cloneDir, relPath);
      mkdirSync(join(fullPath, ".."), { recursive: true });
      writeFileSync(fullPath, content, "utf8");
      git(forceAdd ? ["add", "-f", relPath] : ["add", relPath], cloneDir);
      git(
        ["-c", "user.name=Independent Tester", "-c", "user.email=tester@example.test", "commit", "-q", "-m", "probe"],
        cloneDir,
      );
    };

    const resetClone = () => {
      git(["reset", "--hard", "-q", "HEAD~1"], cloneDir);
      git(["clean", "-fdq"], cloneDir);
    };

    // Baseline must run tests and pass cleanly.
    const baseline = runHygiene();
    assert.equal(baseline.status, 0, `expected baseline hygiene check to pass:\n${baseline.stdout}\n${baseline.stderr}`);
    assert.match(baseline.stdout, /^# pass [1-9]\d*$/m, "baseline hygiene run must execute tests");

    // 1. Adding an IPv4 address must fail.
    commitFile("probe-ipv4.md", `server address ${ipv4Of(198, 51, 100, 42)}\n`);
    const ipv4Run = runHygiene();
    assert.notEqual(ipv4Run.status, 0, "expected hygiene check to fail when an IPv4 address is added");
    assert.match(ipv4Run.stdout, /^# fail [1-9]\d*$/m, "expected at least one failing test for added IPv4");
    resetClone();

    // 2. Adding a listed operator machine name must fail.
    for (const host of [
      joinParts("ma", "c-", "mi", "ni"),
      joinParts("th", "in", "kp", "ad"),
      joinParts("wd", "-", "ub", "un", "tu"),
    ]) {
      commitFile("probe-host.md", `sync runs on ${host}\n`);
      const hostRun = runHygiene();
      assert.notEqual(hostRun.status, 0, "expected hygiene check to fail when a listed machine name is added");
      assert.match(hostRun.stdout, /^# fail [1-9]\d*$/m, "expected at least one failing test for added machine name");
      resetClone();
    }

    // 3. Adding a tracked .wrangler file must fail.
    commitFile(".wrangler/cache/probe.json", '{"probe":true}\n', true);
    const wranglerRun = runHygiene();
    assert.notEqual(wranglerRun.status, 0, "expected hygiene check to fail when a tracked .wrangler file is added");
    assert.match(wranglerRun.stdout, /^# fail [1-9]\d*$/m, "expected at least one failing test for tracked .wrangler file");
    resetClone();
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});
