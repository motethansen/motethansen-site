/**
 * Independent acceptance tests for story S-2 (MH-049):
 * The public repo and public responses show no infrastructure details.
 *
 * Written strictly from the acceptance criteria and public interfaces.
 * Sensitive patterns and test probes are constructed dynamically so this file
 * introduces no literal addresses, personal paths, or host names into the repo.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { onRequestGet } from "../functions/api/health.js";
import { SYNC_SOURCES, SYNC_PREFIX, SYNC_MAX_AGE_S, computeHealth } from "../shared/health-core.js";
import { makeEnv, makeKV } from "./helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Helpers to assemble test probes and regexes without embedding literal indicators.
const joinDot = (...parts) => parts.join(".");
const joinStr = (...parts) => parts.join("");

const IPV4_RE = /(?<!\d)(?<!\d\.)(\d{1,3}(?:\.\d{1,3}){3})(?:\/(\d{1,2}))?(?!\d|\.\d)/g;

const PERSONAL_PATH_RE = new RegExp(
  [
    joinStr("\\/", "Us", "ers", "\\/[A-Za-z0-9._-]+"),
    joinStr("\\/", "ho", "me", "\\/[A-Za-z0-9._-]+"),
    joinStr("[A-Za-z]:\\\\", "Us", "ers", "\\\\[A-Za-z0-9._-]+"),
    joinStr("~\\/", "Pro", "jects", "\\/"),
    joinStr("~\\/\\.", "ss", "h", "\\/"),
  ].join("|"),
  "g",
);

const MACHINE_PARTS = [
  [joinStr("m", "ac"), joinStr("mi", "ni")],
  [joinStr("m", "ac"), joinStr("bo", "ok")],
  [joinStr("thi", "nk"), joinStr("p", "ad")],
  [joinStr("w", "d"), joinStr("ubu", "ntu")],
];
const MACHINE_RE = new RegExp(
  `(?<![A-Za-z0-9])(?:${MACHINE_PARTS.map((p) => p.join("[-_ ]?")).join("|")})(?![A-Za-z0-9])`,
  "i",
);

const HOST_INFRA_RE = new RegExp(
  [
    joinStr("\\.", "t", "s", "\\.", "n", "e", "t\\b"),
    joinStr("(?<!\\.)\\b(?!env\\.", "lo", "cal\\b)[a-z0-9-]+\\.", "lo", "cal\\b"),
    joinStr("\\b(?:", "laun", "chd", "|", "sys", "temd", "|", "cron", "tab", ")\\b"),
  ].join("|"),
  "i",
);

const ALLOWED_IPV4_FIXTURES = new Map([
  ["tests/admin.test.mjs", new Set([joinDot(1, 2, 3, 4)])],
  ["tests/turnstile.test.mjs", new Set([joinDot(1, 2, 3, 4)])],
  ["tests/articles.test.mjs", new Set([joinDot(8, 8, 8, 8), joinDot(9, 9, 9, 9), joinDot(169, 254, 169, 254)])],
  ["tests/s-11-mh-038-smoke-acceptance.test.mjs", new Set([joinDot(127, 0, 0, 1)])],
  ["tests/smoke-botblog.test.mjs", new Set([joinDot(127, 0, 0, 1)])],
]);

const DETECTOR_TEST_FILES = new Set([
  "tests/mh-038-bot-blog.test.mjs",
  "tests/s-1-bot-blog-validation.test.mjs",
  "tests/s-1-mh-038-acceptance.test.mjs",
  "tests/s-1-mh-038-design-note.test.mjs",
]);

const DETECTOR_REGEX_LITERAL = /\/(?:\\.|[^/\\\n])*\|(?:\\.|[^/\\\n])*\/[gimsuy]*/g;

function git(...args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 });
}

function listTrackedFiles() {
  return git("ls-files", "-z").split("\0").filter(Boolean);
}

function readTrackedText(file) {
  const full = path.join(ROOT, file);
  const stat = fs.lstatSync(full);
  if (stat.isSymbolicLink()) return fs.readlinkSync(full);
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) return ""; // binary asset
  return buf.toString("utf8");
}

function isValidIpv4(addr) {
  const octets = addr.split(".").map(Number);
  return octets.length === 4 && octets.every((o) => Number.isInteger(o) && o >= 0 && o <= 255);
}

function isPrivateOrCgnatIpv4(addr) {
  const [a, b] = addr.split(".").map(Number);
  return (
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 100 && b >= 64 && b <= 127)
  );
}

// ---------------------------------------------------------------------------
// AC-1: Tracked files contain no real IPv4, private range, personal path, or
//       operator machine name (only documented test fixtures/detectors).
// ---------------------------------------------------------------------------

test("S-2 AC-1: tracked files contain no real IPv4 addresses or private network ranges", () => {
  const violations = [];
  for (const file of listTrackedFiles()) {
    const allowed = ALLOWED_IPV4_FIXTURES.get(file);
    const lines = readTrackedText(file).split("\n");
    lines.forEach((line, idx) => {
      for (const m of line.matchAll(IPV4_RE)) {
        const ip = m[1];
        const cidr = m[2];
        if (!isValidIpv4(ip)) continue;
        if (cidr !== undefined || isPrivateOrCgnatIpv4(ip)) {
          violations.push(`${file}:${idx + 1} (private/CIDR)`);
          continue;
        }
        if (!allowed || !allowed.has(ip)) {
          violations.push(`${file}:${idx + 1} (unlisted IPv4)`);
        }
      }
    });
  }
  assert.deepEqual(violations, [], `Unexpected IPv4 or private network range:\n${violations.join("\n")}`);
});

test("S-2 AC-1: tracked files contain no personal filesystem paths", () => {
  const violations = [];
  for (const file of listTrackedFiles()) {
    const lines = readTrackedText(file).split("\n");
    lines.forEach((line, idx) => {
      const cleaned = DETECTOR_TEST_FILES.has(file) ? line.replace(DETECTOR_REGEX_LITERAL, "") : line;
      if (PERSONAL_PATH_RE.test(cleaned)) {
        violations.push(`${file}:${idx + 1}`);
      }
      PERSONAL_PATH_RE.lastIndex = 0;
    });
  }
  assert.deepEqual(violations, [], `Personal filesystem path found:\n${violations.join("\n")}`);
});

test("S-2 AC-1: tracked files contain no operator machine names outside allowed detectors", () => {
  const violations = [];
  for (const file of listTrackedFiles()) {
    if (MACHINE_RE.test(file)) violations.push(`${file}:0`);
    const lines = readTrackedText(file).split("\n");
    lines.forEach((line, idx) => {
      const cleaned = DETECTOR_TEST_FILES.has(file) ? line.replace(DETECTOR_REGEX_LITERAL, "") : line;
      if (MACHINE_RE.test(cleaned)) {
        violations.push(`${file}:${idx + 1}`);
      }
    });
  }
  assert.deepEqual(violations, [], `Operator machine name found:\n${violations.join("\n")}`);
});

// ---------------------------------------------------------------------------
// AC-2: No ignored files are tracked; .wrangler/cache/pages.json is untracked.
// ---------------------------------------------------------------------------

test("S-2 AC-2: git ls-files -ci --exclude-standard prints nothing", () => {
  const output = git("ls-files", "-ci", "--exclude-standard");
  assert.equal(output.trim(), "", `Ignored files still tracked:\n${output}`);
});

test("S-2 AC-2: .wrangler/cache/pages.json and all .wrangler files are removed from the index", () => {
  const indexHits = git("ls-files", "--", ".wrangler", ".wrangler/cache/pages.json").trim();
  assert.equal(indexHits, "", `Tracked .wrangler files remain in index:\n${indexHits}`);

  const headHits = git("ls-tree", "-r", "--name-only", "HEAD", "--", ".wrangler").trim();
  assert.equal(headHits, "", `Tracked .wrangler files remain at HEAD:\n${headHits}`);
});

// ---------------------------------------------------------------------------
// AC-3: The superseded .scrum/ folder is removed.
// ---------------------------------------------------------------------------

test("S-2 AC-3: .scrum/ directory is removed from working tree, index, and HEAD", () => {
  assert.equal(fs.existsSync(path.join(ROOT, ".scrum")), false, ".scrum/ must not exist on disk");
  assert.equal(git("ls-files", "--", ".scrum").trim(), "", ".scrum/ must have no files in index");
  assert.equal(git("ls-tree", "-r", "--name-only", "HEAD", "--", ".scrum").trim(), "", ".scrum/ must not exist at HEAD");
});

// ---------------------------------------------------------------------------
// AC-4: /api/health degraded message for a stale Substack sync names no machine.
// ---------------------------------------------------------------------------

function assertNoInfraDetails(payloadText, context) {
  assert.doesNotMatch(payloadText, MACHINE_RE, `${context}: must not name an operator machine`);
  assert.doesNotMatch(payloadText, HOST_INFRA_RE, `${context}: must not name host/scheduler details`);
  assert.doesNotMatch(payloadText, PERSONAL_PATH_RE, `${context}: must not contain personal paths`);
  for (const m of payloadText.matchAll(IPV4_RE)) {
    assert.ok(!isValidIpv4(m[1]), `${context}: must not contain an IPv4 address`);
  }
}

test("S-2 AC-4: /api/health degraded response for stale Substack syncs names no machine", async () => {
  const nowS = Math.floor(Date.now() / 1000);
  const upArticles = { fetch: async () => new Response("ok", { status: 200 }) };

  const scenarios = [
    {
      label: "va-substack stale by 2h",
      kv: {
        [SYNC_PREFIX + SYNC_SOURCES[0]]: { ts: nowS - SYNC_MAX_AGE_S - 3600, seen: 10 },
        [SYNC_PREFIX + SYNC_SOURCES[1]]: { ts: nowS - 120, seen: 12 },
      },
      expectedStaleCheck: `sync_${SYNC_SOURCES[0]}`,
    },
    {
      label: "ulw-substack stale by 90m",
      kv: {
        [SYNC_PREFIX + SYNC_SOURCES[0]]: { ts: nowS - 120, seen: 10 },
        [SYNC_PREFIX + SYNC_SOURCES[1]]: { ts: nowS - SYNC_MAX_AGE_S - 1800, seen: 12 },
      },
      expectedStaleCheck: `sync_${SYNC_SOURCES[1]}`,
    },
    {
      label: "both Substack syncs never pulled",
      kv: {},
      expectedStaleCheck: `sync_${SYNC_SOURCES[0]}`,
    },
  ];

  for (const sc of scenarios) {
    const env = { ...makeEnv(), ARTICLES: upArticles, SITE_KV: makeKV(sc.kv) };
    const res = await onRequestGet({ env });
    assert.equal(res.status, 200, `${sc.label}: expected 200 JSON health payload`);
    const bodyText = await res.text();
    const data = JSON.parse(bodyText);

    assert.equal(data.status, "degraded", `${sc.label}: status must be degraded`);
    assert.equal(data.checks[sc.expectedStaleCheck], false, `${sc.label}: stale check must be false`);
    assert.ok(Array.isArray(data.errors) && data.errors.length > 0, `${sc.label}: errors must be non-empty`);
    assertNoInfraDetails(bodyText, sc.label);
  }
});

test("S-2 AC-4: computeHealth degraded messages across staleness scales name no machine", () => {
  const nowS = 1_800_000_000;
  const cases = [
    { label: "65 min stale", syncs: { [SYNC_SOURCES[0]]: { ts: nowS - SYNC_MAX_AGE_S - 300 }, [SYNC_SOURCES[1]]: { ts: nowS - 60 } } },
    { label: "5 h stale", syncs: { [SYNC_SOURCES[0]]: { ts: nowS - 5 * 3600 }, [SYNC_SOURCES[1]]: { ts: nowS - 60 } } },
    { label: "3 d stale", syncs: { [SYNC_SOURCES[0]]: { ts: nowS - 72 * 3600 }, [SYNC_SOURCES[1]]: { ts: nowS - 60 } } },
    { label: "never pulled", syncs: { [SYNC_SOURCES[0]]: null, [SYNC_SOURCES[1]]: null } },
  ];

  for (const c of cases) {
    const result = computeHealth(c.syncs, true, nowS);
    assert.equal(result.status, "degraded", `${c.label}: must be degraded`);
    assert.ok(result.errors.length > 0, `${c.label}: must emit degraded error message`);
    assertNoInfraDetails(JSON.stringify(result), c.label);
  }
});

test("S-2 AC-4: /api/health returns up with empty errors when syncs are fresh and service is up", async () => {
  const nowS = Math.floor(Date.now() / 1000);
  const env = {
    ...makeEnv(),
    ARTICLES: { fetch: async () => new Response("ok", { status: 200 }) },
    SITE_KV: makeKV({
      [SYNC_PREFIX + SYNC_SOURCES[0]]: { ts: nowS - 60, seen: 5 },
      [SYNC_PREFIX + SYNC_SOURCES[1]]: { ts: nowS - 60, seen: 5 },
    }),
  };
  const res = await onRequestGet({ env });
  const data = await res.json();
  assert.equal(data.status, "up");
  assert.deepEqual(data.errors, []);
});

// ---------------------------------------------------------------------------
// AC-5: Local hygiene test fails if an IPv4 address, a listed machine name,
//       or a tracked .wrangler file is added.
// ---------------------------------------------------------------------------

function withTempClone(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "s2-mh049-hygiene-"));
  try {
    execFileSync("git", ["clone", "--no-hardlinks", "--quiet", ROOT, dir], { stdio: "pipe" });
    return fn(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function runHygieneTest(repoDir) {
  const env = { ...process.env };
  delete env.NODE_TEST_CONTEXT;
  return spawnSync(process.execPath, ["--test", "tests/repo-hygiene.test.mjs"], {
    cwd: repoDir,
    env,
    encoding: "utf8",
  });
}

test("S-2 AC-5: local hygiene test passes on clean clone and fails when IPv4, machine name, or .wrangler file is added", () => {
  assert.ok(
    fs.existsSync(path.join(ROOT, "tests", "repo-hygiene.test.mjs")),
    "tests/repo-hygiene.test.mjs must exist in local checks",
  );

  // 1. Clean baseline passes (and actually executes the hygiene tests)
  withTempClone((dir) => {
    const res = runHygieneTest(dir);
    assert.equal(res.status, 0, `Baseline hygiene test should pass:\n${res.stdout}\n${res.stderr}`);
    assert.match(res.stdout, /tests [1-9]/, `Expected hygiene tests to execute:\n${res.stdout}`);
  });

  // 2. Adding a tracked file containing an IPv4 address fails
  withTempClone((dir) => {
    const probeIp = joinDot(203, 0, 113, 42);
    const probeFile = path.join(dir, "docs", "probe-ip.txt");
    fs.writeFileSync(probeFile, `endpoint=${probeIp}\n`);
    execFileSync("git", ["add", "docs/probe-ip.txt"], { cwd: dir });

    const res = runHygieneTest(dir);
    assert.notEqual(res.status, 0, "Hygiene test must fail when a tracked file contains an IPv4 address");
    const combined = `${res.stdout}\n${res.stderr}`;
    assert.match(combined, /docs\/probe-ip\.txt/, "Failure output should identify the offending file");
    assert.ok(!combined.includes(probeIp), "Failure output should not leak the matched IPv4 value");
  });

  // 3. Adding a tracked file containing a listed machine name (plain and underscore-joined) fails
  withTempClone((dir) => {
    const plainName = MACHINE_PARTS[0].join("-");
    const probeFile = path.join(dir, "docs", "probe-host.txt");
    fs.writeFileSync(probeFile, `runner=${plainName}\n`);
    execFileSync("git", ["add", "docs/probe-host.txt"], { cwd: dir });

    const resPlain = runHygieneTest(dir);
    assert.notEqual(resPlain.status, 0, "Hygiene test must fail when a tracked file contains a listed machine name");

    const joinedName = `HOST_${MACHINE_PARTS[2].join("_")}_RUNNER`;
    fs.writeFileSync(probeFile, `${joinedName}=1\n`);
    const resJoined = runHygieneTest(dir);
    assert.notEqual(resJoined.status, 0, "Hygiene test must fail on underscore-joined machine names");
  });

  // 4. Adding a tracked .wrangler file fails
  withTempClone((dir) => {
    const wranglerDir = path.join(dir, ".wrangler", "cache");
    fs.mkdirSync(wranglerDir, { recursive: true });
    fs.writeFileSync(path.join(wranglerDir, "pages.json"), '{"account_id":"placeholder"}\n');
    execFileSync("git", ["add", "-f", ".wrangler/cache/pages.json"], { cwd: dir });

    const res = runHygieneTest(dir);
    assert.notEqual(res.status, 0, "Hygiene test must fail when any .wrangler file is tracked");
  });
});
