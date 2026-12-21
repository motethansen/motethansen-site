// Draft validator for molbot post.v1 (tests/fixtures/site-feed/post.v1.json, pinned in docs/bot-blog.md section 3).
// Hand-written: no schema compiler, no dynamic code, no Node built-ins, no dependencies. Safe in a Worker.
//
// validateDraft(obj) -> { ok, errors: [{ code, path, message }] }. ok === (errors.length === 0).
// It never throws (any input, including null, arrays, primitives, throwing getters) and never mutates obj.
// `path` is a JSON Pointer ("" is the root, "/citations/0/url" a nested value). For a missing field it is the field's own pointer.
// Errors come in a fixed order: schema property order, one pass per object.
//
// STABLE ERROR CODES (the exported ERROR_CODES; names never change, a Python test may mirror them):
//   NOT_AN_OBJECT          the root value is null, an array or not an object
//   MISSING_REQUIRED_FIELD a `required` key is absent (approved_at excepted; title has its own code)
//   MISSING_TITLE          `title` is absent or an empty string
//   UNKNOWN_FIELD          a key the schema does not declare (additionalProperties: false) at the post, a citation or image
//   INVALID_TYPE           wrong JSON type (string, integer, array, object; image must be null or object)
//   INVALID_CONST          schema_version is not 1
//   TOO_SHORT              minLength / minItems / ... violated (code points for strings)
//   TOO_LONG               maxLength violated on title, summary, image.alt (code points)
//   BELOW_MINIMUM          integer under its `minimum` (citation n, word_count: 1)
//   PATTERN_MISMATCH       a `pattern` is not matched (image.path, approved_at "Z$")
//   INVALID_FORMAT         approved_at is not an RFC 3339 date-time
//   BAD_SLUG               slug does not match ^[a-z0-9]+(-[a-z0-9]+)*$ or is over 100 code points
//   NON_HTTPS_URL          a citation url does not match ^https:// (case-sensitive, no leading whitespace allowed)
//   JAVASCRIPT_URL         a citation url is a javascript: URL (any case, leading whitespace/control chars, tabs/newlines inside)
//   OVERSIZE_BODY          body_markdown is over 200,000 code points
//   WRONG_SITE             a `site` value is present and is not exactly "motethansen.com"
//   VALIDATOR_ERROR        internal failure while reading the input (for example a throwing getter); the draft is rejected
//
// RULES STRICTER THAN THE SCHEMA (a Python mirror must apply them too):
//   1. body_markdown over 200,000 code points -> OVERSIZE_BODY (docs/bot-blog.md section 3, rule 4; the schema has no maximum).
//   2. `site` other than "motethansen.com" -> WRONG_SITE. post.v1 has NO `site` property; see the contradiction below.
//   3. javascript: URLs get their own code. Not stricter by outcome (the https pattern already rejects them), only by code.
//   Not applied here: the 256 KiB file limit and slug-equals-index-slug (rules 3 and 5, they need the raw file / the listing).
// RULES LOOSER THAN THE SCHEMA:
//   a. approved_at may be absent. If present it must be a string, a valid date-time and match Z$.
//   b. `site: "motethansen.com"` is accepted although additionalProperties is false (see below).
// CONTRADICTIONS (schema/docs vs the task rules):
//   - docs/bot-blog.md section 3 says unknown fields are "accepted and dropped". The task requires additionalProperties exactly
//     as written, so unknown fields ARE rejected (UNKNOWN_FIELD). The docs and this validator disagree; the docs need updating.
//   - post.v1 has no `site` property, so a literal reading rejects `site` as unknown. The task wants a wrong site invalid with its
//     own code, so `site` is checked first: wrong value -> WRONG_SITE (no extra UNKNOWN_FIELD); "motethansen.com" -> accepted.
//     A post with no `site` is valid.
//   - The schema has no slug minimum other than the pattern (so 1 is valid, 0 fails) and maxLength 100: no contradiction with 1-100.
// Regex semantics: JS `$` matches only at the very end of the string. Python's `$` also matches before a trailing "\n", so a
// Python mirror must use fullmatch / \Z, or a slug such as "a\n" passes there and fails here.

export const ERROR_CODES = Object.freeze({
  NOT_AN_OBJECT: "NOT_AN_OBJECT",
  MISSING_REQUIRED_FIELD: "MISSING_REQUIRED_FIELD",
  MISSING_TITLE: "MISSING_TITLE",
  UNKNOWN_FIELD: "UNKNOWN_FIELD",
  INVALID_TYPE: "INVALID_TYPE",
  INVALID_CONST: "INVALID_CONST",
  TOO_SHORT: "TOO_SHORT",
  TOO_LONG: "TOO_LONG",
  BELOW_MINIMUM: "BELOW_MINIMUM",
  PATTERN_MISMATCH: "PATTERN_MISMATCH",
  INVALID_FORMAT: "INVALID_FORMAT",
  BAD_SLUG: "BAD_SLUG",
  NON_HTTPS_URL: "NON_HTTPS_URL",
  JAVASCRIPT_URL: "JAVASCRIPT_URL",
  OVERSIZE_BODY: "OVERSIZE_BODY",
  WRONG_SITE: "WRONG_SITE",
  VALIDATOR_ERROR: "VALIDATOR_ERROR",
});

const C = ERROR_CODES;
export const SITE = "motethansen.com";
export const MAX_BODY_CODE_POINTS = 200000;

const REQUIRED = [
  "schema_version", "id", "slug", "title", "summary", "excerpt", "body_markdown", "citations",
  "ai_label", "disclaimer", "author_label", "image", "word_count", "approved_at",
];
const POST_KEYS = new Set(REQUIRED);
const CITATION_KEYS = new Set(["n", "url", "title"]);
const IMAGE_KEYS = new Set(["path", "alt"]);

const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const IMAGE_PATH_RE = /^images\/[a-z0-9-]+\.png$/;
const Z_END_RE = /Z$/;
const HTTPS_RE = /^https:\/\//;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})[Tt](\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:[Zz]|[+-](\d{2}):(\d{2}))$/;

const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const isObj = v => typeof v === "object" && v !== null && !Array.isArray(v);

// Length in Unicode code points (JSON Schema counts these, not UTF-16 units). A lone surrogate counts as one.
function cpLen(s) {
  let n = 0;
  for (const _ of s) n++; // eslint-disable-line no-unused-vars
  return n;
}

function validDateTime(s) {
  const m = DATE_TIME_RE.exec(s);
  if (!m) return false;
  const [y, mo, d, h, mi, se] = [m[1], m[2], m[3], m[4], m[5], m[6]].map(Number);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
  const dim = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
  if (d > dim || h > 23 || mi > 59 || se > 60) return false;
  if (m[7] !== undefined && (Number(m[7]) > 23 || Number(m[8]) > 59)) return false;
  if (se === 60) {
    // A leap second only exists at 23:59:60 UTC.
    let total = h * 60 + mi - (m[7] === undefined ? 0 : (s.includes("+", 19) ? 1 : -1) * (Number(m[7]) * 60 + Number(m[8])));
    total = ((total % 1440) + 1440) % 1440;
    if (total !== 1439) return false;
  }
  return true;
}

// javascript: detection the way a browser reads a scheme: drop leading C0 controls and spaces, drop tab/LF/CR anywhere.
function isJavascriptUrl(s) {
  const t = s.replace(/^[\u0000- ]+/, "").replace(/[\t\n\r]/g, "").toLowerCase();
  return t.startsWith("javascript:");
}

function run(obj) {
  const errors = [];
  const add = (code, path, message) => errors.push({ code, path, message });
  const esc = k => String(k).replace(/~/g, "~0").replace(/\//g, "~1");

  if (!isObj(obj)) {
    add(C.NOT_AN_OBJECT, "", "The draft must be a JSON object.");
    return errors;
  }

  // Strings: type, then minLength/maxLength in code points. Returns the string, or null if the type is wrong.
  const str = (v, path, { min = 0, max = Infinity, minCode = C.TOO_SHORT, maxCode = C.TOO_LONG } = {}) => {
    if (typeof v !== "string") { add(C.INVALID_TYPE, path, "Must be a string."); return null; }
    if (min > 0 && v.length === 0) add(minCode, path, `Must have at least ${min} character(s).`);
    if (max !== Infinity && v.length > max && cpLen(v) > max) { // code points <= UTF-16 units, so only count when units exceed max
      add(maxCode, path, `Must have at most ${max} characters.`);
    }
    return v;
  };
  const int = (v, path, minimum) => {
    if (typeof v !== "number" || !Number.isInteger(v)) { add(C.INVALID_TYPE, path, "Must be an integer."); return; }
    if (v < minimum) add(C.BELOW_MINIMUM, path, `Must be at least ${minimum}.`);
  };
  const unknownKeys = (o, allowed, base, skip) => {
    for (const k of Object.keys(o)) {
      if (!allowed.has(k) && k !== skip) add(C.UNKNOWN_FIELD, `${base}/${esc(k)}`, `Unknown field "${k}".`);
    }
  };

  // site: not in the schema; see the header.
  if (has(obj, "site") && obj.site !== SITE) {
    add(C.WRONG_SITE, "/site", `The post is not for ${SITE}.`);
  }
  unknownKeys(obj, POST_KEYS, "", "site");

  for (const k of REQUIRED) {
    if (has(obj, k)) continue;
    if (k === "approved_at") continue; // the one relaxation
    add(k === "title" ? C.MISSING_TITLE : C.MISSING_REQUIRED_FIELD, `/${k}`, `Missing required field "${k}".`);
  }

  if (has(obj, "schema_version") && obj.schema_version !== 1) {
    add(C.INVALID_CONST, "/schema_version", "schema_version must be 1.");
  }
  if (has(obj, "id")) str(obj.id, "/id", { min: 1 });

  if (has(obj, "slug")) {
    const s = obj.slug;
    if (typeof s !== "string") add(C.INVALID_TYPE, "/slug", "Must be a string.");
    else {
      if (!SLUG_RE.test(s)) add(C.BAD_SLUG, "/slug", "Slug must be lowercase letters and digits in groups joined by single hyphens.");
      if (s.length > 100 && cpLen(s) > 100) add(C.BAD_SLUG, "/slug", "Slug must have at most 100 characters.");
    }
  }

  if (has(obj, "title")) {
    const t = obj.title;
    if (typeof t === "string" && t.length === 0) add(C.MISSING_TITLE, "/title", "The title is empty.");
    else str(t, "/title", { min: 1, max: 200 });
  }
  if (has(obj, "summary")) str(obj.summary, "/summary", { min: 1, max: 300 });
  if (has(obj, "excerpt")) str(obj.excerpt, "/excerpt", { min: 1 });

  if (has(obj, "body_markdown")) {
    const b = str(obj.body_markdown, "/body_markdown", { min: 1 });
    if (b !== null && b.length > MAX_BODY_CODE_POINTS && cpLen(b) > MAX_BODY_CODE_POINTS) {
      add(C.OVERSIZE_BODY, "/body_markdown", `The body is limited to ${MAX_BODY_CODE_POINTS.toLocaleString("en-US")} characters.`);
    }
  }

  if (has(obj, "citations")) {
    const cs = obj.citations;
    if (!Array.isArray(cs)) add(C.INVALID_TYPE, "/citations", "Must be an array.");
    else {
      if (cs.length < 1) add(C.TOO_SHORT, "/citations", "Must have at least 1 item.");
      for (let i = 0; i < cs.length; i++) {
        const c = cs[i];
        const p = `/citations/${i}`;
        if (!isObj(c)) { add(C.INVALID_TYPE, p, "Must be an object."); continue; }
        unknownKeys(c, CITATION_KEYS, p);
        for (const k of ["n", "url", "title"]) {
          if (!has(c, k)) add(C.MISSING_REQUIRED_FIELD, `${p}/${k}`, `Missing required field "${k}".`);
        }
        if (has(c, "n")) int(c.n, `${p}/n`, 1);
        if (has(c, "url")) {
          const u = str(c.url, `${p}/url`);
          if (u !== null) {
            if (isJavascriptUrl(u)) add(C.JAVASCRIPT_URL, `${p}/url`, "javascript: URLs are not allowed.");
            else if (!HTTPS_RE.test(u)) add(C.NON_HTTPS_URL, `${p}/url`, "Source URLs must start with https://.");
          }
        }
        if (has(c, "title")) str(c.title, `${p}/title`, { min: 1 });
      }
    }
  }

  if (has(obj, "ai_label")) str(obj.ai_label, "/ai_label", { min: 1 });
  if (has(obj, "disclaimer")) str(obj.disclaimer, "/disclaimer", { min: 1 });
  if (has(obj, "author_label")) str(obj.author_label, "/author_label", { min: 1 });

  if (has(obj, "image") && obj.image !== null) {
    const im = obj.image;
    if (!isObj(im)) add(C.INVALID_TYPE, "/image", "Must be null or an object.");
    else {
      unknownKeys(im, IMAGE_KEYS, "/image");
      for (const k of ["path", "alt"]) {
        if (!has(im, k)) add(C.MISSING_REQUIRED_FIELD, `/image/${k}`, `Missing required field "${k}".`);
      }
      if (has(im, "path")) {
        const p = str(im.path, "/image/path");
        if (p !== null && !IMAGE_PATH_RE.test(p)) add(C.PATTERN_MISMATCH, "/image/path", "Must look like images/<name>.png (lowercase letters, digits, hyphens).");
      }
      if (has(im, "alt")) str(im.alt, "/image/alt", { min: 1, max: 125 });
    }
  }

  if (has(obj, "word_count")) int(obj.word_count, "/word_count", 1);

  if (has(obj, "approved_at")) {
    const a = str(obj.approved_at, "/approved_at");
    if (a !== null) {
      if (!validDateTime(a)) add(C.INVALID_FORMAT, "/approved_at", "Must be an RFC 3339 date-time.");
      if (!Z_END_RE.test(a)) add(C.PATTERN_MISMATCH, "/approved_at", "Must end with Z (UTC).");
    }
  }
  return errors;
}

export function validateDraft(obj) {
  let errors;
  try {
    errors = run(obj);
  } catch {
    errors = [{ code: C.VALIDATOR_ERROR, path: "", message: "The draft could not be read." }];
  }
  return { ok: errors.length === 0, errors };
}
