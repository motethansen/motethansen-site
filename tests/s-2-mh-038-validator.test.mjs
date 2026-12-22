// Independent tests for S-2 / MH-038, written from the acceptance criteria and the public interface only.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { createHash } from "node:crypto";
import { validateDraft } from "../src/botblog/validate.js";

const FEED = new URL("./fixtures/site-feed/", import.meta.url);
const read = p => readFileSync(new URL(p, FEED), "utf8");
const sample = JSON.parse(read("posts/central-bank-tour-example.json"));
const mk = f => { const o = structuredClone(sample); f(o); return o; };
const names = o => validateDraft(o).errors.map(e => e.code ?? e.name ?? e.error ?? e.type);

test("AC1: schema sha256 matches docs/bot-blog.md and is recorded in the README", () => {
  const sha = createHash("sha256").update(readFileSync(new URL("post.v1.json", FEED))).digest("hex");
  const doc = readFileSync(new URL("../docs/bot-blog.md", import.meta.url), "utf8");
  const readme = read("README.md");
  assert.ok(doc.includes(sha), "docs/bot-blog.md pins a different sha256");
  assert.ok(readme.includes(sha), "README does not record the sha256");
  assert.match(readme, /post\.v1/);
  assert.equal(JSON.parse(read("post.v1.json")).properties.schema_version.const, 1);
});

test("AC1: fixtures hold posts and images, no private details", () => {
  assert.ok(readdirSync(new URL("posts/", FEED)).some(f => f.endsWith(".json")));
  assert.ok(readdirSync(new URL("images/", FEED)).some(f => f.endsWith(".png")));
  assert.ok(existsSync(new URL(sample.image.path, FEED)));
  const all = readdirSync(new URL("posts/", FEED)).map(f => read("posts/" + f)).join("\n") + read("README.md");
  assert.doesNotMatch(all, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/, "IP address in fixtures");
  assert.doesNotMatch(all, /\.ts\.net|\.local\b|BEGIN [A-Z ]*PRIVATE KEY|sk-[A-Za-z0-9]{20}/);
});

test("AC2: validateDraft returns {ok, errors[]}", () => {
  const r = validateDraft(sample);
  assert.equal(r.ok, true);
  assert.ok(Array.isArray(r.errors));
  assert.equal(r.errors.length, 0);
  const bad = validateDraft({});
  assert.equal(bad.ok, false);
  assert.ok(bad.errors.length > 0);
});

test("AC2: module contains no eval and no new Function", () => {
  const src = readFileSync(new URL("../src/botblog/validate.js", import.meta.url), "utf8");
  assert.doesNotMatch(src, /\beval\s*\(/);
  assert.doesNotMatch(src, /new\s+Function\b/);
  assert.doesNotMatch(src, /\bFunction\s*\(/);
});

test("AC3: every sample post in fixtures that is not synthetic-invalid is valid", () => {
  for (const f of readdirSync(new URL("posts/", FEED)).filter(f => f.endsWith(".json") && !f.startsWith("synthetic-invalid"))) {
    const r = validateDraft(JSON.parse(read("posts/" + f)));
    assert.equal(r.ok, true, f + " " + JSON.stringify(r.errors));
  }
});

test("AC3: missing approved_at is valid; other missing field fails", () => {
  assert.equal(validateDraft(mk(o => delete o.approved_at)).ok, true);
  for (const k of ["id", "summary", "excerpt", "body_markdown", "citations", "ai_label", "disclaimer", "author_label", "image", "word_count", "schema_version", "slug"]) {
    const r = validateDraft(mk(o => delete o[k]));
    assert.equal(r.ok, false, "missing " + k);
    assert.ok(r.errors.length > 0);
  }
});

test("AC3: failures carry a named error", () => {
  const cases = {
    "missing title": mk(o => delete o.title),
    "http url": mk(o => (o.citations[0].url = "http://example.com/a")),
    "javascript url": mk(o => (o.citations[0].url = "javascript:alert(1)")),
    "bad slug upper": mk(o => (o.slug = "Bad_Slug")),
    "bad slug dashes": mk(o => (o.slug = "a--b")),
    "missing id": mk(o => delete o.id),
    "oversize body": mk(o => (o.body_markdown = "x".repeat(1_000_001))),
  };
  for (const [label, doc] of Object.entries(cases)) {
    const r = validateDraft(doc);
    assert.equal(r.ok, false, label);
    assert.ok(r.errors.length > 0, label);
    for (const e of r.errors) assert.ok(names(doc).every(n => typeof n === "string" && n.length > 0), label + " error has no name: " + JSON.stringify(e));
  }
  assert.ok(names(cases["missing title"]).some(n => /title/i.test(n)));
  assert.ok(names(cases["javascript url"]).some(n => /javascript/i.test(n)));
  assert.ok(names(cases["http url"]).some(n => /https|url/i.test(n)));
  assert.ok(names(cases["bad slug upper"]).some(n => /slug/i.test(n)));
  assert.ok(names(cases["oversize body"]).some(n => /body|long|oversize|size/i.test(n)));
  assert.ok(names(cases["missing id"]).some(n => /required|missing/i.test(n)));
  // distinct names for distinct problems
  assert.notDeepEqual(names(cases["javascript url"]), names(cases["http url"]));
});

test("AC4: slug lengths 1 and 100 valid; 0 and 101 invalid", () => {
  for (const s of ["a", "a".repeat(100), "ab", "reserved", "admin"]) assert.equal(validateDraft(mk(o => (o.slug = s))).ok, true, "slug " + s.slice(0, 10));
  for (const s of ["", "a".repeat(101)]) assert.equal(validateDraft(mk(o => (o.slug = s))).ok, false, "len " + s.length);
  assert.ok(names(mk(o => (o.slug = "a".repeat(101)))).some(n => /slug/i.test(n)));
  assert.ok(names(mk(o => (o.slug = "")))?.length > 0);
});
