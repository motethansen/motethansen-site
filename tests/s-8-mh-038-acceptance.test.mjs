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

test("S-8 #3: no script or test invokes deploy, secret put, remote migrations or deploy.sh", () => {
  const self = "s-8-mh-038-acceptance.test.mjs";
  const bad = /(^|[\s"'`;&|(])(npx\s+)?wrangler\s+(deploy|secret\s+put|pages\s+deploy|d1\s+migrations\s+apply[^\n]*--remote)|bash\s+(\.\/)?deploy\.sh|\bexecSync\(["'`]\.?\/?deploy\.sh|spawn\w*\(["'`](bash|sh)["'`],\s*\[["'`]deploy\.sh/;
  const hits = [];
  for (const dir of ["tests", "scripts"]) for (const f of walk(join(ROOT, dir))) {
    if (f.endsWith(self) || !/\.(m?js|py|sh)$/.test(f)) continue;
    readFileSync(f, "utf8").split("\n").forEach((l, i) => {
      if (/^\s*(\/\/|#)/.test(l)) return;
      if (bad.test(l) && !/skip|dry-run/i.test(l)) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test("S-8 #2: no secrets, bucket names or endpoints in tracked source", () => {
  const hits = [];
  for (const dir of ["src", "functions", "workers/articles/src", "shared", "docs"]) {
    let files = []; try { files = walk(join(ROOT, dir)); } catch { continue; }
    for (const f of files) {
      if (!/\.(m?js|md|toml|json|sql)$/.test(f)) continue;
      const t = readFileSync(f, "utf8");
      if (/AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY|s3\.[a-z0-9-]*\.wasabisys\.com/.test(t)) hits.push(f);
    }
  }
  assert.deepEqual(hits, []);
});

test("S-8 #2: the Worker has no cron beyond the documented schedule and no public R2 domain", () => {
  const toml = read("workers/articles/wrangler.toml");
  assert.match(toml, /17 \*\/6 \* \* \*/);
  assert.doesNotMatch(toml, /r2\.dev|custom_domain/i);
});

test("S-8 CLAUDE.md: no GitHub Actions workflows", () => {
  assert.throws(() => readdirSync(join(ROOT, ".github/workflows")));
});
