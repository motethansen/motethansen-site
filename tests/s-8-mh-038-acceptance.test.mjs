// S-8 acceptance (independent): deploy notes and repo hygiene for MH-038.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("..", import.meta.url).pathname;
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const DOC = read("docs/bot-blog-deploy.md");

function walk(dir, out = []) {
  for (const n of readdirSync(dir)) {
    if (n === "node_modules" || n === ".git" || n === ".wrangler") continue;
    const p = join(dir, n);
    statSync(p).isDirectory() ? walk(p, out) : out.push(p);
  }
  return out;
}
const idx = (re) => { const m = re.exec(DOC); return m ? m.index : -1; };

test("S-8 #4: deploy doc lists the owner steps in order", () => {
  const order = [/Confirm the R2 bucket/i, /read-only Wasabi/i, /Add the secrets/i, /Merge the PR/i, /\*\*D1 migration/i, /^\s+bash deploy\.sh$/m, /Check with curl/i, /publish the first post/i];
  const pos = order.map(idx);
  pos.forEach((p, i) => assert.ok(p >= 0, `missing step ${order[i]}`));
  for (let i = 1; i < pos.length; i++) assert.ok(pos[i] > pos[i - 1], `step ${order[i]} out of order`);
});

test("S-8 #4: doc covers /blog, 404 slug, vizneo /blog, /writing and content-type", () => {
  for (const re of [/\/blog\b/, /404/, /vizneo/i, /\/writing/, /content-type/i, /from `?main`?/]) assert.match(DOC, re);
});

test("S-8 #4: doc is consistent with deploy.sh about the remote migration", () => {
  const sh = read("deploy.sh");
  assert.match(sh, /d1 migrations apply .*--remote/);
  assert.match(DOC, /deploy\.sh/);
});

test("S-8 #5: deploy doc has no secret, key, ip, endpoint or machine detail", () => {
  assert.doesNotMatch(DOC, /AKIA[0-9A-Z]{12,}/);
  assert.doesNotMatch(DOC, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  assert.doesNotMatch(DOC, /wasabisys\.com/i);
  assert.doesNotMatch(DOC, /https?:\/\/(?!<)[a-z0-9.-]+\.[a-z]{2,}/i, "concrete URL in deploy doc");
  assert.doesNotMatch(DOC, /\b[0-9a-f]{32}\b/i);
  assert.doesNotMatch(DOC, /\.(local|lan|ts\.net)\b/i);
  assert.doesNotMatch(DOC, /\/Users\/|\/home\//);
});

// Deploy-like call scan. Detects, in string form and in argument-array form (execFileSync("wrangler", ["deploy", ...])):
// `wrangler deploy`, `wrangler secret`, `wrangler d1 migrations apply ... --remote`, any `--remote`, `deploy.sh` and `pages deploy`.
// Comment-only lines are ignored. DEPLOY_ALLOWLIST holds the one documented exception: the LOCAL bundle check in
// tests/botblog-validate.test.mjs (`deploy --dry-run --outdir <tmp>`: uploads nothing, needs no login) and the skip message naming it.
const DEPLOY_PATTERNS = [
  /\bwrangler\s+(deploy|secret|pages\s+deploy)\b/,
  /\bwrangler\s+d1\s+migrations\s+apply\b[^\n]*--remote/,
  /--remote\b/,
  /\bdeploy\.sh\b/,
  /\bpages\s+deploy\b/,
  /["'`]pages["'`]\s*,\s*["'`]deploy["'`]/,
  // array form: an element that is exactly deploy / secret, e.g. ["deploy", ...]
  /(?:[\[,]|^)\s*["'`](?:deploy|secret)["'`]\s*(?:,|\])/,
];
const DEPLOY_ALLOWLIST = [{
  file: "tests/botblog-validate.test.mjs",
  line: /^\s*const r = spawnSync\("wrangler", \["deploy", "--config", join\(dir, "wrangler\.toml"\), "--dry-run", "--outdir", out\], |wrangler deploy --dry-run is not usable here/,
}];

function deployHits(file, text) {
  const rule = DEPLOY_ALLOWLIST.find((a) => a.file === file);
  const lines = text.split("\n").map((l) => (/^\s*(\/\/|#|\*|\/\*)/.test(l) ? "" : l));
  // a call split over lines: also test each line joined with the previous one
  const hits = new Set();
  lines.forEach((l, i) => {
    const joined = (i > 0 ? lines[i - 1] + " " : "") + l;
    if (rule && rule.line.test(l)) return;
    if (DEPLOY_PATTERNS.some((re) => re.test(l)) || DEPLOY_PATTERNS[5].test(joined)) hits.add(i + 1);
  });
  return [...hits].map((n) => `${file}:${n}`);
}

test("S-8 #3: no script or test invokes deploy, secret, --remote, pages deploy or deploy.sh (only the local --dry-run bundle check)", () => {
  const self = "tests/s-8-mh-038-acceptance.test.mjs";
  const hits = [];
  for (const dir of ["tests", "scripts"]) for (const abs of walk(join(ROOT, dir))) {
    const f = abs.slice(ROOT.length);
    if (f === self || !/\.(m?js|py|sh)$/.test(f)) continue;
    hits.push(...deployHits(f, readFileSync(abs, "utf8")));
  }
  assert.deepEqual(hits, []);
});

test("S-8 #3: the allowlist is exactly the dry-run bundle check and that file really passes --dry-run", () => {
  assert.equal(DEPLOY_ALLOWLIST.length, 1);
  const t = read("tests/botblog-validate.test.mjs");
  const calls = t.split("\n").filter((l) => /spawnSync\("wrangler"/.test(l));
  assert.equal(calls.length, 1);
  assert.ok(DEPLOY_ALLOWLIST[0].line.test(calls[0]));
  assert.match(calls[0], /"--dry-run", "--outdir"/);
  assert.doesNotMatch(t, /--remote/);
});

test("S-8 #3: the scan catches array-form deploy, secret and a --remote migration in fixtures", () => {
  const f = "tests/fixture.mjs";
  assert.equal(deployHits(f, `execFileSync('wrangler', ['deploy', '--config', 'x'])`).length, 1);
  assert.equal(deployHits(f, `spawnSync("wrangler", ["secret", "put", "K"])`).length, 1);
  assert.equal(deployHits(f, `execFileSync("wrangler", ["d1", "migrations", "apply", "db", "--remote"])`).length, 1);
  assert.ok(deployHits(f, `execFileSync("wrangler", [\n "pages",\n "deploy",\n "dist"])`).length >= 1);
  assert.equal(deployHits(f, `execSync("npx wrangler deploy")`).length, 1);
  assert.equal(deployHits(f, `run("bash deploy.sh")`).length, 1);
  assert.deepEqual(deployHits(f, `execFileSync("wrangler", ["d1", "migrations", "apply", "db", "--local"])`), []);
  assert.deepEqual(deployHits(f, `// wrangler deploy is never called`), []);
  // the allowlist is narrow: the same call elsewhere, or without --dry-run, is a hit
  const call = read("tests/botblog-validate.test.mjs").split("\n").find((l) => /spawnSync\("wrangler"/.test(l));
  assert.deepEqual(deployHits("tests/botblog-validate.test.mjs", call), []);
  assert.equal(deployHits("tests/other.test.mjs", call).length, 1);
  assert.equal(deployHits("tests/botblog-validate.test.mjs", call.replace('"--dry-run", ', "")).length, 1);
});

// Scope: the MOLBOT FEED side only (the Wasabi bucket, endpoint and keys, read from the five MOLBOT_S3_* binding names).
// The detectors live in tests/botblog/no-secrets.test.mjs (all tracked files, wrangler.toml, .dev.vars): a non-empty value for any
// MOLBOT_S3_* name, a Wasabi hostname, an AKIA/ASIA key id, a 40-character secret assigned to a secret-like name.
// They are referenced, not duplicated: this test fails if that file loses one of them.
// The site's own media bucket binding (MEDIA) in workers/articles/wrangler.toml is pre-existing and by design; it is not checked here.
test("S-8 #2: the MOLBOT feed scan covers all five MOLBOT_S3_* names; the MEDIA binding is by design", () => {
  const ns = read("tests/botblog/no-secrets.test.mjs");
  for (const n of ["ENDPOINT", "BUCKET", "REGION", "ACCESS_KEY_ID", "SECRET_ACCESS_KEY"]) assert.ok(ns.includes(`'${n}'`), `no-secrets scan lost ${n}`);
  for (const frag of ["wasabi", "AK", "AS", "secretAssign", "bindingAssign", ".dev.vars", "wrangler.toml", "git', ['ls-files'"]) assert.ok(ns.includes(frag), `no-secrets scan lost ${frag}`);
  assert.match(read("workers/articles/wrangler.toml"), /binding\s*=\s*"MEDIA"/);
});

test("S-8 #2: the Worker has no cron beyond the documented schedule and no public R2 domain", () => {
  const toml = read("workers/articles/wrangler.toml");
  assert.match(toml, /17 \*\/6 \* \* \*/);
  assert.doesNotMatch(toml, /r2\.dev|custom_domain/i);
});

test("S-8 CLAUDE.md: no GitHub Actions workflows", () => {
  assert.throws(() => readdirSync(join(ROOT, ".github/workflows")));
});
