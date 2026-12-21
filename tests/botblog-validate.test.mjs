import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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

test("required, title, unknown, site", () => {
  assert.deepEqual(codes(mk(o => delete o.id)), ["MISSING_REQUIRED_FIELD"]);
  assert.deepEqual(codes(mk(o => delete o.title)), ["MISSING_TITLE"]);
  assert.deepEqual(codes(mk(o => (o.extra = 1))), ["UNKNOWN_FIELD"]);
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

test("source has no dynamic code", () => {
  const src = readFileSync(new URL("../src/botblog/validate.js", import.meta.url), "utf8");
  assert.equal(/eval\(|new Function/.test(src), false);
});
