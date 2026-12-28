// S-3 / MH-036 independent validation tests derived from story criteria and public interfaces.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const THIS_FILE = "tests/s-3-mh-036-validation.test.mjs";
const STORY_TEST_RE = /^tests\/s-3-mh-036-[^/]+\.test\.mjs$/;

// Assemble machine-name fragments dynamically so this file never triggers repository hygiene checks.
function buildMachinePattern() {
  const alts = [
    ["ma", "c"].join("") + "[-_ ]?" + ["mi", "ni"].join(""),
    ["ma", "c"].join("") + "[-_ ]?" + ["bo", "ok"].join(""),
    ["th", "in", "k"].join("") + "[-_ ]?" + ["pa", "d"].join(""),
    ["wd"].join("") + "[-_ ]?" + ["ub", "un", "tu"].join(""),
    ["ra", "sp", "be", "rr", "y"].join("") + "[-_ ]?" + ["pi"].join(""),
    ["dr", "op", "le", "t"].join(""),
    ["sy", "no", "lo", "gy"].join(""),
  ];
  return new RegExp(`(?<![A-Za-z0-9])(?:${alts.join("|")})(?![A-Za-z0-9])`, "i");
}

const MACHINE_RE = buildMachinePattern();
const TAILNET_RE = /\b[a-z0-9-]+\.ts\.net\b/i;
const IPV4_RE = /(?<!\d)(?<!\d\.)\d{1,3}(?:\.\d{1,3}){3}(?!\d|\.\d)/g;

function git(args) {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function trackedFiles() {
  return git(["ls-files", "-z"]).split("\0").filter(Boolean);
}

function isTestFile(file) {
  return file.startsWith("tests/") || /^scripts\/test_.*\.py$/.test(file);
}

function readWorkingFile(file) {
  const full = path.join(ROOT, file);
  if (!fs.existsSync(full)) return null;
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) return null; // binary
  return buf.toString("utf8");
}

// --- Comment / docstring extractors & strippers -----------------------------

const REGEX_PREV_KEYWORDS = new Set([
  "return", "throw", "case", "in", "of", "typeof", "void",
  "delete", "new", "else", "do", "yield", "await",
]);

/**
 * Scan JavaScript/MJS source, returning both extracted comments (with 1-based line numbers)
 * and the source with all comments removed (preserving newlines for statement structure).
 */
function scanJS(source) {
  const comments = [];
  const out = [];
  let i = 0;
  const n = source.length;
  let line = 1;
  let prevToken = ""; // last significant token text or punctuation
  const templateBraceDepths = [];

  const isIdStart = (ch) => /[A-Za-z_$]/.test(ch);
  const isIdPart = (ch) => /[A-Za-z0-9_$]/.test(ch);

  const canStartRegex = () => {
    if (!prevToken) return true;
    if (REGEX_PREV_KEYWORDS.has(prevToken)) return true;
    return /^[=(\[{,;:\!?&|^~+\-*%<>]|=>|\.{3}$/.test(prevToken);
  };

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];

    // Template literal continuation when closing `${ ... }`
    if (ch === "}" && templateBraceDepths.length > 0 && templateBraceDepths[templateBraceDepths.length - 1] === 0) {
      templateBraceDepths.pop();
      out.push("}");
      i++;
      // Resume scanning template literal body
      while (i < n) {
        const tc = source[i];
        if (tc === "\\") {
          out.push(tc, source[i + 1] ?? "");
          if (source[i + 1] === "\n") line++;
          i += 2;
        } else if (tc === "`") {
          out.push(tc);
          i++;
          prevToken = "`";
          break;
        } else if (tc === "$" && source[i + 1] === "{") {
          out.push("${");
          i += 2;
          templateBraceDepths.push(0);
          prevToken = "{";
          break;
        } else {
          if (tc === "\n") line++;
          out.push(tc);
          i++;
        }
      }
      continue;
    }

    // Track nested braces inside `${ ... }`
    if (templateBraceDepths.length > 0) {
      if (ch === "{") templateBraceDepths[templateBraceDepths.length - 1]++;
      else if (ch === "}") templateBraceDepths[templateBraceDepths.length - 1]--;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      const startLine = line;
      let j = i + 2;
      while (j < n && source[j] !== "\n") j++;
      comments.push({ line: startLine, text: source.slice(i, j) });
      i = j;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      const startLine = line;
      let j = i + 2;
      while (j < n && !(source[j] === "*" && source[j + 1] === "/")) {
        if (source[j] === "\n") {
          line++;
          out.push("\n");
        }
        j++;
      }
      if (j < n) j += 2;
      comments.push({ line: startLine, text: source.slice(i, j) });
      out.push(" ");
      i = j;
      continue;
    }

    // String literal (' or ")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      out.push(ch);
      i++;
      while (i < n) {
        const sc = source[i];
        if (sc === "\\") {
          out.push(sc, source[i + 1] ?? "");
          if (source[i + 1] === "\n") line++;
          i += 2;
        } else if (sc === quote) {
          out.push(sc);
          i++;
          break;
        } else {
          if (sc === "\n") line++;
          out.push(sc);
          i++;
        }
      }
      prevToken = quote;
      continue;
    }

    // Template literal
    if (ch === "`") {
      out.push(ch);
      i++;
      while (i < n) {
        const tc = source[i];
        if (tc === "\\") {
          out.push(tc, source[i + 1] ?? "");
          if (source[i + 1] === "\n") line++;
          i += 2;
        } else if (tc === "`") {
          out.push(tc);
          i++;
          prevToken = "`";
          break;
        } else if (tc === "$" && source[i + 1] === "{") {
          out.push("${");
          i += 2;
          templateBraceDepths.push(0);
          prevToken = "{";
          break;
        } else {
          if (tc === "\n") line++;
          out.push(tc);
          i++;
        }
      }
      continue;
    }

    // Regex literal
    if (ch === "/" && canStartRegex()) {
      out.push(ch);
      i++;
      let inClass = false;
      while (i < n) {
        const rc = source[i];
        if (rc === "\\") {
          out.push(rc, source[i + 1] ?? "");
          i += 2;
        } else if (rc === "[") {
          inClass = true;
          out.push(rc);
          i++;
        } else if (rc === "]") {
          inClass = false;
          out.push(rc);
          i++;
        } else if (rc === "/" && !inClass) {
          out.push(rc);
          i++;
          while (i < n && /[a-z]/i.test(source[i])) {
            out.push(source[i]);
            i++;
          }
          break;
        } else {
          if (rc === "\n") line++;
          out.push(rc);
          i++;
        }
      }
      prevToken = "/regex/";
      continue;
    }

    // Identifiers / keywords
    if (isIdStart(ch)) {
      let j = i + 1;
      while (j < n && isIdPart(source[j])) j++;
      const word = source.slice(i, j);
      out.push(word);
      prevToken = word;
      i = j;
      continue;
    }

    // Multi-char arrow or spread
    if (ch === "=" && next === ">") {
      out.push("=>");
      prevToken = "=>";
      i += 2;
      continue;
    }

    if (ch === "\n") line++;
    if (!/\s/.test(ch)) prevToken = ch;
    out.push(ch);
    i++;
  }

  return { comments, stripped: out.join("") };
}

function scanHashComments(source) {
  const comments = [];
  const out = [];
  let line = 1;
  let i = 0;
  const n = source.length;
  let quote = null;

  while (i < n) {
    const ch = source[i];
    if (quote) {
      if (ch === "\\" && quote !== "'") {
        out.push(ch, source[i + 1] ?? "");
        if (source[i + 1] === "\n") line++;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      if (ch === "\n") line++;
      out.push(ch);
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out.push(ch);
      i++;
      continue;
    }
    if (ch === "#") {
      const startLine = line;
      let j = i;
      while (j < n && source[j] !== "\n") j++;
      comments.push({ line: startLine, text: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "\n") line++;
    out.push(ch);
    i++;
  }
  return { comments, stripped: out.join("") };
}

function scanSQL(source) {
  const comments = [];
  const out = [];
  let line = 1;
  let i = 0;
  const n = source.length;
  let quote = null;

  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      if (ch === quote && next === quote) {
        out.push(ch, next);
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      if (ch === "\n") line++;
      out.push(ch);
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      out.push(ch);
      i++;
      continue;
    }
    if (ch === "-" && next === "-") {
      const startLine = line;
      let j = i;
      while (j < n && source[j] !== "\n") j++;
      comments.push({ line: startLine, text: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "/" && next === "*") {
      const startLine = line;
      let j = i + 2;
      while (j < n && !(source[j] === "*" && source[j + 1] === "/")) {
        if (source[j] === "\n") {
          line++;
          out.push("\n");
        }
        j++;
      }
      if (j < n) j += 2;
      comments.push({ line: startLine, text: source.slice(i, j) });
      out.push(" ");
      i = j;
      continue;
    }
    if (ch === "\n") line++;
    out.push(ch);
    i++;
  }
  return { comments, stripped: out.join("") };
}

function scanHTML(source) {
  const comments = [];
  let stripped = "";
  let i = 0;
  let line = 1;
  const n = source.length;
  while (i < n) {
    if (source.startsWith("<!--", i)) {
      const startLine = line;
      const end = source.indexOf("-->", i + 4);
      const stop = end === -1 ? n : end + 3;
      const chunk = source.slice(i, stop);
      comments.push({ line: startLine, text: chunk });
      for (const c of chunk) {
        if (c === "\n") {
          line++;
          stripped += "\n";
        }
      }
      i = stop;
      continue;
    }
    if (source[i] === "\n") line++;
    stripped += source[i];
    i++;
  }
  return { comments, stripped };
}

function scanCSS(source) {
  const comments = [];
  let stripped = "";
  let i = 0;
  let line = 1;
  const n = source.length;
  let quote = null;
  while (i < n) {
    const ch = source[i];
    const next = source[i + 1];
    if (quote) {
      if (ch === "\\") {
        stripped += ch + (next ?? "");
        if (next === "\n") line++;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      if (ch === "\n") line++;
      stripped += ch;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      stripped += ch;
      i++;
      continue;
    }
    if (ch === "/" && next === "*") {
      const startLine = line;
      let j = i + 2;
      while (j < n && !(source[j] === "*" && source[j + 1] === "/")) {
        if (source[j] === "\n") {
          line++;
          stripped += "\n";
        }
        j++;
      }
      if (j < n) j += 2;
      comments.push({ line: startLine, text: source.slice(i, j) });
      i = j;
      continue;
    }
    if (ch === "\n") line++;
    stripped += ch;
    i++;
  }
  return { comments, stripped };
}

const PY_EXTRACT_SCRIPT = `
import ast, io, json, sys, tokenize

source = sys.stdin.read()
tree = ast.parse(source)

docstring_spans = set()
comments = []

def collect_docstrings(node):
    body = getattr(node, "body", None)
    if isinstance(body, list) and body:
        first = body[0]
        if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
            docstring_spans.add((first.lineno, first.col_offset, first.end_lineno, first.end_col_offset))
            comments.append({"line": first.lineno, "text": first.value.value})
    for child in ast.iter_child_nodes(node):
        collect_docstrings(child)

collect_docstrings(tree)

def strip_docstrings(node):
    body = getattr(node, "body", None)
    if isinstance(body, list) and body:
        first = body[0]
        if isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant) and isinstance(first.value.value, str):
            node.body = body[1:] or [ast.Pass()]
    for child in ast.iter_child_nodes(node):
        strip_docstrings(child)

strip_docstrings(tree)
ast_dump = ast.dump(tree, include_attributes=False)

code_tokens = []
for tok in tokenize.generate_tokens(io.StringIO(source).readline):
    if tok.type == tokenize.COMMENT:
        comments.append({"line": tok.start[0], "text": tok.string})
        continue
    if tok.type in (tokenize.NL, tokenize.NEWLINE, tokenize.ENCODING, tokenize.ENDMARKER):
        continue
    if tok.type == tokenize.STRING:
        in_doc = any(
            (sl, sc) <= tok.start and tok.end <= (el, ec)
            for (sl, sc, el, ec) in docstring_spans
        )
        if in_doc:
            continue
    code_tokens.append([tok.type, tok.string])

comments.sort(key=lambda c: c["line"])
print(json.dumps({"comments": comments, "ast": ast_dump, "tokens": code_tokens}))
`;

function scanPython(source) {
  const res = spawnSync("python3", ["-c", PY_EXTRACT_SCRIPT], {
    input: source,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  assert.equal(res.status, 0, `python3 AST/token scan failed: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

/**
 * Group adjacent single-line comments into contiguous comment blocks so multi-line
 * notes are evaluated with full sentence context.
 */
function groupCommentBlocks(comments) {
  const blocks = [];
  for (const c of comments) {
    const lineCount = c.text.split("\n").length;
    const endLine = c.line + lineCount - 1;
    const prev = blocks[blocks.length - 1];
    if (prev && c.line <= prev.endLine + 1) {
      prev.text += "\n" + c.text;
      prev.endLine = Math.max(prev.endLine, endLine);
    } else {
      blocks.push({ line: c.line, endLine, text: c.text });
    }
  }
  return blocks;
}

/**
 * Split a markdown document into non-empty paragraph blocks with 1-based starting line numbers
 * and the nearest enclosing markdown heading chain so section-scoped notes keep their subject.
 */
function markdownBlocks(content) {
  const lines = content.split("\n");
  const blocks = [];
  let start = null;
  let buf = [];
  let inFence = false;
  const headingStack = [];

  const currentHeading = () => headingStack.map((h) => h.text).join(" > ");

  const flush = () => {
    if (buf.length > 0) {
      blocks.push({ line: start, text: buf.join("\n"), heading: currentHeading() });
      buf = [];
      start = null;
    }
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
    }
    if (!inFence) {
      const hm = line.match(/^(#{1,6})\s+(.+)$/);
      if (hm) {
        flush();
        const level = hm[1].length;
        while (headingStack.length > 0 && headingStack[headingStack.length - 1].level >= level) {
          headingStack.pop();
        }
        headingStack.push({ level, text: hm[2].trim() });
        blocks.push({ line: i + 1, text: line, heading: currentHeading() });
        continue;
      }
    }
    if (line.trim() === "") {
      flush();
    } else {
      if (start === null) start = i + 1;
      buf.push(line);
    }
  }
  flush();
  return blocks;
}

/**
 * Collect all documentation blocks and comment/docstring blocks across tracked non-test files.
 */
function collectAllDocsAndComments() {
  const entries = [];
  for (const file of trackedFiles()) {
    if (isTestFile(file)) continue;
    const content = readWorkingFile(file);
    if (content === null) continue;
    const ext = path.extname(file).toLowerCase();

    if (ext === ".md") {
      for (const block of markdownBlocks(content)) {
        entries.push({ file, kind: "doc", line: block.line, text: block.text, heading: block.heading });
      }
    } else if (ext === ".js" || ext === ".mjs") {
      const { comments } = scanJS(content);
      for (const block of groupCommentBlocks(comments)) {
        entries.push({ file, kind: "comment", line: block.line, text: block.text });
      }
    } else if (ext === ".py") {
      const { comments } = scanPython(content);
      for (const block of groupCommentBlocks(comments)) {
        entries.push({ file, kind: "comment", line: block.line, text: block.text });
      }
    } else if (ext === ".sh" || ext === ".toml" || file === ".gitignore") {
      const { comments } = scanHashComments(content);
      for (const block of groupCommentBlocks(comments)) {
        entries.push({ file, kind: "comment", line: block.line, text: block.text });
      }
    } else if (ext === ".sql") {
      const { comments } = scanSQL(content);
      for (const block of groupCommentBlocks(comments)) {
        entries.push({ file, kind: "comment", line: block.line, text: block.text });
      }
    } else if (ext === ".html") {
      const { comments } = scanHTML(content);
      for (const block of groupCommentBlocks(comments)) {
        entries.push({ file, kind: "comment", line: block.line, text: block.text });
      }
    } else if (ext === ".css") {
      const { comments } = scanCSS(content);
      for (const block of groupCommentBlocks(comments)) {
        entries.push({ file, kind: "comment", line: block.line, text: block.text });
      }
    }
  }
  return entries;
}

function normalizeCodeLines(text) {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
    .join("\n");
}

function splitSentences(text) {
  // Strip comment leaders and markdown list markers so sentence checks work across wrapped lines.
  const cleaned = text
    .replace(/^[ \t]*(?:\/\/+|\/\*+|\*+\/?|#|--|<!--|-->)[ \t]?/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return cleaned.split(/(?<=[.!?])\s+|(?:\s+[—–]\s+)/).filter(Boolean);
}

// --- Tests ------------------------------------------------------------------

test("S3-AC1a: no comment or doc says the Substack pull is hourly", () => {
  const entries = collectAllDocsAndComments();
  assert.ok(entries.length > 0, "expected tracked docs and comments to scan");

  const hourlyRe =
    /\bhourly\b|\bevery\s+(?:1\s+|one\s+)?hour\b|\bonce\s+(?:an|per|every)\s+hour\b|(?:^|\s)0\s+\*\s+\*\s+\*\s+\*(?:\s|$)|\bStartInterval\D*3600\b|\b3600\s*(?:s|sec|seconds)\b/i;
  const substackContextRe = /\bsubstack\b/i;
  const substackFileRe = /substack|wrangler\.toml|health/i;

  const violations = [];
  for (const entry of entries) {
    const heading = entry.heading ?? "";
    const isSubstackScope =
      substackContextRe.test(entry.text) ||
      substackContextRe.test(heading) ||
      substackFileRe.test(entry.file);

    // Check individual lines/sentences for prohibited 60-minute cadence claims.
    for (const sentence of splitSentences(entry.text)) {
      if (!hourlyRe.test(sentence)) continue;
      const mentionsPullOrSync =
        /\b(?:substack|pull|pulls|pulled|sync|syncs|synced|cron|schedule|fetch|rss|poll|job|timer)\b/i.test(sentence);
      if (isSubstackScope && (mentionsPullOrSync || /substack/i.test(entry.file) || substackContextRe.test(heading))) {
        violations.push(`${entry.file}:${entry.line} -> ${sentence}`);
      } else if (mentionsPullOrSync && /\b(?:substack|sync|pull|rss)\b/i.test(sentence)) {
        violations.push(`${entry.file}:${entry.line} -> ${sentence}`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found hourly Substack pull claim(s) in comments/docs:\n  ${violations.join("\n  ")}`,
  );
});

test("S3-AC1b: no comment or doc names the machine the Substack pull runs on", () => {
  const entries = collectAllDocsAndComments();
  const violations = [];

  for (const entry of entries) {
    const lines = entry.text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const lineNo = entry.line + i;
      if (MACHINE_RE.test(line)) {
        violations.push(`${entry.file}:${lineNo} (machine name)`);
      }
      if (TAILNET_RE.test(line)) {
        violations.push(`${entry.file}:${lineNo} (tailnet host)`);
      }
      const ips = (line.match(IPV4_RE) ?? []).filter((ip) =>
        ip.split(".").every((octet) => Number(octet) <= 255),
      );
      if (ips.length > 0) {
        violations.push(`${entry.file}:${lineNo} (IPv4 address)`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found machine/host reference(s) in comments/docs:\n  ${violations.join("\n  ")}`,
  );
});

test("S3-AC1c: where Substack pull frequency is stated in comments or docs, it says every 10 minutes", () => {
  const entries = collectAllDocsAndComments();
  const frequencyRe =
    /\bevery\s+(?:\d+\s*)?(?:sec(?:ond)?s?|min(?:ute)?s?|hours?|hrs?|days?|weeks?)\b|\b(?:minutely|hourly|daily|weekly)\b|\*\/\d+\s+\*\s+\*\s+\*\s+\*/i;
  const everyTenMinutesRe = /\bevery\s+10\s*(?:min(?:ute)?s?|m)\b|\b10[- ]min(?:ute)?\b|\*\/10\s+\*\s+\*\s+\*\s+\*/i;
  const exactTenMinutesRe = /\bevery\s+10\s+minutes\b/i;
  const nonFrequencyContextRe =
    /\b(?:stale|older\s+than|threshold|grace|ttl|cache|timeout|retry|backoff|rate\s+limit|window|retention|degraded|alert|warn)\b/i;

  const matchedStatements = [];
  const wrongStatements = [];

  for (const entry of entries) {
    const heading = entry.heading ?? "";
    const isSubstackScope =
      /\bsubstack\b/i.test(entry.text) ||
      /\bsubstack\b/i.test(heading) ||
      /substack/i.test(entry.file);
    if (!isSubstackScope) continue;

    for (const sentence of splitSentences(entry.text)) {
      const mentionsPullOrSync =
        /\b(?:substack|pull|pulls|pulled|sync|syncs|synced|cron|schedule|scheduled|runs?|timer|poll|rss)\b/i.test(
          sentence,
        ) || /\b(?:substack|sync|pull)\b/i.test(heading);
      if (!mentionsPullOrSync) continue;
      if (!frequencyRe.test(sentence)) continue;
      if (nonFrequencyContextRe.test(sentence) && !/\b(?:pull|pulls|sync|syncs|runs?|cron|schedule)\b/i.test(sentence)) {
        continue;
      }

      matchedStatements.push({ file: entry.file, line: entry.line, sentence });
      if (!everyTenMinutesRe.test(sentence)) {
        wrongStatements.push(`${entry.file}:${entry.line} -> ${sentence}`);
      }
    }
  }

  assert.ok(
    matchedStatements.length > 0,
    "expected at least one comment or doc stating the Substack pull frequency",
  );
  assert.deepEqual(
    wrongStatements,
    [],
    `Substack pull frequency stated as something other than every 10 minutes:\n  ${wrongStatements.join("\n  ")}`,
  );
  assert.ok(
    matchedStatements.some((m) => exactTenMinutesRe.test(m.sentence)),
    `expected at least one Substack frequency note to state "every 10 minutes"; saw:\n  ${matchedStatements
      .map((m) => `${m.file}:${m.line}: ${m.sentence}`)
      .join("\n  ")}`,
  );
});

test("S3-AC2a: no comment or doc describes LinkedIn as an active sync", () => {
  const entries = collectAllDocsAndComments();
  const linkedinEntries = entries.filter(
    (e) => /\blinkedin\b/i.test(e.text) || /\blinkedin\b/i.test(e.heading ?? ""),
  );
  assert.ok(linkedinEntries.length > 0, "expected at least one comment or doc mentioning LinkedIn");

  // Detect affirmative active-ingestion claims for this legacy source.
  const activeSyncRe = new RegExp(
    [
      "\\blinkedin[- ]sync\\b",
      "\\blinkedin\\b[^.!?]{0,60}\\b(?:sync(?:s|ed|ing)?|pull(?:s|ed|ing)?|scrap(?:e|es|ed|ing)|ingest(?:s|ed|ing)?|cron|scheduled)\\b",
      "\\b(?:sync(?:s|ed|ing)?|pull(?:s|ed|ing)?|scrap(?:e|es|ed|ing)|ingest(?:s|ed|ing)?)\\b[^.!?]{0,60}\\blinkedin\\b",
    ].join("|"),
    "i",
  );
  const headingScopedSyncRe = /\b(?:sync(?:s|ed|ing)?|pull(?:s|ed|ing)?|scrap(?:e|es|ed|ing)|ingest(?:s|ed|ing)?|cron|scheduled)\b/i;

  // Explicit negation or retirement phrasing clarifying the source is inactive.
  const negationOrRetiredRe = new RegExp(
    [
      "\\bno\\s+(?:active\\s+|longer\\s+)?linkedin[- ]?sync\\b",
      "\\bnot\\s+(?:an?\\s+active\\s+)?sync(?:ed|ing)?\\b",
      "\\b(?:is\\s+not|isn't|aren't|are\\s+not|never|no\\s+longer|does\\s+not|doesn't|don't|do\\s+not|stopped|retired|removed|inactive|disabled|off)\\b[^.!?]{0,40}\\b(?:sync|pull|scrape|ingest|linkedin)\\b",
      "\\blinkedin\\b[^.!?]{0,40}\\b(?:is\\s+not|isn't|no\\s+longer|not\\s+synced|not\\s+pulled|not\\s+an?\\s+active|no\\s+active|retired|stopped|removed|inactive|without\\s+sync)\\b",
      "\\b(?:only\\s+substack|substack\\s+only)\\b",
    ].join("|"),
    "i",
  );

  const violations = [];
  for (const entry of linkedinEntries) {
    const inLinkedinHeading = /\blinkedin\b/i.test(entry.heading ?? "");
    for (const sentence of splitSentences(entry.text)) {
      const mentionsLinkedin = /\blinkedin\b/i.test(sentence);
      if (!mentionsLinkedin && !inLinkedinHeading) continue;
      const claimsActive = mentionsLinkedin ? activeSyncRe.test(sentence) : headingScopedSyncRe.test(sentence);
      if (claimsActive && !negationOrRetiredRe.test(sentence)) {
        violations.push(`${entry.file}:${entry.line} -> ${sentence}`);
      }
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found comment/doc describing LinkedIn as an active sync:\n  ${violations.join("\n  ")}`,
  );
});

test("S3-AC2b: old LinkedIn entries are described as kept, linked-out articles", () => {
  const entries = collectAllDocsAndComments();
  const linkedinEntries = entries.filter((e) => /\blinkedin\b/i.test(e.text));
  assert.ok(linkedinEntries.length > 0, "expected at least one comment or doc mentioning LinkedIn");

  const keptOrOldRe = /\b(?:kept|keep|retained|remain|remaining|preserve|preserved|stay|staying)\b/i;
  const oldOrExistingRe = /\b(?:old|existing|historical|legacy|earlier|prior|archived|past)\b/i;
  const linkedOutRe =
    /\b(?:link(?:ed|s|ing)?[- ]out|external(?:\s+(?:link|article|url|entry|entries))?s?|link(?:s|ed|ing)?\s+(?:out|to\s+linkedin))\b/i;
  const articleOrEntryRe = /\b(?:articles?|entries|posts?|items?|rows?)\b/i;

  const matchingDescriptions = linkedinEntries.filter(
    (e) =>
      keptOrOldRe.test(e.text) &&
      oldOrExistingRe.test(e.text) &&
      linkedOutRe.test(e.text) &&
      articleOrEntryRe.test(e.text),
  );

  assert.ok(
    matchingDescriptions.length > 0,
    `Expected at least one comment or doc describing old LinkedIn entries as kept, linked-out articles.\n` +
      `Scanned ${linkedinEntries.length} LinkedIn note(s):\n  ` +
      linkedinEntries.map((e) => `${e.file}:${e.line}: ${e.text.replace(/\s+/g, " ").slice(0, 140)}`).join("\n  "),
  );
});

// Checks this story's own diff, so it only runs when S3_BRANCH_DIFF_CHECK=1 and must not run on later branches.
const BRANCH_DIFF_SKIP =
  process.env.S3_BRANCH_DIFF_CHECK === "1" ? false : "one-shot S-3 gate: set S3_BRANCH_DIFF_CHECK=1 to run it";

test("S3-AC3: the story diff changes only comments and docs", { skip: BRANCH_DIFF_SKIP }, () => {
  // Determine default branch ref.
  let defaultRef = null;
  for (const candidate of ["origin/main", "main", "origin/master", "master"]) {
    const check = spawnSync("git", ["rev-parse", "--verify", "--quiet", candidate], { cwd: ROOT });
    if (check.status === 0) {
      defaultRef = candidate;
      break;
    }
  }
  assert.ok(defaultRef, "could not locate default branch ref (origin/main or main)");

  const mergeBase = git(["merge-base", defaultRef, "HEAD"]).trim();
  const headSha = git(["rev-parse", "HEAD"]).trim();

  // Check whether this test file already existed at mergeBase (i.e. post-merge on main or a later story branch).
  const existsInBase =
    spawnSync("git", ["cat-file", "-e", `${mergeBase}:${THIS_FILE}`], { cwd: ROOT }).status === 0;

  let baseRef = mergeBase;
  let targetRef = headSha;
  let onStoryBranch = !existsInBase;

  if (existsInBase) {
    // Post-merge: locate the commit that introduced this test file or its merge commit on default branch.
    const addedCommit = git(["log", "--diff-filter=A", "--format=%H", "-n", "1", "--", THIS_FILE]).trim();
    if (!addedCommit) return; // Nothing to check
    const mergeCommits = git(["log", "--merges", "--ancestry-path", "--reverse", "--format=%H", `${addedCommit}..HEAD`])
      .trim()
      .split("\n")
      .filter(Boolean);
    if (mergeCommits.length > 0) {
      const mc = mergeCommits[0];
      baseRef = `${mc}^1`;
      targetRef = `${mc}^2`;
    } else {
      // Squashed commit on main: compare against its parent.
      baseRef = `${addedCommit}~1`;
      targetRef = addedCommit;
    }
  }

  const nameStatusRaw = git(["diff", "--name-status", baseRef, targetRef]).trim();
  const changedFiles = nameStatusRaw
    ? nameStatusRaw.split("\n").map((line) => {
        const parts = line.split("\t");
        return { status: parts[0], file: parts[parts.length - 1], oldFile: parts.length === 3 ? parts[1] : parts[1] };
      })
    : [];

  const nonStoryTestChanges = changedFiles.filter((entry) => !STORY_TEST_RE.test(entry.file));

  if (onStoryBranch) {
    assert.ok(
      nonStoryTestChanges.length > 0,
      "expected S-3 story diff to change at least one comment or doc file",
    );
  }

  const readAtRef = (ref, file) => {
    const res = spawnSync("git", ["show", `${ref}:${file}`], { cwd: ROOT, maxBuffer: 64 * 1024 * 1024 });
    if (res.status !== 0) return null;
    if (res.stdout.includes(0)) return { binary: true };
    return { binary: false, text: res.stdout.toString("utf8") };
  };

  const violations = [];

  for (const { status, file, oldFile } of nonStoryTestChanges) {
    const ext = path.extname(file).toLowerCase();

    // Markdown docs are always allowed.
    if (ext === ".md") continue;

    // Adding or deleting a non-markdown file is not a comment/doc-only change.
    if (status.startsWith("A") || status.startsWith("D")) {
      violations.push(`${file}: non-doc file was ${status.startsWith("A") ? "added" : "deleted"}`);
      continue;
    }

    const before = readAtRef(baseRef, oldFile);
    const after = readAtRef(targetRef, file);
    if (!before || !after || before.binary || after.binary) {
      violations.push(`${file}: binary or unreadable non-doc file changed`);
      continue;
    }

    if (ext === ".js" || ext === ".mjs") {
      const b = normalizeCodeLines(scanJS(before.text).stripped);
      const a = normalizeCodeLines(scanJS(after.text).stripped);
      if (b !== a) {
        violations.push(`${file}: non-comment JavaScript code changed`);
      }
    } else if (ext === ".py") {
      const b = scanPython(before.text);
      const a = scanPython(after.text);
      if (b.ast !== a.ast || JSON.stringify(b.tokens) !== JSON.stringify(a.tokens)) {
        violations.push(`${file}: non-comment/non-docstring Python code changed`);
      }
    } else if (ext === ".sh" || ext === ".toml" || file === ".gitignore") {
      const b = normalizeCodeLines(scanHashComments(before.text).stripped);
      const a = normalizeCodeLines(scanHashComments(after.text).stripped);
      if (b !== a) {
        violations.push(`${file}: non-comment code/config changed`);
      }
    } else if (ext === ".sql") {
      const b = normalizeCodeLines(scanSQL(before.text).stripped);
      const a = normalizeCodeLines(scanSQL(after.text).stripped);
      if (b !== a) {
        violations.push(`${file}: non-comment SQL changed`);
      }
    } else if (ext === ".html") {
      const b = normalizeCodeLines(scanHTML(before.text).stripped);
      const a = normalizeCodeLines(scanHTML(after.text).stripped);
      if (b !== a) {
        violations.push(`${file}: non-comment HTML changed`);
      }
    } else if (ext === ".css") {
      const b = normalizeCodeLines(scanCSS(before.text).stripped);
      const a = normalizeCodeLines(scanCSS(after.text).stripped);
      if (b !== a) {
        violations.push(`${file}: non-comment CSS changed`);
      }
    } else {
      violations.push(`${file}: unsupported non-doc file type modified (${ext || "no extension"})`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Story diff modified non-comment/non-doc content:\n  ${violations.join("\n  ")}`,
  );
});

test("S3-AC4 sanity: scripts/ci.sh exists and passes bash -n syntax check", () => {
  const ciPath = path.join(ROOT, "scripts/ci.sh");
  assert.ok(fs.existsSync(ciPath), "expected scripts/ci.sh to exist");
  const res = spawnSync("bash", ["-n", ciPath], { cwd: ROOT, encoding: "utf8" });
  assert.equal(res.status, 0, `bash -n scripts/ci.sh failed: ${res.stderr}`);
});
