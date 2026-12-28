// Independent acceptance tests for S-2 (MH-049: public repo and public responses show no infrastructure details).
// Written from the acceptance criteria and public interfaces only.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { onRequestGet as healthGet } from "../functions/api/health.js";
import { SYNC_PREFIX, SYNC_SOURCES } from "../shared/health-core.js";
import { makeKV } from "./helpers.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const BINARY_EXTS = new Set([".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".woff", ".woff2", ".pdf"]);

// Build synthetic probe strings and patterns programmatically so this test file contains no literal
// IPv4 addresses, personal filesystem paths, or operator machine names.
const joinParts = (...parts) => parts.join("");
const joinDots = (...parts) => parts.join(".");

const MACHINE_TOKENS = [
  joinParts("mac", "[- ]?", "mini"),
  joinParts("mac", "[- ]?", "studio"),
  joinParts("mac", "book"),
  joinParts("think", "pad"),
  joinParts("wd", "[-_]?", "ubuntu"),
  joinParts("syn", "ology"),
  joinParts("drop", "let"),
  joinParts("home", "lab"),
  joinParts("prox", "mox"),
  joinParts("true", "nas"),
  joinParts("un", "raid"),
  joinParts("ras", "pi"),
  joinParts("raspberry", "pi"),
];
const MACHINE_RE = new RegExp(`\\b(?:${MACHINE_TOKENS.join("|")})\\b`, "i");

const IPV4_RE = /(?:^|[^0-9.])((?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\/(?:3[0-2]|[12]?\d))?(?=[^0-9.]|$)/g;
const PRIVATE_IPV6_RE = /\b(?:fd[0-9a-f]{2}:|fc[0-9a-f]{2}:|fe80:)[0-9a-f:]*/gi;
const TS_HOST_RE = /\b[a-z0-9-]+\.ts\.net\b/gi;
const LOCAL_HOST_RE = /(?<!\.)\b(?!env\.local\b)[a-z0-9-]+\.local\b/gi;

const USERS_PREFIX = joinParts("/", "Users", "/");
const HOME_PREFIX = joinParts("/", "home", "/");
const WIN_USERS_PREFIX = joinParts("C:", "\\\\", "Users", "\\\\");
const PERSONAL_PATH_RE = new RegExp(`(?:${USERS_PREFIX}|${HOME_PREFIX}|${WIN_USERS_PREFIX})[A-Za-z][A-Za-z0-9._-]+`, "g");

function git(args, cwd = ROOT) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function trackedFiles(cwd = ROOT) {
  const out = git(["ls-files", "-z"], cwd);
  return out ? out.split("\0").filter(Boolean) : [];
}

function makeHealthEnv({ kvSeed = {}, articlesOk = true } = {}) {
  return {
    SITE_KV: makeKV(kvSeed),
    ARTICLES: {
      fetch: async () => new Response(articlesOk ? JSON.stringify({ articles: [] }) : "err", { status: articlesOk ? 200 : 503 }),
    },
  };
}

// --- AC 1: Tracked files at HEAD have no real IPv4, private network range, personal path, or machine name ---

test("S2-AC1 tracked non-test files at HEAD contain no IPv4 addresses or private network ranges", () => {
  const hits = [];
  for (const rel of trackedFiles()) {
    if (rel.startsWith("tests/") || BINARY_EXTS.has(extname(rel).toLowerCase())) continue;
    const text = readFileSync(join(ROOT, rel), "utf8");
    const ipMatches = text.match(IPV4_RE) || [];
    const ipv6Matches = text.match(PRIVATE_IPV6_RE) || [];
    const tsMatches = text.match(TS_HOST_RE) || [];
    for (const m of [...ipMatches, ...ipv6Matches, ...tsMatches]) {
      hits.push(`${rel}: ${m.trim()}`);
    }
  }
  assert.deepEqual(hits, [], `Unexpected network addresses in tracked non-test files:\n${hits.join("\n")}`);
});

test("S2-AC1 tracked files at HEAD contain no personal filesystem paths", () => {
  const hits = [];
  for (const rel of trackedFiles()) {
    if (BINARY_EXTS.has(extname(rel).toLowerCase())) continue;
    const text = readFileSync(join(ROOT, rel), "utf8");
    for (const m of text.match(PERSONAL_PATH_RE) || []) {
      hits.push(`${rel}: ${m}`);
    }
  }
  assert.deepEqual(hits, [], `Unexpected personal filesystem paths in tracked files:\n${hits.join("\n")}`);
});

test("S2-AC1 tracked non-test files at HEAD contain no operator machine names or .local hostnames", () => {
  const hits = [];
  for (const rel of trackedFiles()) {
    if (rel.startsWith("tests/") || BINARY_EXTS.has(extname(rel).toLowerCase())) continue;
    const text = readFileSync(join(ROOT, rel), "utf8");
    const machineMatch = text.match(MACHINE_RE);
    if (machineMatch) hits.push(`${rel}: machine=${machineMatch[0]}`);
    const localMatch = text.match(LOCAL_HOST_RE);
    if (localMatch) hits.push(`${rel}: local=${localMatch[0]}`);
  }
  assert.deepEqual(hits, [], `Unexpected operator machine names in tracked non-test files:\n${hits.join("\n")}`);
});

// --- AC 2: git ls-files -ci --exclude-standard prints nothing; .wrangler/cache/pages.json untracked ---

test("S2-AC2 git ls-files -ci --exclude-standard prints nothing and no .wrangler file is tracked", () => {
  const ignoredTracked = git(["ls-files", "-ci", "--exclude-standard"]).trim();
  assert.equal(ignoredTracked, "", `Ignored files still tracked in index:\n${ignoredTracked}`);

  const wranglerTracked = trackedFiles().filter((f) => f === ".wrangler" || f.startsWith(".wrangler/"));
  assert.deepEqual(wranglerTracked, [], `Tracked .wrangler files found: ${wranglerTracked.join(", ")}`);

  const ignoreCheck = spawnSync("git", ["check-ignore", "-q", ".wrangler/cache/pages.json"], { cwd: ROOT });
  assert.equal(ignoreCheck.status, 0, ".wrangler/cache/pages.json should be ignored by git");
});

// --- AC 3: Superseded .scrum/ folder is removed ---

test("S2-AC3 superseded .scrum/ folder is removed from index and working tree", () => {
  const scrumTracked = trackedFiles().filter((f) => f === ".scrum" || f.startsWith(".scrum/"));
  assert.deepEqual(scrumTracked, [], `Tracked .scrum files found: ${scrumTracked.join(", ")}`);
  assert.equal(existsSync(join(ROOT, ".scrum")), false, ".scrum/ directory must not exist");
});

// --- AC 4: /api/health degraded message for stale Substack sync names no machine ---

test("S2-AC4 /api/health degraded response for stale Substack sync names no machine, IP, or path", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const staleSec = nowSec - 4 * 3600;
  const freshSec = nowSec - 60;

  // One source stale, others fresh
  const oneStaleSeed = {};
  SYNC_SOURCES.forEach((src, idx) => {
    oneStaleSeed[SYNC_PREFIX + src] = { ts: idx === 0 ? staleSec : freshSec, seen: 5, inserted: 0, updated: 0, skipped: 0 };
  });

  // All sources stale
  const allStaleSeed = {};
  for (const src of SYNC_SOURCES) {
    allStaleSeed[SYNC_PREFIX + src] = { ts: nowSec - 48 * 3600, seen: 2, inserted: 0, updated: 0, skipped: 0 };
  }

  for (const [label, seed] of [
    ["one-stale", oneStaleSeed],
    ["all-stale", allStaleSeed],
    ["never-synced", {}],
  ]) {
    const res = await healthGet({ env: makeHealthEnv({ kvSeed: seed, articlesOk: true }) });
    assert.equal(res.status, 200, `${label}: expected HTTP 200`);
    const raw = await res.text();
    const body = JSON.parse(raw);

    assert.equal(body.status, "degraded", `${label}: expected degraded status`);
    assert.ok(Array.isArray(body.errors) && body.errors.length > 0, `${label}: expected non-empty errors array`);

    assert.doesNotMatch(raw, MACHINE_RE, `${label}: response must not name an operator machine: ${raw}`);
    assert.doesNotMatch(raw, IPV4_RE, `${label}: response must not contain an IPv4 address: ${raw}`);
    assert.doesNotMatch(raw, PERSONAL_PATH_RE, `${label}: response must not contain a personal path: ${raw}`);
    assert.doesNotMatch(raw, LOCAL_HOST_RE, `${label}: response must not contain a .local hostname: ${raw}`);
    assert.doesNotMatch(raw, TS_HOST_RE, `${label}: response must not contain a Tailscale hostname: ${raw}`);
    assert.doesNotMatch(raw, /\b(?:ssh|launchd|systemd|crontab)\b/i, `${label}: response must not expose host scheduler/transport: ${raw}`);
  }
});

test("S2-AC4 /api/health returns up with no errors when all Substack syncs are fresh and service is up", async () => {
  const nowSec = Math.floor(Date.now() / 1000);
  const freshSeed = {};
  for (const src of SYNC_SOURCES) {
    freshSeed[SYNC_PREFIX + src] = { ts: nowSec - 120, seen: 10, inserted: 0, updated: 0, skipped: 0 };
  }
  const res = await healthGet({ env: makeHealthEnv({ kvSeed: freshSeed, articlesOk: true }) });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "up");
  assert.deepEqual(body.errors, []);
});

// --- AC 5: Local hygiene test fails if an IPv4 address, a listed machine name, or a tracked .wrangler file is added ---

function withTempClone(fn) {
  const dir = mkdtempSync(join(tmpdir(), "mh049-s2-"));
  try {
    execFileSync("git", ["clone", "--quiet", "--no-hardlinks", ROOT, dir], { encoding: "utf8" });
    return fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runHygieneCheck(repoDir) {
  const testPath = join(repoDir, "tests", "repo-hygiene.test.mjs");
  assert.equal(existsSync(testPath), true, "Expected local hygiene test tests/repo-hygiene.test.mjs to exist");
  const cleanEnv = { ...process.env };
  delete cleanEnv.NODE_TEST_CONTEXT;
  delete cleanEnv.CI_RAN_LOG;
  return spawnSync(process.execPath, ["--test", testPath], { cwd: repoDir, env: cleanEnv, encoding: "utf8" });
}

function commitMutation(repoDir, relPath, content, forceAdd = false) {
  const full = join(repoDir, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, "utf8");
  execFileSync("git", forceAdd ? ["add", "-f", relPath] : ["add", relPath], { cwd: repoDir });
  execFileSync(
    "git",
    ["-c", "user.name=tester", "-c", "user.email=tester@example.test", "commit", "-q", "-m", "synthetic mutation"],
    { cwd: repoDir },
  );
}

test("S2-AC5 local hygiene test passes on clean repo and fails when an IPv4 address is added", () => {
  withTempClone((dir) => {
    const base = runHygieneCheck(dir);
    assert.equal(base.status, 0, `Baseline hygiene test should pass:\n${base.stdout}\n${base.stderr}`);

    const syntheticIp = joinDots("10", "42", "0", "7");
    commitMutation(dir, "docs/synthetic-ip-probe.md", `Host address: ${syntheticIp}\n`);

    const after = runHygieneCheck(dir);
    assert.notEqual(after.status, 0, `Hygiene test must fail when a tracked file adds an IPv4 address:\n${after.stdout}\n${after.stderr}`);
  });
});

test("S2-AC5 local hygiene test fails when a listed machine name is added", () => {
  withTempClone((dir) => {
    const syntheticHost = joinParts("mac", "-", "mini");
    commitMutation(dir, "docs/synthetic-host-probe.md", `Runs on the ${syntheticHost} box.\n`);

    const after = runHygieneCheck(dir);
    assert.notEqual(after.status, 0, `Hygiene test must fail when a tracked file adds a machine name:\n${after.stdout}\n${after.stderr}`);
  });
});

test("S2-AC5 local hygiene test fails when a tracked .wrangler file is added", () => {
  withTempClone((dir) => {
    commitMutation(dir, ".wrangler/cache/pages.json", '{"account_id":"synthetic"}\n', true);

    const after = runHygieneCheck(dir);
    assert.notEqual(after.status, 0, `Hygiene test must fail when a tracked .wrangler file is added:\n${after.stdout}\n${after.stderr}`);
  });
});
