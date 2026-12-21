// MH-038 / story S-1: acceptance tests for the bot blog design note, written from the criteria.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const DOC = new URL("../docs/bot-blog.md", import.meta.url);
const doc = existsSync(DOC) ? readFileSync(DOC, "utf8") : "";
const flat = doc.replace(/\s+/g, " ");

// sha256 of molbot docs/schemas/post.v1.json, the contract the design pins.
const POST_V1_SHA = "0eb68370e33dc2fc3a44bdc3d07e450ee25ff8f9cd3474fe47a0cc3e481496b1";

/** Data rows of every Markdown table, each as { header, cells, text }. */
function tableRows(md) {
  const rows = [];
  let header = null;
  for (const line of md.split("\n")) {
    if (!line.trim().startsWith("|")) { header = null; continue; }
    const cells = line.trim().replace(/^\||\|$/g, "").split(/(?<!\\)\|/).map(c => c.trim());
    if (cells.every(c => /^:?-+:?$/.test(c))) continue;
    if (!header) header = cells;
    else rows.push({ header, cells, text: cells.join(" | ") });
  }
  return rows;
}

test("AC1: docs/bot-blog.md exists, with no copy at public/docs/bot-blog.md or public/bot-blog.md", () => {
  assert.ok(existsSync(DOC));
  assert.equal(existsSync(new URL("../public/docs/bot-blog.md", import.meta.url)), false);
  assert.equal(existsSync(new URL("../public/bot-blog.md", import.meta.url)), false);
});

test("AC2: names the feed key layout for motethansen.com, derived from molbot's site-feed example", () => {
  assert.match(doc, /molbot\/exports\/sites\/motethansen\.com\//);
  assert.match(doc, /docs\/examples\/site-feed/);
  for (const key of [/index\.json/, /posts\/(<slug>|\{slug\})\.json/, /images\/(<slug>|\{slug\}|<name>)\.png/]) assert.match(doc, key);
});

test("AC2: has a worked example of one post and one image with a concrete slug", () => {
  const posts = [...doc.matchAll(/posts\/([a-z0-9]+(?:-[a-z0-9]+)*)\.json/g)].map(m => m[1]);
  const images = [...doc.matchAll(/images\/([a-z0-9]+(?:-[a-z0-9]+)*)\.png/g)].map(m => m[1]);
  assert.ok(posts.some(s => images.includes(s)), `post slugs ${posts}; image slugs ${images}`);
});

test("AC3: records post.v1, its sha256 and the approved_at relaxation for drafts", () => {
  assert.match(doc, /post\.v1/);
  assert.ok(doc.includes(POST_V1_SHA), "pinned sha256 missing or different from molbot's schema");
  assert.match(flat, /approved_at.{0,120}optional.{0,80}draft|draft.{0,120}approved_at.{0,80}optional/i);
  assert.match(flat, /(single|only|one) (\w+ )?relaxation/i);
});

test("AC4: defines new tables, snapshot vs owner-editable fields and the three statuses", () => {
  assert.match(doc, /CREATE TABLE|new (D1 )?tables?/i);
  assert.match(doc, /snapshot/i);
  assert.match(doc, /owner[- ]editable|editable by the owner|owner may edit|owner can edit|owner fields?/i);
  for (const s of ["draft", "published", "unpublished"]) assert.match(doc, new RegExp(`\\b${s}\\b`));
});

test("AC5: the rules are a table covering all five cases", () => {
  const rows = tableRows(doc);
  const has = (label, ...res) => assert.ok(rows.some(r => res.every(re => re.test(r.text))), `no table row for: ${label}`);
  has("new item -> insert draft", /\bnew\b/i, /insert/i, /draft/i);
  has("changed, unedited draft -> refresh", /change/i, /(not|never|no)\b.*edit|unedited/i, /draft/i, /refresh/i);
  has("changed after edit or publish -> store snapshot and flag", /change/i, /edit/i, /publish/i, /snapshot/i, /newer from molbot/i);
  has("withdrawn -> unpublished, row kept", /withdr/i, /unpublished/i, /kept|keep|retain/i);
  has("failed or empty listing -> no change", /fail/i, /empty/i, /no (state )?change|nothing changes|unchanged/i);
});

test("AC6: fixes disclaimer, AI label and author label wording", () => {
  for (const label of [/disclaimer/i, /ai[ _]label/i, /author[ _]label/i]) {
    const fixed = doc.split("\n").some(l => label.test(l) && /["“`][^"”`]*[A-Za-z]+ [^"”`]*["”`]/.test(l));
    assert.ok(fixed, `no quoted wording on a line naming ${label}`);
  }
});

test("AC6: fixes image storage, size cap, cron schedule and per-run item cap", () => {
  assert.match(doc, /\bR2\b|\bD1\b/);
  assert.match(flat, /\b\d+(\.\d+)? ?(KB|KiB|MB|MiB)\b/);
  assert.match(doc, /(^|[`"\s])(\*(\/\d+)?|\d+([,/-]\d+)*)( +(\*(\/\d+)?|\d+([,/-]\d+)*)){4}([`"\s]|$)/m);
  assert.match(flat, /\b\d+ (items?|posts?)\b.{0,20}\b(per|each|a) run\b|\b(per|each)[- ]run\b.{0,60}\b\d+\b/i);
});

test("AC7: no secret, bucket name, endpoint or machine detail", () => {
  const banned = {
    "storage endpoint": /wasabisys|amazonaws\.com|r2\.cloudflarestorage|\bs3\.[a-z0-9-]+\.[a-z]+/i,
    "known bucket name": /motethansen-media/i,
    "assigned S3 setting": /MOLBOT_S3_\w+\s*[=:]\s*\S+/,
    "access key": /\b(AKIA[0-9A-Z]{16}|[A-Z0-9]{20})\b(?=.*[0-9])|-----BEGIN [A-Z ]*KEY-----/,
    "32-hex account or namespace id": /\b[0-9a-f]{32}\b/i,
    "IP address": /\b\d{1,3}(\.\d{1,3}){3}\b/,
    "machine name": /thinkpad|mac[- ]?mini|macbook|droplet|wd-ubuntu/i,
    "home path": /\/home\/\w+|\/Users\/\w+|~\/\.config/,
  };
  assert.ok(doc.length > 0);
  for (const [what, re] of Object.entries(banned)) assert.doesNotMatch(doc, re, what);
});
