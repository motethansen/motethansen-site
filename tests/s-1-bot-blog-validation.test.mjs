// S-1 / MH-038 independent validation: assertions derived from the acceptance criteria only.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const root = new URL("../", import.meta.url);
const doc = existsSync(new URL("docs/bot-blog.md", root)) ? readFileSync(new URL("docs/bot-blog.md", root), "utf8") : "";
const flat = doc.replace(/\s+/g, " ");

test("S1-AC1 docs/bot-blog.md is tracked and not under public/ (not served)", () => {
  assert.ok(doc.length > 500);
  const tracked = execFileSync("git", ["ls-files", "docs/bot-blog.md"], { cwd: root }).toString().trim();
  assert.equal(tracked, "docs/bot-blog.md");
  assert.equal(existsSync(new URL("public/docs/bot-blog.md", root)), false);
  assert.equal(existsSync(new URL("public/bot-blog.md", root)), false);
});

test("S1-AC2 feed key layout for motethansen.com with a post and an image example", () => {
  assert.match(doc, /motethansen\.com/);
  assert.match(flat, /exports\/sites\/motethansen\.com\//);
  assert.match(doc, /site-feed/);
  assert.match(doc, /index\.json/);
  assert.match(doc, /posts\/<slug>\.json/);
  assert.match(doc, /images\//);
  assert.match(doc, /worked example: one post/i);
  assert.match(doc, /worked example: one image/i);
  assert.match(doc, /```json[\s\S]*"slug"[\s\S]*"image"[\s\S]*```/);
});

test("S1-AC3 pins post.v1 with sha256 and the two relaxations", () => {
  assert.match(doc, /post\.v1/);
  assert.match(doc, /\b[0-9a-f]{64}\b/);
  assert.ok(doc.includes("0eb68370e33dc2fc3a44bdc3d07e450ee25ff8f9cd3474fe47a0cc3e481496b1"));
  assert.match(flat, /approved_at[^.]*optional for drafts/i);
  assert.match(flat, /two relaxations/i);
  assert.match(flat, /unknown fields are accepted and dropped/i);
});

test("S1-AC4 data model: new tables, snapshot vs owner-editable, three statuses", () => {
  assert.match(doc, /bot_posts/);
  assert.match(doc, /bot_images/);
  assert.match(doc, /source snapshot/i);
  assert.match(doc, /owner-editable/i);
  for (const s of ["draft", "published", "unpublished"]) assert.match(doc, new RegExp(`'${s}'`));
  assert.match(doc, /CHECK IN \('draft','published','unpublished'\)/);
});

test("S1-AC5 rules table covers all five situations", () => {
  const rows = doc.split("\n").filter(l => l.trim().startsWith("|"));
  const find = re => rows.find(l => re.test(l));
  assert.ok(find(/new item/i) && /insert as `?draft/i.test(find(/new item/i)));
  const refresh = find(/not edited[^|]*draft/i);
  assert.ok(refresh && /refresh/i.test(refresh));
  const flagged = find(/after an owner edit|once published/i);
  assert.ok(flagged && /newer from molbot/.test(flagged) && /store the snapshot/i.test(flagged) && /unchanged/i.test(flagged));
  const wd = find(/^\|\s*Withdrawn/);
  assert.ok(wd && /published[^|]*becomes[^|]*unpublished/i.test(wd) && /kept/i.test(wd));
  const failed = find(/failed or empty listing/i);
  assert.ok(failed && /no state change/i.test(failed));
});

test("S1-AC6 fixed wording, image storage + cap, cron, per-run cap", () => {
  assert.match(flat, /Disclaimer[^|]*\|\s*"[^"]{20,}"/);
  assert.match(flat, /AI label[^|]*\|\s*"[^"]+"/);
  assert.match(flat, /Author label[^|]*\|\s*"[^"]+"/);
  assert.match(doc, /stored in \*\*R2\*\*/);
  assert.match(doc, /`bot-images\//);
  assert.match(doc, /512 KiB/);
  assert.match(doc, /Cron: `[^`]+`/);
  assert.match(doc, /17 \*\/6 \* \* \*/);
  assert.match(flat, /at most \*\*8 posts\*\*/);
});

test("S1-AC7 no secret, bucket name, endpoint or machine detail", () => {
  assert.doesNotMatch(doc, /AKIA[0-9A-Z]{12,}/);
  assert.doesNotMatch(doc, /-----BEGIN/);
  assert.doesNotMatch(doc, /\bsk-[A-Za-z0-9]{16,}/);
  assert.doesNotMatch(doc, /\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/);
  assert.doesNotMatch(doc, /\.amazonaws\.com|\.r2\.cloudflarestorage\.com|\.digitaloceanspaces\.com|\.tail[0-9a-f]*\.ts\.net|\.local\b/i);
  assert.doesNotMatch(doc, /\/Users\/|\/home\/\w+|mac-?mini|thinkpad|synology|macbook/i);
  // env-var lines must name bindings only, never assign values
  assert.doesNotMatch(doc, /MOLBOT_S3_\w+\s*[=:]\s*\S/);
  // the bucket stays a placeholder
  assert.match(doc, /`<bucket>`/);
  assert.doesNotMatch(doc, /s3:\/\/(?!<)/);
});
