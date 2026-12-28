import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DOC_PATH = path.join(REPO_ROOT, "docs", "bot-blog.md");

// Authoritative sha256 of molbot's docs/schemas/post.v1.json
const EXPECTED_POST_V1_SHA256 =
  "0eb68370e33dc2fc3a44bdc3d07e450ee25ff8f9cd3474fe47a0cc3e481496b1";

// The KV and D1 ids, read from the config files that are their one home.
function resourceIds() {
  const ids = ["wrangler.toml", "workers/articles/wrangler.toml"].flatMap((file) =>
    [...fs.readFileSync(path.join(REPO_ROOT, file), "utf8").matchAll(/^\s*(?:id|database_id)\s*=\s*"([^"]+)"/gm)]
      .map((match) => match[1].toLowerCase())
  );
  assert.ok(ids.length >= 2, "expected KV and D1 ids in the wrangler config");
  return ids;
}

function readDoc() {
  return fs.readFileSync(DOC_PATH, "utf8");
}

function extractMarkdownTables(markdown) {
  const lines = markdown.split(/\r?\n/);
  const tables = [];
  let current = [];

  for (const line of lines) {
    if (/^\s*\|.*\|\s*$/.test(line)) {
      current.push(line.trim());
    } else {
      if (current.length >= 3 && /^\|[\s:-]+(?:\|[\s:-]+)+\|$/.test(current[1])) {
        tables.push({
          header: current[0],
          rows: current.slice(2),
          raw: current.join("\n"),
        });
      }
      current = [];
    }
  }
  if (current.length >= 3 && /^\|[\s:-]+(?:\|[\s:-]+)+\|$/.test(current[1])) {
    tables.push({
      header: current[0],
      rows: current.slice(2),
      raw: current.join("\n"),
    });
  }
  return tables;
}

test("AC-1: docs/bot-blog.md exists as a non-empty markdown doc and is not in static deploy output", () => {
  assert.equal(fs.existsSync(DOC_PATH), true, "docs/bot-blog.md must exist");
  const stat = fs.statSync(DOC_PATH);
  assert.equal(stat.isFile(), true, "docs/bot-blog.md must be a regular file");

  const doc = readDoc();
  assert.ok(doc.trim().length > 200, "docs/bot-blog.md should contain substantive content");
  assert.match(doc, /^#\s+\S+/m, "docs/bot-blog.md should have a markdown heading");

  // Must not be placed in Pages static output directory
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, "public", "bot-blog.md")),
    false,
    "bot-blog.md must not be in public/"
  );
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, "public", "docs", "bot-blog.md")),
    false,
    "docs/bot-blog.md must not be mirrored in public/docs/"
  );
  const wrangler = fs.readFileSync(path.join(REPO_ROOT, "wrangler.toml"), "utf8");
  assert.match(
    wrangler,
    /pages_build_output_dir\s*=\s*"public"/,
    "Pages build output directory should remain public/"
  );
});

test("AC-2: names the feed key layout for motethansen.com derived from molbot docs/examples/site-feed with worked post and image example", () => {
  const doc = readDoc();

  assert.match(
    doc,
    /docs\/examples\/site-feed/i,
    "must reference molbot's docs/examples/site-feed"
  );
  assert.match(
    doc,
    /motethansen\.com/,
    "must name the site motethansen.com"
  );

  // Feed key layout derived from site-feed: index.json, posts/<slug>.json, images/<slug>.png under motethansen.com
  assert.match(
    doc,
    /motethansen\.com\/(?:[^\s`"'|]*\/)?index\.json|motethansen\.com\/[\s\S]{0,400}index\.json/,
    "must name index.json in the motethansen.com feed key layout"
  );
  assert.match(
    doc,
    /posts\/(?:<[^>]+>|\{[^}]+\}|[a-z0-9-]+)\.json/,
    "must name the posts/<slug>.json key pattern"
  );
  assert.match(
    doc,
    /images\/(?:<[^>]+>|\{[^}]+\}|[a-z0-9-]+)\.png/,
    "must name the images/<slug>.png key pattern"
  );

  // Worked example: at least one concrete post key and one concrete image key (not bare <slug> placeholder)
  const postMatches = [...doc.matchAll(/posts\/([a-z0-9]+(?:-[a-z0-9]+)*)\.json/g)]
    .map((m) => m[1])
    .filter((slug) => slug !== "slug");
  const imageMatches = [...doc.matchAll(/images\/([a-z0-9]+(?:-[a-z0-9]+)*)\.(?:png|jpe?g|webp)/g)]
    .map((m) => m[1])
    .filter((slug) => slug !== "slug");

  assert.ok(
    postMatches.length > 0,
    "must include a worked example with a concrete post key (posts/<concrete-slug>.json)"
  );
  assert.ok(
    imageMatches.length > 0,
    "must include a worked example with a concrete image key (images/<concrete-slug>.png)"
  );

  // Verify at least one worked-example slug pairs a post and an image
  const postSet = new Set(postMatches);
  const sharedSlugs = imageMatches.filter((s) => postSet.has(s));
  assert.ok(
    sharedSlugs.length > 0,
    `worked example should pair a concrete post and image (posts: ${[...postSet].join(", ")}; images: ${imageMatches.join(", ")})`
  );
});

test("AC-3: records pinned post.v1 version and sha256, and the single relaxation (approved_at optional for drafts)", () => {
  const doc = readDoc();

  assert.match(doc, /\bpost\.v1\b/, "must name post.v1");
  assert.match(
    doc,
    /schema_version[\s`"'=:]*1|post\.v1\b/,
    "must record the pinned post.v1 version"
  );
  assert.match(
    doc.toLowerCase(),
    new RegExp(`\\b${EXPECTED_POST_V1_SHA256}\\b`),
    `must record the exact sha256 of molbot's post.v1.json (${EXPECTED_POST_V1_SHA256})`
  );

  // Single relaxation: approved_at optional/nullable for drafts
  assert.match(
    doc,
    /\bapproved_at\b/,
    "must name approved_at for the contract relaxation"
  );
  assert.match(
    doc,
    /approved_at[^\n]{0,160}(?:optional|nullable|null|omit|omitted|absent|not required)[^\n]{0,160}draft|(?:optional|nullable|null|omit|omitted|absent|not required)[^\n]{0,160}approved_at[^\n]{0,160}draft|draft[^\n]{0,160}approved_at[^\n]{0,160}(?:optional|nullable|null|omit|omitted|absent|not required)/i,
    "must state that approved_at is optional/nullable for drafts"
  );
  assert.match(
    doc,
    /(?:single|only|sole|one)\s+(?:contract\s+)?relaxation|relax(?:ation|es|ed)\s+only|no\s+other\s+(?:contract\s+)?relaxation/i,
    "must record that this is the single relaxation"
  );
});

test("AC-4: defines data model with new tables, source snapshot vs owner-editable fields, and draft/published/unpublished statuses", () => {
  const doc = readDoc();

  // New tables: accept either SQL CREATE TABLE statements or markdown headings naming
  // snake_case tables immediately followed by a markdown column definition table.
  const ddlTables = [
    ...doc.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"']?([a-z][a-z0-9_]*)[`"']?/gi),
  ].map((m) => m[1].toLowerCase());

  const mdHeadingTables = [
    ...doc.matchAll(
      /^#{2,4}\s+`([a-z][a-z0-9_]*)`\s*\n+(?:\|[^\n]*\bColumn\b[^\n]*\|\n\|[\s:-]+(?:\|[\s:-]+)+\|)/gim
    ),
  ].map((m) => m[1].toLowerCase());

  const newTables = [...new Set([...ddlTables, ...mdHeadingTables])].filter(
    (t) => t !== "articles"
  );

  assert.ok(
    newTables.length >= 2,
    `must define new tables in the data model (found: ${newTables.join(", ") || "none"})`
  );

  // Source snapshot vs owner-editable field distinction
  assert.match(
    doc,
    /source\s+snapshot|molbot(?:'s|’s)?\s+source|snapshot\s+field/i,
    "must identify which fields are molbot's source snapshot"
  );
  assert.match(
    doc,
    /owner[- ]editable|owner\s+field|editable\s+by\s+(?:the\s+)?owner/i,
    "must identify which fields are owner-editable"
  );

  // All three status values: draft, published, unpublished
  assert.match(doc, /\bdraft\b/i, "must define status value 'draft'");
  assert.match(doc, /\bpublished\b/i, "must define status value 'published'");
  assert.match(doc, /\bunpublished\b/i, "must define status value 'unpublished'");

  // Ensure all three appear together in a status constraint or definition
  assert.match(
    doc,
    /draft[\s\S]{0,60}published[\s\S]{0,60}unpublished|CHECK\s*\([^)]*draft[^)]*published[^)]*unpublished[^)]*\)/i,
    "must enumerate status values draft, published, and unpublished together"
  );
});

test("AC-5: states all five ingest/withdraw/edit rules in a markdown table", () => {
  const doc = readDoc();
  const tables = extractMarkdownTables(doc);
  assert.ok(tables.length > 0, "docs/bot-blog.md must contain markdown tables");

  const ruleChecks = [
    {
      name: "new item -> insert draft",
      test: (row) => /\bnew\b/i.test(row) && /\binsert\b|\bcreate\b/i.test(row) && /\bdraft\b/i.test(row),
    },
    {
      name: "changed item (unedited draft) -> refresh",
      test: (row) =>
        /(?:changed|updated|modified)/i.test(row) &&
        /(?:not\s+edited|unedited|no\s+owner\s+edit|owner\s+has\s+not\s+edited)/i.test(row) &&
        /\bdraft\b/i.test(row) &&
        /(?:refresh|overwrite|update\s+both|replace)/i.test(row),
    },
    {
      name: "changed item (owner edited or published) -> store snapshot & flag 'newer from molbot' without changing owner fields",
      test: (row) =>
        /(?:changed|updated|modified)/i.test(row) &&
        /(?:owner\s+edit|edited|published)/i.test(row) &&
        /(?:snapshot|source)/i.test(row) &&
        /newer[\s_-]from[\s_-]molbot/i.test(row) &&
        /(?:without\s+chang|preserve|keep|untouched|do\s+not\s+(?:change|overwrite|touch)|leave\s+owner)/i.test(row),
    },
    {
      name: "withdrawn -> published becomes unpublished and row + edits kept",
      test: (row) =>
        /(?:withdrawn|missing\s+from\s+index|removed)/i.test(row) &&
        /\bunpublished\b/i.test(row) &&
        /(?:kept|keep|preserve|retain|not\s+deleted)/i.test(row),
    },
    {
      name: "failed or empty listing -> no state change",
      test: (row) =>
        /(?:failed|error|unreachable)/i.test(row) &&
        /\bempty\b/i.test(row) &&
        /(?:no\s+(?:state\s+)?change|no-op|unchanged|untouched|keep\s+existing)/i.test(row),
    },
  ];

  // Find a single rules table that contains all 5 rules (or report which rules are missing in the best matching table)
  let bestTable = null;
  let bestMissing = ruleChecks.map((r) => r.name);

  for (const table of tables) {
    const missing = ruleChecks
      .filter((check) => !table.rows.some((row) => check.test(row)))
      .map((check) => check.name);
    if (missing.length < bestMissing.length) {
      bestMissing = missing;
      bestTable = table;
    }
  }

  assert.equal(
    bestMissing.length,
    0,
    `a single rules table must cover all 5 rules; missing from best matching table: ${bestMissing.join("; ")}`
  );
  assert.ok(bestTable, "expected a rules table");
});

test("AC-6: fixes disclaimer text, AI label wording, author label wording, image storage choice and size cap, cron schedule, and per-run item cap", () => {
  const doc = readDoc();

  // Disclaimer text (concrete text paired with disclaimer)
  assert.match(
    doc,
    /disclaimer[^\n]{0,80}(?:["'`“][^"'`”\n]{8,}["'`”]|\|[^|\n]{8,}\|)/i,
    "must fix concrete disclaimer text"
  );

  // AI label wording
  assert.match(
    doc,
    /(?:ai_label|ai\s+label)[^\n]{0,80}(?:["'`“][^"'`”\n]{3,}["'`”]|\|[^|\n]{3,}\|)/i,
    "must fix concrete AI label wording"
  );

  // Author label wording
  assert.match(
    doc,
    /(?:author_label|author\s+label)[^\n]{0,80}(?:["'`“][^"'`”\n]{3,}["'`”]|\|[^|\n]{3,}\|)/i,
    "must fix concrete author label wording"
  );

  // Image storage choice (e.g. R2 / MEDIA binding / object storage)
  assert.match(
    doc,
    /image[^\n]{0,120}\b(?:R2|MEDIA|object\s+storage|D1)\b|\b(?:R2|MEDIA)\b[^\n]{0,120}image/i,
    "must fix the image storage choice"
  );

  // Image size cap (concrete numeric limit with KB/MB/bytes)
  assert.match(
    doc,
    /(?:image|size|cap|limit|max)[^\n]{0,80}\b\d+(?:\.\d+)?\s*(?:KB|KiB|MB|MiB|bytes?|B)\b|\b\d+(?:\.\d+)?\s*(?:KB|KiB|MB|MiB)\b[^\n]{0,80}(?:image|cap|limit|max)/i,
    "must fix a concrete image size cap"
  );

  // Cron schedule (5-field cron expression or explicit fixed cadence)
  assert.match(
    doc,
    /(?:`|\s)(?:\*\/\d+|\d+|\*)(?:\s+(?:\*\/\d+|\d+|\*)){4}(?:`|\s|$)|cron[^\n]{0,100}(?:every\s+\d+\s+(?:min|minute|hour)|hourly|daily|\*\/\d+)/i,
    "must fix the cron schedule"
  );

  // Per-run item cap (concrete number paired with per-run / per run / items / posts)
  assert.match(
    doc,
    /(?:per[- ]run|each\s+run|per\s+cron\s+run|per\s+invocation)[^\n]{0,80}\b\d+\b|\b\d+\s+(?:items?|posts?)\s+per[- ]run|\bcap[^\n]{0,60}\b\d+\s+(?:items?|posts?)/i,
    "must fix the per-run item cap"
  );
});

test("AC-7: contains no secret, bucket name, endpoint, or machine detail", () => {
  const doc = readDoc();

  // No secrets or credentials
  assert.doesNotMatch(
    doc,
    /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
    "must not contain AWS/S3 access key IDs"
  );
  assert.doesNotMatch(
    doc,
    /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    "must not contain private keys"
  );
  assert.doesNotMatch(
    doc,
    /\b(?:re_[A-Za-z0-9_]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9]{20,})\b/,
    "must not contain API tokens"
  );
  assert.doesNotMatch(
    doc,
    /(?:SECRET_ACCESS_KEY|ACCESS_KEY_ID|API_KEY|INGEST_TOKEN|PASSWORD)\s*[:=]\s*["']?[A-Za-z0-9/+=_-]{16,}/,
    "must not contain hardcoded secret values"
  );
  for (const id of resourceIds()) {
    assert.ok(!doc.toLowerCase().includes(id), "must not contain Cloudflare KV/D1 resource IDs");
  }

  // No bucket names
  assert.doesNotMatch(
    doc,
    /\bmotethansen-media\b/i,
    "must not contain the R2 bucket name motethansen-media"
  );
  assert.doesNotMatch(
    doc,
    /\bs3:\/\/[a-z0-9][a-z0-9.-]{2,}\b/i,
    "must not contain concrete s3://<bucket> URIs"
  );
  assert.doesNotMatch(
    doc,
    /\bbucket_name\s*[:=]\s*["']?[a-z0-9][a-z0-9.-]{2,}["']?/i,
    "must not contain a concrete bucket_name assignment"
  );

  // No storage/service endpoints
  assert.doesNotMatch(
    doc,
    /\b(?:wasabisys\.com|amazonaws\.com|r2\.cloudflarestorage\.com|workers\.dev|pages\.dev)\b/i,
    "must not contain storage or internal service endpoints"
  );
  assert.doesNotMatch(
    doc,
    /https?:\/\/s3[.-][a-z0-9.-]+/i,
    "must not contain S3 endpoint URLs"
  );

  // No machine details (IPs, hostnames, local filesystem paths)
  assert.doesNotMatch(
    doc,
    /\b(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\b/,
    "must not contain IPv4 addresses"
  );
  assert.doesNotMatch(
    doc,
    /\b(?:thinkpad|mac-mini|macmini|macbook|wd-ubuntu)\b/i,
    "must not contain machine hostnames"
  );
  assert.doesNotMatch(
    doc,
    /(?:\/Users\/|\/home\/|\/opt\/|~\/\.config\/|~\/\.local\/|~\/\.ssh\/)/,
    "must not contain local machine filesystem paths"
  );
});
