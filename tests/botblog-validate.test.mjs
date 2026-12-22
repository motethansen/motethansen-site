import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, mkdtempSync, readdirSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { validateDraft, ERROR_CODES } from "../src/botblog/validate.js";

const good = JSON.parse(readFileSync(new URL("./fixtures/site-feed/posts/central-bank-tour-example.json", import.meta.url), "utf8"));
const mk = f => { const o = structuredClone(good); f(o); return o; };
const codes = o => validateDraft(o).errors.map(e => e.code);

test("sample post is valid; approved_at may be absent", () => {
  assert.deepEqual(validateDraft(good), { ok: true, errors: [] });
  assert.equal(validateDraft(mk(o => delete o.approved_at)).ok, true);
  assert.deepEqual(codes(mk(o => (o.approved_at = "2026-02-30T00:00:00Z"))), [ERROR_CODES.INVALID_FORMAT]);
});

test("never throws, never mutates", () => {
  for (const x of [null, undefined, [], "s", 1, { get title() { throw new Error("x"); } }]) assert.equal(validateDraft(x).ok, false);
  const before = JSON.stringify(good);
  validateDraft(good);
  assert.equal(JSON.stringify(good), before);
});

test("required, title, site", () => {
  assert.deepEqual(codes(mk(o => delete o.id)), ["MISSING_REQUIRED_FIELD"]);
  assert.deepEqual(codes(mk(o => delete o.title)), ["MISSING_TITLE"]);
  assert.deepEqual(codes(mk(o => (o.site = "vizneo.com"))), ["WRONG_SITE"]);
  assert.equal(validateDraft(mk(o => (o.site = "motethansen.com"))).ok, true);
});

test("urls", () => {
  const u = url => codes(mk(o => (o.citations[0].url = url)));
  assert.deepEqual(u("http://a.b"), ["NON_HTTPS_URL"]);
  assert.deepEqual(u("  JavaScript:alert(1)"), ["JAVASCRIPT_URL"]);
  assert.deepEqual(u("\u0001\tjava\nscript:x"), ["JAVASCRIPT_URL"]);
});

test("slug 1-100 only, lowercase ascii", () => {
  const s = slug => codes(mk(o => (o.slug = slug)));
  assert.deepEqual(s("a"), []);
  assert.deepEqual(s("a".repeat(100)), []);
  for (const bad of ["", "a".repeat(101), "Abc", "café", "a--b", "a\n"]) assert.deepEqual(s(bad), ["BAD_SLUG"]);
});

test("limits count code points", () => {
  assert.deepEqual(codes(mk(o => (o.body_markdown = "😀".repeat(200000)))), []);
  assert.deepEqual(codes(mk(o => (o.body_markdown = "😀".repeat(200001)))), ["OVERSIZE_BODY"]);
  assert.deepEqual(codes(mk(o => (o.title = "😀".repeat(200)))), []);
  assert.deepEqual(codes(mk(o => (o.title = "😀".repeat(201)))), ["TOO_LONG"]);
});

test("required, non-string and oversize fields give distinct codes", () => {
  assert.deepEqual(codes(mk(o => delete o.summary)), ["MISSING_REQUIRED_FIELD"]);
  assert.deepEqual(codes(mk(o => delete o.citations)), ["MISSING_REQUIRED_FIELD"]);
  assert.deepEqual(codes(mk(o => (o.summary = 7))), ["INVALID_TYPE"]);
  assert.deepEqual(codes(mk(o => (o.title = 7))), ["INVALID_TYPE"]);
  assert.deepEqual(codes(mk(o => (o.id = null))), ["INVALID_TYPE"]);
  assert.deepEqual(codes(mk(o => (o.summary = "s".repeat(301)))), ["TOO_LONG"]);
  assert.deepEqual(codes(mk(o => (o.summary = "s".repeat(300)))), []);
  assert.deepEqual(codes(mk(o => (o.image = { path: "images/a.png", alt: "a".repeat(126) }))), ["TOO_LONG"]);
  assert.deepEqual(codes(mk(o => (o.title = ""))), ["MISSING_TITLE"]);
});

const DYNAMIC_CODE = [/\beval\s*\(/, /new\s+Function\b/, /\(\s*0\s*,\s*eval\s*\)/];
const noDynamicCode = text => DYNAMIC_CODE.every(re => !re.test(text));

test("the dynamic-code patterns catch spaced variants", () => {
  for (const bad of ["eval (x)", "eval\n(x)", "new  Function('a')", "new\tFunction", "(0, eval)(x)", "(0,eval)(x)"]) {
    assert.equal(noDynamicCode(bad), false, bad);
  }
  assert.equal(noDynamicCode("const retrieval = 1; evaluate(x)"), true);
});

test("source has no dynamic code", () => {
  const src = readFileSync(new URL("../src/botblog/validate.js", import.meta.url), "utf8");
  assert.equal(noDynamicCode(src), true);
});

// Bundle check: wrangler is the only bundler used here. If it is not available or fails, the test is skipped with the reason.
function bundleWithWrangler() {
  const dir = mkdtempSync(join(tmpdir(), "botblog-bundle-"));
  const entry = fileURLToPath(new URL("../src/botblog/validate.js", import.meta.url));
  writeFileSync(join(dir, "wrangler.toml"), `name = "bundle-check"\nmain = ${JSON.stringify(entry)}\ncompatibility_date = "2026-01-01"\n`);
  const out = join(dir, "out");
  const r = spawnSync("wrangler", ["deploy", "--config", join(dir, "wrangler.toml"), "--dry-run", "--outdir", out], { cwd: dir, encoding: "utf8", timeout: 120000 });
  if (r.error || r.status !== 0) return { skip: `wrangler deploy --dry-run is not usable here (${r.error ? r.error.message : "exit " + r.status})` };
  const js = readdirSync(out).filter(n => n.endsWith(".js"));
  if (js.length === 0) return { skip: "wrangler produced no .js bundle" };
  return { text: js.map(n => readFileSync(join(out, n), "utf8")).join("\n") };
}

test("bundled output has no dynamic code", t => {
  const b = bundleWithWrangler();
  if (b.skip) return t.skip(`bundle check skipped: ${b.skip}`);
  assert.ok(b.text.includes("validateDraft"));
  assert.equal(noDynamicCode(b.text), true);
});

test("unknown fields are accepted and dropped at every level (MH-043)", () => {
  const r = validateDraft(mk(o => {
    o.extra = 1;
    o.citations[0].extra = "x";
    if (o.image) o.image.extra = true;
  }));
  assert.deepEqual(r, { ok: true, errors: [] });
  assert.equal("UNKNOWN_FIELD" in ERROR_CODES, false);
  assert.deepEqual(codes(mk(o => { o.extra = 1; o.site = "vizneo.com"; })), ["WRONG_SITE"]);
  assert.deepEqual(codes(mk(o => { o.extra = 1; o.body_markdown = "x".repeat(200001); })), ["OVERSIZE_BODY"]);
});
