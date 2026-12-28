/**
 * Independent acceptance tests for story S-3 (MH-036).
 *
 * Derived solely from the acceptance criteria and repository conventions.
 * Probe strings and patterns are assembled from fragments so this test file
 * never introduces forbidden terms into the tracked tree.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const s = (...parts) => parts.join("");

function git(...args) {
  return execFileSync("git", args, {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 26,
  });
}

function listTrackedFiles() {
  return git("ls-files", "-z").split("\0").filter(Boolean);
}

function isTestFile(relPath) {
  return (
    relPath.startsWith("tests/") ||
    /^scripts\/test_.*\.py$/.test(relPath) ||
    /\.test\.[cm]?[jt]sx?$/.test(relPath)
  );
}

function isDocFile(relPath) {
  const ext = path.extname(relPath).toLowerCase();
  return ext === ".md" || ext === ".txt" || relPath.startsWith("docs/");
}

function readTrackedUtf8(relPath) {
  const full = path.join(ROOT, relPath);
  const stat = fs.lstatSync(full);
  if (stat.isSymbolicLink()) return fs.readlinkSync(full);
  const buf = fs.readFileSync(full);
  if (buf.includes(0)) return null; // binary
  return buf.toString("utf8");
}

// --- Lexers for extracting & stripping comments -----------------------------

const REGEX_PREV_KEYWORDS = new Set([
  "return",
  "case",
  "throw",
  "delete",
  "void",
  "typeof",
  "in",
  "of",
  "instanceof",
  "new",
  "yield",
  "await",
  "else",
  "do",
]);

function canStartRegex(prevKind, prevValue) {
  if (prevKind === null) return true;
  if (prevKind === "keyword") return REGEX_PREV_KEYWORDS.has(prevValue);
  if (prevKind === "punct") {
    return ![")", "]", "}", "++", "--"].includes(prevValue);
  }
  return false;
}

/**
 * Scan JS/MJS/TS source, returning:
 * - comments: Array<{ line: number, endLine: number, text: string }>
 * - stripped: source with all comments removed (preserving newlines)
 */
function scanJs(src) {
  const comments = [];
  const out = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  let prevKind = null;
  let prevValue = "";
  const templateBraceDepth = [];

  while (i < n) {
    const ch = src[i];
    const next = src[i + 1];

    // Whitespace
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\f" || ch === "\v") {
      out.push(ch);
      i += 1;
      continue;
    }
    if (ch === "\n") {
      out.push(ch);
      line += 1;
      i += 1;
      continue;
    }

    // Line comment
    if (ch === "/" && next === "/") {
      const startLine = line;
      let j = i + 2;
      while (j < n && src[j] !== "\n") j += 1;
      comments.push({ line: startLine, endLine: startLine, text: src.slice(i + 2, j) });
      i = j;
      continue;
    }

    // Block comment
    if (ch === "/" && next === "*") {
      const startLine = line;
      let j = i + 2;
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) {
        if (src[j] === "\n") {
          line += 1;
          out.push("\n");
        }
        j += 1;
      }
      const text = src.slice(i + 2, j);
      comments.push({ line: startLine, endLine: line, text });
      out.push(" ");
      i = j < n ? j + 2 : n;
      continue;
    }

    // String literal (' or ")
    if (ch === "'" || ch === '"') {
      const quote = ch;
      let j = i + 1;
      out.push(ch);
      while (j < n) {
        const c = src[j];
        out.push(c);
        if (c === "\n") line += 1;
        if (c === "\\") {
          j += 1;
          if (j < n) {
            out.push(src[j]);
            if (src[j] === "\n") line += 1;
          }
          j += 1;
          continue;
        }
        if (c === quote) {
          j += 1;
          break;
        }
        j += 1;
      }
      prevKind = "literal";
      prevValue = quote;
      i = j;
      continue;
    }

    // Template literal start or continuation
    if (ch === "`") {
      out.push(ch);
      i += 1;
      while (i < n) {
        const c = src[i];
        out.push(c);
        if (c === "\n") line += 1;
        if (c === "\\") {
          i += 1;
          if (i < n) {
            out.push(src[i]);
            if (src[i] === "\n") line += 1;
          }
          i += 1;
          continue;
        }
        if (c === "`") {
          i += 1;
          prevKind = "literal";
          prevValue = "`";
          break;
        }
        if (c === "$" && src[i + 1] === "{") {
          out.push("{");
          i += 2;
          templateBraceDepth.push(0);
          prevKind = "punct";
          prevValue = "{";
          break;
        }
        i += 1;
      }
      continue;
    }

    // Track braces inside template literal expressions
    if (ch === "{" && templateBraceDepth.length > 0) {
      templateBraceDepth[templateBraceDepth.length - 1] += 1;
      out.push(ch);
      prevKind = "punct";
      prevValue = "{";
      i += 1;
      continue;
    }
    if (ch === "}" && templateBraceDepth.length > 0) {
      const top = templateBraceDepth[templateBraceDepth.length - 1];
      if (top === 0) {
        templateBraceDepth.pop();
        out.push(ch);
        i += 1;
        // Resume scanning template literal body
        while (i < n) {
          const c = src[i];
          out.push(c);
          if (c === "\n") line += 1;
          if (c === "\\") {
            i += 1;
            if (i < n) {
              out.push(src[i]);
              if (src[i] === "\n") line += 1;
            }
            i += 1;
            continue;
          }
          if (c === "`") {
            i += 1;
            prevKind = "literal";
            prevValue = "`";
            break;
          }
          if (c === "$" && src[i + 1] === "{") {
            out.push("{");
            i += 2;
            templateBraceDepth.push(0);
            prevKind = "punct";
            prevValue = "{";
            break;
          }
          i += 1;
        }
        continue;
      } else {
        templateBraceDepth[templateBraceDepth.length - 1] = top - 1;
        out.push(ch);
        prevKind = "punct";
        prevValue = "}";
        i += 1;
        continue;
      }
    }

    // Regex literal
    if (ch === "/" && canStartRegex(prevKind, prevValue)) {
      let j = i + 1;
      let inClass = false;
      out.push(ch);
      while (j < n) {
        const c = src[j];
        out.push(c);
        if (c === "\n") {
          line += 1;
          j += 1;
          break;
        }
        if (c === "\\") {
          j += 1;
          if (j < n) {
            out.push(src[j]);
            if (src[j] === "\n") line += 1;
          }
          j += 1;
          continue;
        }
        if (c === "[") inClass = true;
        else if (c === "]") inClass = false;
        else if (c === "/" && !inClass) {
          j += 1;
          while (j < n && /[a-z]/i.test(src[j])) {
            out.push(src[j]);
            j += 1;
          }
          break;
        }
        j += 1;
      }
      prevKind = "literal";
      prevValue = "/";
      i = j;
      continue;
    }

    // Identifier / keyword
    if (/[A-Za-z_$]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(src[j])) j += 1;
      const word = src.slice(i, j);
      out.push(word);
      prevKind = REGEX_PREV_KEYWORDS.has(word) ? "keyword" : "ident";
      prevValue = word;
      i = j;
      continue;
    }

    // Number
    if (/[0-9]/.test(ch)) {
      let j = i + 1;
      while (j < n && /[0-9a-zA-Z._]/.test(src[j])) j += 1;
      const num = src.slice(i, j);
      out.push(num);
      prevKind = "literal";
      prevValue = num;
      i = j;
      continue;
    }

    // Multi-char punctuator ++ / --
    if ((ch === "+" && next === "+") || (ch === "-" && next === "-")) {
      out.push(ch, next);
      prevKind = "punct";
      prevValue = ch + next;
      i += 2;
      continue;
    }

    out.push(ch);
    prevKind = "punct";
    prevValue = ch;
    i += 1;
  }

  return { comments, stripped: out.join("") };
}

/**
 * Scan Hash-comment languages (.sh, .toml, .yml, .yaml, .gitignore).
 * Preserves shebang on line 1 for shell scripts as code, not a comment.
 */
function scanHashLang(src, { preserveShebang = false } = {}) {
  const comments = [];
  const outLines = [];
  const lines = src.split("\n");

  for (let idx = 0; idx < lines.length; idx += 1) {
    const raw = lines[idx];
    if (preserveShebang && idx === 0 && raw.startsWith("#!")) {
      outLines.push(raw);
      continue;
    }

    let inSingle = false;
    let inDouble = false;
    let commentStart = -1;
    for (let i = 0; i < raw.length; i += 1) {
      const c = raw[i];
      if (inSingle) {
        if (c === "'") inSingle = false;
        continue;
      }
      if (inDouble) {
        if (c === "\\") {
          i += 1;
          continue;
        }
        if (c === '"') inDouble = false;
        continue;
      }
      if (c === "\\") {
        i += 1;
        continue;
      }
      if (c === "'") {
        inSingle = true;
        continue;
      }
      if (c === '"') {
        inDouble = true;
        continue;
      }
      if (c === "#") {
        // In shell, # starts a comment at start-of-line or after whitespace/command separator.
        if (i === 0 || /[\s;|&(]/.test(raw[i - 1])) {
          commentStart = i;
          break;
        }
      }
    }

    if (commentStart >= 0) {
      comments.push({ line: idx + 1, endLine: idx + 1, text: raw.slice(commentStart + 1) });
      outLines.push(raw.slice(0, commentStart));
    } else {
      outLines.push(raw);
    }
  }

  return { comments, stripped: outLines.join("\n") };
}

function scanCss(src) {
  const comments = [];
  const out = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      const q = ch;
      out.push(ch);
      i += 1;
      while (i < n) {
        const c = src[i];
        out.push(c);
        if (c === "\n") line += 1;
        if (c === "\\") {
          i += 1;
          if (i < n) {
            out.push(src[i]);
            if (src[i] === "\n") line += 1;
          }
          i += 1;
          continue;
        }
        i += 1;
        if (c === q) break;
      }
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const startLine = line;
      let j = i + 2;
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) {
        if (src[j] === "\n") {
          line += 1;
          out.push("\n");
        }
        j += 1;
      }
      comments.push({ line: startLine, endLine: line, text: src.slice(i + 2, j) });
      out.push(" ");
      i = j < n ? j + 2 : n;
      continue;
    }
    if (ch === "\n") line += 1;
    out.push(ch);
    i += 1;
  }
  return { comments, stripped: out.join("") };
}

function scanHtml(src) {
  const comments = [];
  const out = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  while (i < n) {
    if (src.startsWith("<!--", i)) {
      const startLine = line;
      const end = src.indexOf("-->", i + 4);
      const stop = end === -1 ? n : end;
      const text = src.slice(i + 4, stop);
      for (const ch of text) {
        if (ch === "\n") {
          line += 1;
          out.push("\n");
        }
      }
      comments.push({ line: startLine, endLine: line, text });
      i = end === -1 ? n : end + 3;
      continue;
    }
    if (src[i] === "\n") line += 1;
    out.push(src[i]);
    i += 1;
  }
  return { comments, stripped: out.join("") };
}

function scanSql(src) {
  const comments = [];
  const out = [];
  let i = 0;
  let line = 1;
  const n = src.length;
  while (i < n) {
    const ch = src[i];
    if (ch === "'" || ch === '"') {
      const q = ch;
      out.push(ch);
      i += 1;
      while (i < n) {
        const c = src[i];
        out.push(c);
        if (c === "\n") line += 1;
        i += 1;
        if (c === q) {
          if (src[i] === q) {
            out.push(src[i]);
            i += 1;
            continue;
          }
          break;
        }
      }
      continue;
    }
    if (ch === "-" && src[i + 1] === "-") {
      const startLine = line;
      let j = i + 2;
      while (j < n && src[j] !== "\n") j += 1;
      comments.push({ line: startLine, endLine: startLine, text: src.slice(i + 2, j) });
      i = j;
      continue;
    }
    if (ch === "/" && src[i + 1] === "*") {
      const startLine = line;
      let j = i + 2;
      while (j < n && !(src[j] === "*" && src[j + 1] === "/")) {
        if (src[j] === "\n") {
          line += 1;
          out.push("\n");
        }
        j += 1;
      }
      comments.push({ line: startLine, endLine: line, text: src.slice(i + 2, j) });
      out.push(" ");
      i = j < n ? j + 2 : n;
      continue;
    }
    if (ch === "\n") line += 1;
    out.push(ch);
    i += 1;
  }
  return { comments, stripped: out.join("") };
}

const PY_INSPECT_SCRIPT = `
import ast, io, json, sys, tokenize

src = sys.stdin.read()
tree = ast.parse(src)

docstring_spans = set()
docstrings = []

def visit(node):
    if isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef, ast.AsyncFunctionDef)):
        if (
            node.body
            and isinstance(node.body[0], ast.Expr)
            and isinstance(node.body[0].value, ast.Constant)
            and isinstance(node.body[0].value.value, str)
        ):
            expr = node.body[0]
            val = expr.value
            docstring_spans.add((val.lineno, val.col_offset, val.end_lineno, val.end_col_offset))
            docstrings.append({
                "line": val.lineno,
                "endLine": val.end_lineno or val.lineno,
                "text": val.value,
            })
            node.body = node.body[1:]
    for child in ast.iter_child_nodes(node):
        visit(child)

visit(tree)

comments = []
code_tokens = []
skip_next_newline = False
for tok in tokenize.generate_tokens(io.StringIO(src).readline):
    if tok.type == tokenize.COMMENT:
        comments.append({
            "line": tok.start[0],
            "endLine": tok.end[0],
            "text": tok.string[1:],
        })
        continue
    if tok.type in (tokenize.NL, tokenize.ENCODING, tokenize.ENDMARKER):
        continue
    if tok.type == tokenize.STRING:
        span = (tok.start[0], tok.start[1], tok.end[0], tok.end[1])
        if span in docstring_spans:
            skip_next_newline = True
            continue
    if tok.type == tokenize.NEWLINE and skip_next_newline:
        skip_next_newline = False
        continue
    skip_next_newline = False
    code_tokens.append([tok.type, tok.string])

print(json.dumps({
    "comments": comments + docstrings,
    "astDump": ast.dump(tree),
    "codeTokens": code_tokens,
}))
`;

function scanPython(src) {
  const res = spawnSync("python3", ["-c", PY_INSPECT_SCRIPT], {
    input: src,
    encoding: "utf8",
    maxBuffer: 1 << 24,
  });
  if (res.status !== 0) {
    throw new Error(`python3 inspect failed: ${res.stderr}`);
  }
  return JSON.parse(res.stdout);
}

/**
 * Merge consecutive line comments into logical comment blocks so multi-line
 * notes are checked as coherent units as well as line-by-line.
 */
function mergeCommentBlocks(comments) {
  const sorted = [...comments].sort((a, b) => a.line - b.line);
  const blocks = [];
  for (const c of sorted) {
    const prev = blocks[blocks.length - 1];
    if (prev && c.line <= prev.endLine + 1) {
      prev.endLine = Math.max(prev.endLine, c.endLine);
      prev.text += "\n" + c.text;
    } else {
      blocks.push({ line: c.line, endLine: c.endLine, text: c.text });
    }
  }
  return blocks;
}

/**
 * Extract documentation/comment blocks from any tracked non-test file.
 * Returns Array<{ file, line, endLine, text, isDoc }>.
 */
function extractDocsAndComments(relPath, content) {
  if (content === null) return [];
  const ext = path.extname(relPath).toLowerCase();

  if (isDocFile(relPath)) {
    const blocks = [];
    const lines = content.split("\n");
    let start = 1;
    let buf = [];
    const flush = (endLine) => {
      const text = buf.join("\n").trim();
      if (text) blocks.push({ file: relPath, line: start, endLine, text, isDoc: true });
      buf = [];
    };
    for (let i = 0; i < lines.length; i += 1) {
      if (lines[i].trim() === "") {
        flush(i);
        start = i + 2;
      } else {
        if (buf.length === 0) start = i + 1;
        buf.push(lines[i]);
      }
    }
    flush(lines.length);
    return blocks;
  }

  let comments = [];
  if ([".js", ".mjs", ".cjs", ".ts", ".jsx", ".tsx"].includes(ext)) {
    comments = scanJs(content).comments;
  } else if (ext === ".py") {
    comments = scanPython(content).comments;
  } else if ([".sh", ".toml", ".yml", ".yaml"].includes(ext) || relPath === ".gitignore") {
    comments = scanHashLang(content, { preserveShebang: ext === ".sh" }).comments;
  } else if (ext === ".css") {
    comments = scanCss(content).comments;
  } else if (ext === ".html") {
    comments = scanHtml(content).comments;
  } else if (ext === ".sql") {
    comments = scanSql(content).comments;
  } else {
    return [];
  }

  return mergeCommentBlocks(comments).map((b) => ({
    file: relPath,
    line: b.line,
    endLine: b.endLine,
    text: b.text,
    isDoc: false,
  }));
}

function collectAllNonTestBlocks() {
  const blocks = [];
  for (const file of listTrackedFiles()) {
    if (isTestFile(file)) continue;
    const text = readTrackedUtf8(file);
    if (text === null) continue;
    blocks.push(...extractDocsAndComments(file, text));
  }
  return blocks;
}

function normalizeStrippedCode(src) {
  return src
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/g, ""))
    .filter((line) => line.trim() !== "")
    .join("\n");
}

function hasOnlyCommentChanges(relPath, baseContent, headContent) {
  if (isDocFile(relPath)) return { ok: true };
  const ext = path.extname(relPath).toLowerCase();

  if (ext === ".py") {
    const baseInfo = scanPython(baseContent);
    const headInfo = scanPython(headContent);
    if (baseInfo.astDump !== headInfo.astDump) {
      return { ok: false, reason: "Python executable AST changed" };
    }
    if (JSON.stringify(baseInfo.codeTokens) !== JSON.stringify(headInfo.codeTokens)) {
      return { ok: false, reason: "Python non-comment/non-docstring tokens changed" };
    }
    return { ok: true };
  }

  let baseStripped;
  let headStripped;
  if ([".js", ".mjs", ".cjs", ".ts", ".jsx", ".tsx"].includes(ext)) {
    baseStripped = scanJs(baseContent).stripped;
    headStripped = scanJs(headContent).stripped;
  } else if ([".sh", ".toml", ".yml", ".yaml"].includes(ext) || relPath === ".gitignore") {
    const opts = { preserveShebang: ext === ".sh" };
    baseStripped = scanHashLang(baseContent, opts).stripped;
    headStripped = scanHashLang(headContent, opts).stripped;
  } else if (ext === ".css") {
    baseStripped = scanCss(baseContent).stripped;
    headStripped = scanCss(headContent).stripped;
  } else if (ext === ".html") {
    baseStripped = scanHtml(baseContent).stripped;
    headStripped = scanHtml(headContent).stripped;
  } else if (ext === ".sql") {
    baseStripped = scanSql(baseContent).stripped;
    headStripped = scanSql(headContent).stripped;
  } else {
    return { ok: false, reason: `unsupported non-doc file type (${ext || relPath})` };
  }

  if (normalizeStrippedCode(baseStripped) !== normalizeStrippedCode(headStripped)) {
    return { ok: false, reason: "non-comment code/config changed" };
  }
  return { ok: true };
}

// --- Probe patterns (assembled dynamically from fragments) ------------------

const HOURLY_RE = new RegExp(
  [
    s("\\b", "hou", "rly", "\\b"),
    s("\\bevery\\s+(?:1\\s+)?", "ho", "ur", "\\b"),
    s("\\bonce\\s+(?:an|per)\\s+", "ho", "ur", "\\b"),
    s("\\beach\\s+", "ho", "ur", "\\b"),
    s("\\bper\\s+", "ho", "ur", "\\b"),
    s("\\b0\\s+\\*\\s+\\*\\s+\\*\\s+\\*"),
    s("\\bevery\\s+60\\s+min(?:ute)?s?\\b"),
  ].join("|"),
  "i",
);

const MACHINE_PARTS = [
  [s("m", "ac"), s("mi", "ni")],
  [s("m", "ac"), s("bo", "ok")],
  [s("thi", "nk"), s("p", "ad")],
  [s("w", "d"), s("ubu", "ntu")],
];
const MACHINE_NAME_RE = new RegExp(
  `(?<![A-Za-z0-9])(?:${MACHINE_PARTS.map((p) => p.join("[-_ ]?")).join("|")})(?![A-Za-z0-9])`,
  "i",
);
const HOST_LEAK_RE = new RegExp(
  [
    s("\\.", "t", "s", "\\.", "n", "e", "t\\b"),
    s("(?<!\\.)\\b(?!env\\.", "lo", "cal\\b)[a-z0-9-]+\\.", "lo", "cal\\b"),
    s("\\b(?:", "laun", "chd", "|", "laun", "chctl", ")\\b"),
  ].join("|"),
  "i",
);

// Cadence patterns for frequency statements.
const CADENCE_EVERY_MIN_RE = /\bevery\s+(\d+)\s*(?:min(?:ute)?s?|m\b)/gi;
const CADENCE_EVERY_HR_RE = new RegExp(s("\\bevery\\s+(\\d+)?\\s*", "ho", "urs?\\b"), "gi");
const CADENCE_CRON_MIN_RE = /\*\/(\d+)\s+\*\s+\*\s+\*\s+\*/g;
const CADENCE_WORD_RE = new RegExp(
  s("\\b(", "hou", "rly|daily|weekly)\\b"),
  "gi",
);
const TEN_MINUTE_RE = /\b(?:every\s+10\s+min(?:ute)?s?|10[- ]minute(?:s)?|\*\/10\s+\*\s+\*\s+\*\s+\*)\b/i;

// Patterns detecting disallowed ongoing-ingestion claims for the retired external source.
const LINKEDIN_WORD = s("link", "edin");
const LINKEDIN_RE = new RegExp(`\\b${LINKEDIN_WORD}\\b`, "i");

const ACTIVE_LINKEDIN_PATTERNS = [
  new RegExp(
    `\\b(?:syncs|syncing|pulls|pulling|polls|polling|fetches|fetching|scrapes|scraping|imports|importing|ingests|ingesting)\\s+(?:from\\s+|new\\s+|latest\\s+)?${LINKEDIN_WORD}\\b`,
    "i",
  ),
  new RegExp(
    `\\b${LINKEDIN_WORD}[\\s-]+(?:sync|poller|pull|ingest|importer|scraper|cron|job|script)\\s+(?:runs|pulls|pushes|fetches|syncs|polls|imports|ingests|updates)\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:active|ongoing|scheduled|periodic|automated|automatic|runs\\s+(?:the\\s+)?)\\s*${LINKEDIN_WORD}[\\s-]+(?:sync|pull|poll|ingest|import)\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:substack\\s*(?:and|&|/|\\+)\\s*${LINKEDIN_WORD}|${LINKEDIN_WORD}\\s*(?:and|&|/|\\+)\\s*substack)\\s+(?:sync|pull|poll|ingest|feed|refresh)\\b`,
    "i",
  ),
  new RegExp(
    `\\b(?:syncs|syncing|pulls|pulling|polls|polling|ingests|ingesting|fetches|fetching)\\s+(?:from\\s+)?(?:substack\\s*(?:and|&|/|\\+)\\s*${LINKEDIN_WORD}|${LINKEDIN_WORD}\\s*(?:and|&|/|\\+)\\s*substack)\\b`,
    "i",
  ),
  new RegExp(`\\bkeeps\\s+${LINKEDIN_WORD}\\s+(?:in\\s+sync|synced|up[- ]to[- ]date)\\b`, "i"),
];

const NEGATED_OR_HISTORICAL_RE =
  /\b(?:not\s+synced|isn't\s+synced|is\s+not\s+synced|no\s+longer|does\s+not\s+sync|doesn't\s+sync|never\s+synced|not\s+an?\s+active|no\s+active|retired|stopped|discontinued|removed|former|formerly|previously|used\s+to|historical|legacy|old\b|archived|frozen|static|kept\b|retained|preserved)\b/i;

const KEPT_RE = /\b(?:kept|keep|retained|preserved|existing|old|historical|legacy|static|archived)\b/i;
const LINKED_OUT_RE =
  /\b(?:linked[- ]?out|link[- ]?out|links?\s+out|external\s+(?:link|article|entry|post|url)s?|open(?:s|ing)?\s+(?:on|at)\s+linkedin|point(?:s|ing)?\s+(?:out\s+)?to\s+linkedin)\b/i;

function splitSentences(text) {
  return text
    .replace(/\r\n/g, "\n")
    .split(/(?<=[.!?])\s+|\n+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

// --- Self-tests for comment/code analyzers ----------------------------------

test("analyzer self-test: JS comment scanner ignores URLs and regex literals and detects code edits", () => {
  const before = [
    "// note one",
    'const url = "https://example.com//not-a-comment";',
    "const re = /foo\\/\\/bar/i; // trailing note",
    "export const n = 10;",
  ].join("\n");
  const commentOnlyAfter = [
    "/* updated note */",
    'const url = "https://example.com//not-a-comment";',
    "const re = /foo\\/\\/bar/i;",
    "export const n = 10;",
  ].join("\n");
  const codeChangedAfter = before.replace("n = 10", "n = 20");

  const scanned = scanJs(before);
  assert.equal(scanned.comments.length, 2);
  assert.equal(hasOnlyCommentChanges("shared/example.js", before, commentOnlyAfter).ok, true);
  assert.equal(hasOnlyCommentChanges("shared/example.js", before, codeChangedAfter).ok, false);
});

test("analyzer self-test: Python scanner allows comment/docstring edits and rejects code edits", () => {
  const before = [
    '"""Old module note."""',
    "# line comment",
    "def run(x=10):",
    '    return "literal string"',
  ].join("\n");
  const docAndCommentAfter = [
    '"""New module note."""',
    "# updated comment",
    "def run(x=10):",
    '    return "literal string"',
  ].join("\n");
  const codeChangedAfter = before.replace("x=10", "x=20");
  const stringChangedAfter = before.replace("literal string", "changed string");

  assert.equal(hasOnlyCommentChanges("scripts/example.py", before, docAndCommentAfter).ok, true);
  assert.equal(hasOnlyCommentChanges("scripts/example.py", before, codeChangedAfter).ok, false);
  assert.equal(hasOnlyCommentChanges("scripts/example.py", before, stringChangedAfter).ok, false);
});

// --- Acceptance Criterion 1 -------------------------------------------------

test("AC1: no comment or doc says the Substack pull runs at the old 1-hour cadence", () => {
  const blocks = collectAllNonTestBlocks();
  const offenders = [];

  for (const block of blocks) {
    const isSubstackOrHealthFile = /(?:substack|health-core|functions\/api\/health\.js)/i.test(
      block.file,
    );
    const isBotBlogDoc = /bot-blog/i.test(block.file);
    const blockMentionsSubstack = /\bsubstack\b/i.test(block.text);
    const blockMentionsSyncPull = /\b(?:sync|pull|poll(?:er|ing|s)?)\b/i.test(block.text);

    for (const sentence of splitSentences(block.text)) {
      if (!HOURLY_RE.test(sentence)) continue;
      if (isSubstackOrHealthFile || blockMentionsSubstack) {
        offenders.push(`${block.file}:${block.line}: ${sentence}`);
      } else if (!isBotBlogDoc && blockMentionsSyncPull) {
        offenders.push(`${block.file}:${block.line}: ${sentence}`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Found stale 1-hour pull cadence in comments/docs:\n  ${offenders.join("\n  ")}`,
  );
});

test("AC1: no comment or doc names the machine the Substack pull runs on", () => {
  const blocks = collectAllNonTestBlocks();
  const offenders = [];

  for (const block of blocks) {
    const lines = block.text.split("\n");
    lines.forEach((lineText, idx) => {
      if (MACHINE_NAME_RE.test(lineText) || HOST_LEAK_RE.test(lineText)) {
        offenders.push(`${block.file}:${block.line + idx}`);
      }
    });
  }

  assert.deepEqual(
    offenders,
    [],
    `Found machine/host name in comments/docs at:\n  ${offenders.join("\n  ")}`,
  );
});

test("AC1: where Substack pull frequency is stated in comments or docs, it says every 10 minutes", () => {
  const blocks = collectAllNonTestBlocks();
  const tenMinuteMentions = [];
  const wrongCadences = [];

  for (const block of blocks) {
    const inSubstackFile = /substack/i.test(block.file);
    const mentionsSubstack = /\bsubstack\b/i.test(block.text);
    if (!inSubstackFile && !mentionsSubstack) continue;

    for (const sentence of splitSentences(block.text)) {
      const sentenceAboutSubstackPull =
        inSubstackFile ||
        (/\bsubstack\b/i.test(sentence) &&
          /\b(pull|sync|poll|run|cron|schedule|refresh|ingest|feed|every|minute|cadence|interval)\b/i.test(
            sentence,
          ));
      if (!sentenceAboutSubstackPull) continue;

      if (TEN_MINUTE_RE.test(sentence)) {
        tenMinuteMentions.push(`${block.file}:${block.line}: ${sentence}`);
      }

      // Check every explicit minute cadence in this sentence.
      for (const m of sentence.matchAll(CADENCE_EVERY_MIN_RE)) {
        if (Number(m[1]) !== 10) {
          wrongCadences.push(`${block.file}:${block.line} (${m[0]}): ${sentence}`);
        }
      }
      for (const m of sentence.matchAll(CADENCE_CRON_MIN_RE)) {
        if (Number(m[1]) !== 10) {
          wrongCadences.push(`${block.file}:${block.line} (${m[0]}): ${sentence}`);
        }
      }
      for (const m of sentence.matchAll(CADENCE_EVERY_HR_RE)) {
        wrongCadences.push(`${block.file}:${block.line} (${m[0]}): ${sentence}`);
      }
      for (const m of sentence.matchAll(CADENCE_WORD_RE)) {
        wrongCadences.push(`${block.file}:${block.line} (${m[0]}): ${sentence}`);
      }
    }
  }

  assert.ok(
    tenMinuteMentions.length > 0,
    "Expected at least one comment or doc to state the Substack pull runs every 10 minutes",
  );
  assert.deepEqual(
    wrongCadences,
    [],
    `Found Substack pull frequency other than every 10 minutes:\n  ${wrongCadences.join("\n  ")}`,
  );
});

// --- Acceptance Criterion 2 -------------------------------------------------

test("AC2: no comment or doc describes LinkedIn as an active sync", () => {
  const blocks = collectAllNonTestBlocks();
  const offenders = [];

  for (const block of blocks) {
    if (!LINKEDIN_RE.test(block.text)) continue;

    for (const sentence of splitSentences(block.text)) {
      if (!LINKEDIN_RE.test(sentence)) continue;
      if (NEGATED_OR_HISTORICAL_RE.test(sentence)) continue;

      for (const pattern of ACTIVE_LINKEDIN_PATTERNS) {
        if (pattern.test(sentence)) {
          offenders.push(`${block.file}:${block.line}: ${sentence}`);
          break;
        }
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `Found comment or doc describing LinkedIn as an active sync:\n  ${offenders.join("\n  ")}`,
  );
});

test("AC2: docs/comments describe the old LinkedIn entries as kept, linked-out articles", () => {
  const blocks = collectAllNonTestBlocks();
  const linkedinBlocks = blocks.filter((b) => LINKEDIN_RE.test(b.text));

  assert.ok(
    linkedinBlocks.length > 0,
    "Expected docs or comments mentioning the old LinkedIn entries",
  );

  const keptAndLinkedOut = linkedinBlocks.filter(
    (b) => KEPT_RE.test(b.text) && LINKED_OUT_RE.test(b.text),
  );

  assert.ok(
    keptAndLinkedOut.length > 0,
    "Expected at least one doc or comment describing the old LinkedIn entries as kept, linked-out articles",
  );
});

// --- Acceptance Criterion 3 -------------------------------------------------

test("AC3: story branch diff (excluding tests/) changes only comments and docs", () => {
  const currentBranch = git("rev-parse", "--abbrev-ref", "HEAD").trim();
  const checkEnabled =
    currentBranch === "dis/motethansen-3-S-3" || process.env.S3_VERIFY_DIFF === "1";
  if (!checkEnabled) return;

  let baseRef = "origin/main";
  try {
    git("rev-parse", "--verify", baseRef);
  } catch {
    baseRef = "main";
  }
  const baseCommit = git("merge-base", baseRef, "HEAD").trim();

  const rawDiff = git("diff", "--name-status", "-z", `${baseCommit}..HEAD`);
  const parts = rawDiff.split("\0");
  const changed = [];
  for (let i = 0; i < parts.length; ) {
    const status = parts[i++];
    if (!status) break;
    if (status.startsWith("R") || status.startsWith("C")) {
      const fromPath = parts[i++];
      const toPath = parts[i++];
      changed.push({ status, fromPath, path: toPath });
    } else {
      const filePath = parts[i++];
      changed.push({ status, path: filePath });
    }
  }

  const nonTestChanged = changed.filter((entry) => !isTestFile(entry.path));
  assert.ok(
    nonTestChanged.length > 0,
    "Expected at least one non-test file to be changed on the story branch",
  );

  const violations = [];
  for (const entry of nonTestChanged) {
    if (isDocFile(entry.path)) continue;

    if (entry.status !== "M") {
      violations.push(`${entry.path}: non-doc file has git status ${entry.status}`);
      continue;
    }

    const baseContent = git("show", `${baseCommit}:${entry.path}`);
    const headContent = git("show", `HEAD:${entry.path}`);
    const check = hasOnlyCommentChanges(entry.path, baseContent, headContent);
    if (!check.ok) {
      violations.push(`${entry.path}: ${check.reason}`);
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Story diff changed non-comment/non-doc content:\n  ${violations.join("\n  ")}`,
  );
});
