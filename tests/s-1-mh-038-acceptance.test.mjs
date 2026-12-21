import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");
const DOC_PATH = path.join(REPO_ROOT, "docs", "bot-blog.md");

// Upstream contract pinned hash from molbot/docs/schemas/post.v1.json
const POST_V1_SHA256 =
  "0eb68370e33dc2fc3a44bdc3d07e450ee25ff8f9cd3474fe47a0cc3e481496b1";

function readDoc() {
  return fs.readFileSync(DOC_PATH, "utf8");
}

/**
 * Extract Markdown pipe tables from a document as arrays of row strings.
 * A Markdown table has a header row, a delimiter row (| --- | ...), and >= 1 data rows.
 */
function extractMarkdownTables(markdown) {
  const lines = markdown.split(/\r?\n/);
  const tables = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const next = lines[i + 1] ?? "";
    const isPipeRow = (s) => /^\s*\|.+\|\s*$/.test(s);
    const isDelimiterRow = (s) =>
      /^\s*\|(?:\s*:?-{3,}:?\s*\|)+\s*$/.test(s);

    if (isPipeRow(line) && isDelimiterRow(next)) {
      const rows = [line];
      i += 2;
      while (i < lines.length && isPipeRow(lines[i])) {
        rows.push(lines[i]);
        i += 1;
      }
      tables.push(rows);
    } else {
      i += 1;
    }
  }
  return tables;
}

test("AC-1: docs/bot-blog.md exists and is a non-empty markdown design note, not exposed under public/", () => {
  assert.equal(fs.existsSync(DOC_PATH), true, "docs/bot-blog.md must exist");
  const stat = fs.statSync(DOC_PATH);
  assert.equal(stat.isFile(), true, "docs/bot-blog.md must be a regular file");
  const doc = readDoc();
  assert.ok(doc.trim().length > 0, "docs/bot-blog.md must not be empty");
  assert.match(doc, /^#\s+\S+/m, "docs/bot-blog.md must start with a markdown H1 heading");
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, "public", "bot-blog.md")),
    false,
    "design note must not be exposed under public/"
  );
  assert.equal(
    fs.existsSync(path.join(REPO_ROOT, "public", "docs", "bot-blog.md")),
    false,
    "design note must not be exposed under public/docs/"
  );
});

test("AC-2: names the motethansen.com feed key layout derived from molbot docs/examples/site-feed with worked post and image examples", () => {
  const doc = readDoc();

  // Derived from molbot's docs/examples/site-feed
  assert.match(
    doc,
    /docs\/examples\/site-feed/i,
    "must cite molbot's docs/examples/site-feed"
  );

  // Feed key prefix for site motethansen.com (from publishing-contract: molbot/exports/sites/<site-id>/)
  assert.match(
    doc,
    /molbot\/exports\/sites\/motethansen\.com\//,
    "must name the feed key prefix molbot/exports/sites/motethansen.com/"
  );

  // Layout names index.json, posts/<slug>.json, and images/<slug>.png
  assert.match(doc, /\bindex\.json\b/, "feed layout must include index.json");
  assert.match(doc, /posts\/[^\s`"'|)]+\.json/, "feed layout must include posts/<slug>.json");
  assert.match(doc, /images\/[^\s`"'|)]+\.png/, "feed layout must include images/<slug>.png");

  // Worked example of one concrete post key and one concrete image key (not just <slug> placeholders)
  const concretePosts = [...doc.matchAll(/(?<![<{a-z0-9_-])posts\/([a-z0-9]+(?:-[a-z0-9]+)*)\.json\b/g)]
    .map((m) => m[1])
    .filter((slug) => slug !== "slug");
  const concreteImages = [...doc.matchAll(/(?<![<{a-z0-9_-])images\/([a-z0-9]+(?:-[a-z0-9]+)*)\.png\b/g)]
    .map((m) => m[1])
    .filter((slug) => slug !== "slug");

  assert.ok(
    concretePosts.length >= 1,
    "must include a worked example with a concrete post key posts/<concrete-slug>.json"
  );
  assert.ok(
    concreteImages.length >= 1,
    "must include a worked example with a concrete image key images/<concrete-slug>.png"
  );
});

test("AC-3: records the pinned post.v1 version, its exact sha256, and the single relaxation (approved_at optional for drafts)", () => {
  const doc = readDoc();

  assert.match(doc, /\bpost\.v1\b/, "must name the pinned post.v1 schema");
  assert.match(
    doc,
    new RegExp(POST_V1_SHA256, "i"),
    `must record the exact sha256 of molbot/docs/schemas/post.v1.json (${POST_V1_SHA256})`
  );

  // Single relaxation: approved_at optional for drafts
  assert.match(doc, /\bapproved_at\b/, "must reference the approved_at field");
  assert.match(
    doc,
    /approved_at[^\n.]{0,120}(?:optional|nullable|omitted|may be null|not required)[^\n.]{0,120}draft|(?:optional|nullable|omitted|may be null|not required)[^\n.]{0,120}approved_at[^\n.]{0,120}draft|draft[^\n.]{0,120}approved_at[^\n.]{0,120}(?:optional|nullable|omitted|may be null|not required)/is,
    "must state that approved_at is optional for drafts"
  );
  assert.match(
    doc,
    /(?:single|only|sole)\s+(?:contract\s+)?relaxation|relaxation\b/i,
    "must explicitly frame the approved_at change as the relaxation"
  );
});

test("AC-4: defines the data model with new tables, source snapshot vs owner-editable fields, and draft/published/unpublished statuses", () => {
  const doc = readDoc();

  // New tables defined (either via SQL CREATE TABLE or Markdown schema tables with Column/Type and PRIMARY KEY)
  const createTableMatches = [
    ...doc.matchAll(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+[`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?/gi),
  ];
  const schemaTables = extractMarkdownTables(doc).filter((rows) => {
    const header = rows[0];
    const body = rows.slice(1).join("\n");
    return (
      /\bColumn\b/i.test(header) &&
      /\bType\b/i.test(header) &&
      /\bPRIMARY\s+KEY\b/i.test(body)
    );
  });
  const totalDefinedTables = createTableMatches.length + schemaTables.length;
  assert.ok(
    totalDefinedTables >= 2,
    `must define new tables in the data model (found ${totalDefinedTables})`
  );

  // Distinguishes molbot source snapshot fields from owner-editable fields
  assert.match(
    doc,
    /snapshot/i,
    "must identify which fields belong to molbot's source snapshot"
  );
  assert.match(
    doc,
    /owner[-\s]+editable|editable\s+by\s+(?:the\s+)?owner|owner\s+fields?/i,
    "must identify which fields are owner-editable"
  );

  // All three status values
  assert.match(doc, /\bdraft\b/, "data model must include status value 'draft'");
  assert.match(doc, /\bpublished\b/, "data model must include status value 'published'");
  assert.match(doc, /\bunpublished\b/, "data model must include status value 'unpublished'");
});

test("AC-5: states all five sync/withdraw/edit rules in a Markdown table", () => {
  const doc = readDoc();
  const tables = extractMarkdownTables(doc);
  assert.ok(tables.length >= 1, "document must contain at least one Markdown table");

  const hasAllFiveRules = (rows) => {
    const body = rows.slice(1); // exclude header row
    const joined = body.join("\n");

    const hasNewInsertDraft = body.some(
      (r) => /\bnew\b/i.test(r) && /\binsert\b/i.test(r) && /\bdraft\b/i.test(r)
    );
    const hasChangedUneditedDraftRefresh = body.some(
      (r) =>
        /(?:changed|updated|modified)/i.test(r) &&
        /(?:not\s+edited|unedited|no\s+owner\s+edit)/i.test(r) &&
        /\bdraft\b/i.test(r) &&
        /(?:refresh|overwrite|update)/i.test(r)
    );
    const hasChangedEditedOrPublishedFlag = body.some(
      (r) =>
        /(?:changed|updated|modified)/i.test(r) &&
        /(?:owner\s+edit|edited|published)/i.test(r) &&
        /snapshot/i.test(r) &&
        /newer\s+from\s+molbot/i.test(r) &&
        /(?:without\s+(?:changing|overwriting|touching)|keep|preserve|untouched|do\s+not\s+(?:change|overwrite)|leave)/i.test(r)
    );
    const hasWithdrawnUnpublishedKeep = body.some(
      (r) =>
        /(?:withdrawn|missing|removed|absent)/i.test(r) &&
        /\bpublished\b/i.test(r) &&
        /\bunpublished\b/i.test(r) &&
        /(?:kept|keep|retain|preserve|not\s+deleted)/i.test(r)
    );
    const hasFailedOrEmptyNoChange = body.some(
      (r) =>
        /(?:failed|error|unreachable)/i.test(r) &&
        /\bempty\b/i.test(r) &&
        /(?:no\s+(?:state\s+)?change|unchanged|no-op|noop|do\s+nothing|leave.*untouched)/i.test(r)
    );

    return {
      ok:
        hasNewInsertDraft &&
        hasChangedUneditedDraftRefresh &&
        hasChangedEditedOrPublishedFlag &&
        hasWithdrawnUnpublishedKeep &&
        hasFailedOrEmptyNoChange,
      details: {
        hasNewInsertDraft,
        hasChangedUneditedDraftRefresh,
        hasChangedEditedOrPublishedFlag,
        hasWithdrawnUnpublishedKeep,
        hasFailedOrEmptyNoChange,
        rowCount: body.length,
        preview: joined.slice(0, 200),
      },
    };
  };

  // Also check if failed listing and empty listing are split across two rows in the same table
  const hasAllRulesAllowingSplitRows = (rows) => {
    const res = hasAllFiveRules(rows);
    if (res.ok) return res;
    const body = rows.slice(1);
    const hasFailedNoChange = body.some(
      (r) =>
        /(?:failed|error|unreachable)/i.test(r) &&
        /(?:no\s+(?:state\s+)?change|unchanged|no-op|noop|do\s+nothing|leave.*untouched)/i.test(r)
    );
    const hasEmptyNoChange = body.some(
      (r) =>
        /\bempty\b/i.test(r) &&
        /(?:no\s+(?:state\s+)?change|unchanged|no-op|noop|do\s+nothing|leave.*untouched)/i.test(r)
    );
    const hasChangedEditedFlag = body.some(
      (r) =>
        /(?:changed|updated|modified)/i.test(r) &&
        /(?:owner\s+edit|edited)/i.test(r) &&
        /snapshot/i.test(r) &&
        /newer\s+from\s+molbot/i.test(r)
    );
    const hasChangedPublishedFlag = body.some(
      (r) =>
        /(?:changed|updated|modified)/i.test(r) &&
        /\bpublished\b/i.test(r) &&
        /snapshot/i.test(r) &&
        /newer\s+from\s+molbot/i.test(r)
    );

    const ok =
      res.details.hasNewInsertDraft &&
      res.details.hasChangedUneditedDraftRefresh &&
      (res.details.hasChangedEditedOrPublishedFlag ||
        (hasChangedEditedFlag && hasChangedPublishedFlag)) &&
      res.details.hasWithdrawnUnpublishedKeep &&
      (res.details.hasFailedOrEmptyNoChange ||
        (hasFailedNoChange && hasEmptyNoChange));

    return {
      ok,
      details: {
        ...res.details,
        hasFailedNoChange,
        hasEmptyNoChange,
        hasChangedEditedFlag,
        hasChangedPublishedFlag,
      },
    };
  };

  const results = tables.map(hasAllRulesAllowingSplitRows);
  const matched = results.some((r) => r.ok);
  assert.equal(
    matched,
    true,
    `expected a Markdown rules table covering all 5 rules; table checks: ${JSON.stringify(results.map((r) => r.details))}`
  );
});

test("AC-6: fixes disclaimer text, AI label wording, author label wording, image storage choice and size cap, cron schedule, and per-run item cap", () => {
  const doc = readDoc();

  // No unfinished placeholders
  assert.doesNotMatch(doc, /\b(?:TBD|TODO|FIXME)\b/, "fixed design decisions must not contain TBD/TODO/FIXME");

  // Disclaimer text
  assert.match(doc, /\bdisclaimer\b/i, "must specify the disclaimer text");
  assert.match(
    doc,
    /disclaimer[^|\n]{0,80}(?:["“”'`][^"“”'`\n]{8,}["“”'`]|\|\s*[^|\n]{8,}\s*\|)/i,
    "must fix concrete disclaimer wording"
  );

  // AI label wording
  assert.match(doc, /\b(?:ai_label|AI\s+label)\b/i, "must specify the AI label wording");
  assert.match(
    doc,
    /(?:ai_label|AI\s+label)[^|\n]{0,80}(?:["“”'`][^"“”'`\n]{3,}["“”'`]|\|\s*[^|\n]{3,}\s*\|)/i,
    "must fix concrete AI label wording"
  );

  // Author label wording
  assert.match(doc, /\b(?:author_label|author\s+label)\b/i, "must specify the author label wording");
  assert.match(
    doc,
    /(?:author_label|author\s+label)[^|\n]{0,80}(?:["“”'`][^"“”'`\n]{3,}["“”'`]|\|\s*[^|\n]{3,}\s*\|)/i,
    "must fix concrete author label wording"
  );

  // Image storage choice (e.g., R2 / D1 / object storage) and concrete size cap
  assert.match(
    doc,
    /image[^\n]{0,120}(?:\bR2\b|\bD1\b|\bKV\b|object\s+storage|media\s+binding)|\bR2\b[^\n]{0,120}image/i,
    "must fix the image storage choice"
  );
  assert.match(
    doc,
    /\b\d+(?:\.\d+)?\s*(?:KB|KiB|MB|MiB|bytes?)\b/i,
    "must fix a concrete image size cap"
  );

  // Cron schedule (5-field cron expression)
  assert.match(
    doc,
    /(?:^|[\s`"'|(])(?:(?:\*\/\d+|\*|\d+(?:-\d+)?(?:,\d+)*)\s+){4}(?:\*\/\d+|\*|\d+(?:-\d+)?(?:,\d+)*)(?:$|[\s`"'|),.;])/,
    "must fix a 5-field cron schedule"
  );

  // Per-run item cap (concrete numeric cap tied to run / ingest / sync)
  assert.match(
    doc,
    /(?:per[-\s]+run|each\s+run|single\s+run|per\s+cron|max(?:imum)?\s+\d+\s+(?:items?|posts?))[^\n]{0,100}\b\d+\b|\b\d+\b[^\n]{0,80}(?:items?|posts?)\s+per\s+(?:run|cron|invocation|tick)/i,
    "must fix a concrete per-run item cap"
  );
});

test("AC-7: contains no secret, bucket name, endpoint, or machine detail", () => {
  const doc = readDoc();

  // Strip the known pinned post.v1.json sha256 before checking for secret-like tokens
  const scrubbed = doc.replace(new RegExp(POST_V1_SHA256, "gi"), "<PINNED_SHA256>");

  // 1. Secrets
  assert.doesNotMatch(scrubbed, /-----BEGIN [A-Z ]*PRIVATE KEY-----/, "must not contain private keys");
  assert.doesNotMatch(scrubbed, /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, "must not contain AWS/S3 access key IDs");
  assert.doesNotMatch(scrubbed, /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/, "must not contain GitHub tokens");
  assert.doesNotMatch(scrubbed, /\bsk-[A-Za-z0-9]{20,}\b/, "must not contain API secret keys");
  assert.doesNotMatch(scrubbed, /\bre_[A-Za-z0-9_]{20,}\b/, "must not contain Resend API keys");
  assert.doesNotMatch(scrubbed, /\bBearer\s+[A-Za-z0-9._-]{20,}\b/, "must not contain bearer tokens");
  assert.doesNotMatch(
    scrubbed,
    /\b(?:MOLBOT_S3_SECRET_ACCESS_KEY|MOLBOT_S3_ACCESS_KEY_ID|ADMIN_PASSWORD|ADMIN_SESSION_SECRET|INGEST_TOKEN)\s*[:=]\s*["']?[A-Za-z0-9/+_=.-]{12,}/,
    "must not contain concrete credential values"
  );

  // 2. Bucket names
  assert.doesNotMatch(scrubbed, /\bs3:\/\/[a-z0-9.-]+/i, "must not contain s3:// bucket URIs");
  assert.doesNotMatch(scrubbed, /\bmotethansen-media\b/i, "must not contain concrete R2 bucket name");
  assert.doesNotMatch(
    scrubbed,
    /\b(?:MOLBOT_S3_BUCKET|bucket_name)\s*[:=]\s*["']?[a-z0-9][a-z0-9.-]{2,}["']?/i,
    "must not contain a concrete bucket_name / MOLBOT_S3_BUCKET value"
  );

  // 3. Endpoints
  assert.doesNotMatch(
    scrubbed,
    /\b[a-z0-9.-]*(?:wasabisys\.com|r2\.cloudflarestorage\.com|amazonaws\.com|digitaloceanspaces\.com|backblazeb2\.com|workers\.dev)\b/i,
    "must not contain concrete storage or worker endpoint hostnames"
  );
  assert.doesNotMatch(
    scrubbed,
    /\bMOLBOT_S3_ENDPOINT\s*[:=]\s*["']?https?:\/\/[^\s"'`]+/i,
    "must not contain a concrete MOLBOT_S3_ENDPOINT URL"
  );

  // 4. Machine details
  assert.doesNotMatch(
    scrubbed,
    /\b(?:thinkpad|mac-mini|macmini|macbook|wd-ubuntu|droplet)\b/i,
    "must not contain machine/host names"
  );
  assert.doesNotMatch(
    scrubbed,
    /\b(?:\d{1,3}\.){3}\d{1,3}\b/,
    "must not contain IPv4 addresses"
  );
  assert.doesNotMatch(
    scrubbed,
    /(?:\/Users\/|\/home\/|\/opt\/|~\/\.config|~\/\.local|\/etc\/systemd)/,
    "must not contain local machine filesystem paths"
  );
});
