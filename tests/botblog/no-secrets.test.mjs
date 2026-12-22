// Fails if a tracked text file holds a credential, bucket or endpoint value for the bot blog feed.
// Patterns are built from fragments so this file does not match its own checks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SELF = relative(root, fileURLToPath(import.meta.url)).split(sep).join('/');

// Binding names from docs/bot-blog.md section 9.
const BINDING_NAMES = ['ENDPOINT', 'BUCKET', 'REGION', 'ACCESS_KEY_ID', 'SECRET_ACCESS_KEY'].map((n) => 'MOLBOT_' + 'S3_' + n);

// Explicit, documented allowlist of repo-relative paths allowed to name a Wasabi hostname. Empty by default.
const WASABI_HOST_ALLOWLIST = [];

const wasabiHost = new RegExp('s3\\.[a-z0-9-]*\\.?' + 'wasabi' + 'sys\\.com');
const awsKeyId = new RegExp('\\b(AK' + 'IA|AS' + 'IA)[A-Z0-9]{16}\\b');
const wasabiKeyAssign = new RegExp('access[_-]?key[a-z_-]*["\']?\\s*[:=]\\s*["\']?[A-Z0-9]{20}["\']?(?![A-Za-z0-9])', 'i');
const secretAssign = new RegExp('secret[a-z_-]*["\']?\\s*[:=]\\s*["\']?[A-Za-z0-9+/]{40}["\']?(?![A-Za-z0-9+/=])', 'i');
const bindingAssign = new RegExp('^\\s*["\']?(' + BINDING_NAMES.join('|') + ')["\']?\\s*[:=]\\s*(.*)$');

function listFiles() {
  try {
    const out = execFileSync('git', ['ls-files', '-z'], { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return out.split('\0').filter(Boolean).filter((f) => existsSync(join(root, f)));
  } catch {
    const skip = new Set(['node_modules', '.git', '.wrangler']);
    const files = [];
    const walk = (dir) => {
      for (const name of readdirSync(dir)) {
        if (skip.has(name)) continue;
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else files.push(relative(root, p).split(sep).join('/'));
      }
    };
    walk(root);
    return files;
  }
}

function readText(file) {
  const buf = readFileSync(join(root, file));
  if (buf.subarray(0, 8000).includes(0)) return null;
  return buf.toString('utf8');
}

const files = listFiles();
const texts = new Map();
for (const f of files) {
  if (f === SELF) continue;
  const t = readText(f);
  if (t !== null) texts.set(f, t);
}

function scan(check) {
  const hits = [];
  for (const [f, text] of texts) {
    text.split('\n').forEach((line, i) => {
      if (check(line, f)) hits.push(`${f}:${i + 1}`);
    });
  }
  return hits;
}

// A value counts as set when it is a non-empty literal (not an empty string).
const isLiteralValue = (v) => {
  const s = v.replace(/\s+#.*$/, '').replace(/[,;]\s*$/, '').trim();
  return s !== '' && s !== '""' && s !== "''";
};

test('scans a plausible set of tracked files', () => {
  assert.ok(texts.size > 10, 'expected to scan tracked text files');
});

test('no Wasabi endpoint hostname outside the allowlist', () => {
  const hits = scan((line, f) => wasabiHost.test(line) && !WASABI_HOST_ALLOWLIST.includes(f));
  assert.deepEqual(hits, []);
});

test('no AWS-style access key ids', () => {
  assert.deepEqual(scan((line) => awsKeyId.test(line)), []);
});

test('no 20-char uppercase key id assigned to an access key variable', () => {
  assert.deepEqual(scan((line) => wasabiKeyAssign.test(line)), []);
});

test('no 40-char base64 secret assigned to a secret variable', () => {
  assert.deepEqual(scan((line) => secretAssign.test(line)), []);
});

test('wrangler.toml [vars] and .dev.vars set none of the binding names to a value', () => {
  const hits = [];
  for (const [f, text] of texts) {
    const base = f.split('/').pop();
    const isDevVars = base === '.dev.vars' || base.startsWith('.dev.vars.');
    const isWrangler = base === 'wrangler.toml';
    if (!isDevVars && !isWrangler) continue;
    let inVars = isDevVars;
    text.split('\n').forEach((line, i) => {
      const header = line.match(/^\s*\[+\s*([^\]]+?)\s*\]+\s*(#.*)?$/);
      if (header) inVars = /^(env\.[^.]+\.)?vars$/.test(header[1]);
      const m = line.match(bindingAssign);
      if (m && inVars && isLiteralValue(m[2])) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('no wrangler.toml contains a binding name with a literal value', () => {
  const hits = [];
  for (const [f, text] of texts) {
    if (f.split('/').pop() !== 'wrangler.toml') continue;
    text.split('\n').forEach((line, i) => {
      const m = line.match(bindingAssign);
      if (m && isLiteralValue(m[2])) hits.push(`${f}:${i + 1}`);
    });
  }
  assert.deepEqual(hits, []);
});

test('detectors catch synthetic samples', () => {
  const keyId = 'AK' + 'IA' + 'A'.repeat(16);
  assert.ok(awsKeyId.test(keyId));
  assert.ok(wasabiHost.test('s3.' + 'eu-central-1.' + 'wasabi' + 'sys.com'));
  assert.ok(wasabiKeyAssign.test('access_key = "' + 'B'.repeat(20) + '"'));
  assert.ok(secretAssign.test('secret_key: "' + 'a'.repeat(40) + '"'));
  assert.ok(bindingAssign.test(BINDING_NAMES[0] + ' = "x"'));
  assert.ok(isLiteralValue('"x"') && !isLiteralValue('""'));
});
