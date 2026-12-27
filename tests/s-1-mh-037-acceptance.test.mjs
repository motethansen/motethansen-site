// Independent acceptance tests for S-1 (MH-037): one local command (bash scripts/ci.sh) runs every check, with no GitHub Actions.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CI_SCRIPT = path.join(ROOT, 'scripts', 'ci.sh');
const BASH = '/bin/bash';

function writeSandboxFile(baseDir, relPath, content) {
  const full = path.join(baseDir, relPath);
  mkdirSync(path.dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
}

function makeSandbox({ nodeTests = {}, pyTests = {}, extraFiles = {}, linkDeps = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'mh037-ci-sandbox-'));
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  mkdirSync(path.join(dir, 'tests'), { recursive: true });
  copyFileSync(CI_SCRIPT, path.join(dir, 'scripts', 'ci.sh'));

  // Mirror documented workers/articles dependency directory if present in the repo.
  const workersPkg = path.join(ROOT, 'workers', 'articles', 'package.json');
  const workersNodeModules = path.join(ROOT, 'workers', 'articles', 'node_modules');
  if (existsSync(workersPkg) || existsSync(workersNodeModules)) {
    mkdirSync(path.join(dir, 'workers', 'articles'), { recursive: true });
    if (existsSync(workersPkg)) {
      copyFileSync(workersPkg, path.join(dir, 'workers', 'articles', 'package.json'));
    }
    if (linkDeps && existsSync(workersNodeModules)) {
      symlinkSync(workersNodeModules, path.join(dir, 'workers', 'articles', 'node_modules'));
    }
  }

  for (const [rel, content] of Object.entries(nodeTests)) {
    writeSandboxFile(dir, rel, content);
  }
  for (const [rel, content] of Object.entries(pyTests)) {
    writeSandboxFile(dir, rel, content);
  }
  for (const [rel, content] of Object.entries(extraFiles)) {
    writeSandboxFile(dir, rel, content);
  }

  // Initialize a minimal git repo in case the script queries git for repo root.
  execFileSync('git', ['init', '-q'], { cwd: dir });

  return dir;
}

function runCi(cwd, { env } = {}) {
  const cleanEnv = env || {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: process.env.HOME || os.homedir(),
    TMPDIR: process.env.TMPDIR || os.tmpdir(),
  };
  return new Promise((resolve) => {
    execFile(
      BASH,
      ['scripts/ci.sh'],
      { cwd, env: cleanEnv, timeout: 60_000, maxBuffer: 10 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const code = err ? (typeof err.code === 'number' ? err.code : 1) : 0;
        resolve({ code, stdout, stderr });
      },
    );
  });
}

function makeFilteredBinDir(excludePattern) {
  const binDir = mkdtempSync(path.join(os.tmpdir(), 'mh037-bin-'));
  const seen = new Set();
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir || !existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (seen.has(name) || excludePattern.test(name)) continue;
      const target = path.join(dir, name);
      try {
        const st = lstatSync(target);
        if (st.isDirectory()) continue;
        symlinkSync(target, path.join(binDir, name));
        seen.add(name);
      } catch {
        // Ignore unreadable or disappearing entries.
      }
    }
  }
  return binDir;
}

function nodeTestRecording(relPath, { shouldPass = true } = {}) {
  return `import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFileSync } from 'node:fs';
const log = process.env.CI_TEST_LOG;
if (log) appendFileSync(log, ${JSON.stringify(relPath + '\n')});
test(${JSON.stringify('case in ' + relPath)}, () => {
  assert.equal(${shouldPass ? '1, 1' : '1, 2'});
});
`;
}

function pyTestRecording(relPath, { shouldPass = true } = {}) {
  return `import os
import unittest

log = os.environ.get("CI_TEST_LOG")
if log:
    with open(log, "a", encoding="utf-8") as fh:
        fh.write(${JSON.stringify(relPath + '\n')})

class SampleTest(unittest.TestCase):
    def test_case(self):
        self.assertEqual(1, ${shouldPass ? '1' : '2'})
`;
}

function getCiLines(output) {
  return output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^ci:/i.test(l));
}

function parseCiCounts(line) {
  const passMatch =
    line.match(/\bpass(?:ed)?\s*[:=]\s*(\d+)\b/i) ||
    line.match(/(?<![:=])\b(\d+)\s+pass(?:ed|ing)?\b/i) ||
    line.match(/\bpass(?:ed)?\s+(\d+)\b/i);
  const failMatch =
    line.match(/\bfail(?:ed|ures?)?\s*[:=]\s*(\d+)\b/i) ||
    line.match(/(?<![:=])\b(\d+)\s+fail(?:ed|ing|ures?)?\b/i) ||
    line.match(/\bfail(?:ed|ures?)?\s+(\d+)\b/i);
  return {
    passed: passMatch ? Number(passMatch[1]) : null,
    failed: failMatch ? Number(failMatch[1]) : null,
  };
}

function listNodeTestFiles(rootDir) {
  const out = [];
  function walk(dir) {
    for (const ent of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(full);
      else if (ent.isFile() && ent.name.endsWith('.test.mjs')) {
        out.push(path.relative(rootDir, full).split(path.sep).join('/'));
      }
    }
  }
  walk(path.join(rootDir, 'tests'));
  return out.sort();
}

test('AC1: scripts/ci.sh exists', () => {
  assert.ok(existsSync(CI_SCRIPT), 'scripts/ci.sh must exist');
});

test('AC1 & AC2: bash scripts/ci.sh runs top-level Node tests, subfolder Node tests, and Python tests in scripts/, exiting 0 when all pass', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/top.test.mjs': nodeTestRecording('tests/top.test.mjs'),
      'tests/sub/nested.test.mjs': nodeTestRecording('tests/sub/nested.test.mjs'),
      'tests/sub/deep/deeper.test.mjs': nodeTestRecording('tests/sub/deep/deeper.test.mjs'),
    },
    pyTests: {
      'scripts/test_sample.py': pyTestRecording('scripts/test_sample.py'),
    },
  });
  const logFile = path.join(dir, 'executed.log');
  try {
    const res = await runCi(dir, {
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: process.env.HOME || os.homedir(),
        TMPDIR: process.env.TMPDIR || os.tmpdir(),
        CI_TEST_LOG: logFile,
      },
    });
    assert.equal(res.code, 0, `expected exit 0, got ${res.code}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.ok(existsSync(logFile), 'expected tests to execute and write marker log');
    const ran = new Set(readFileSync(logFile, 'utf8').trim().split('\n').filter(Boolean));
    assert.ok(ran.has('tests/top.test.mjs'), 'top-level Node test must run');
    assert.ok(ran.has('tests/sub/nested.test.mjs'), 'subfolder Node test must run');
    assert.ok(ran.has('tests/sub/deep/deeper.test.mjs'), 'deeply nested subfolder Node test must run');
    assert.ok(ran.has('scripts/test_sample.py'), 'Python test in scripts/ must run');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC2: exits non-zero when a top-level Node test fails', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/fail.test.mjs': nodeTestRecording('tests/fail.test.mjs', { shouldPass: false }),
      'tests/sub/ok.test.mjs': nodeTestRecording('tests/sub/ok.test.mjs', { shouldPass: true }),
    },
    pyTests: {
      'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py', { shouldPass: true }),
    },
  });
  try {
    const res = await runCi(dir);
    assert.notEqual(res.code, 0, `expected non-zero exit on top-level Node failure\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC2: exits non-zero when a subfolder Node test fails', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs', { shouldPass: true }),
      'tests/sub/fail.test.mjs': nodeTestRecording('tests/sub/fail.test.mjs', { shouldPass: false }),
    },
    pyTests: {
      'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py', { shouldPass: true }),
    },
  });
  try {
    const res = await runCi(dir);
    assert.notEqual(res.code, 0, `expected non-zero exit on subfolder Node failure\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC2: exits non-zero when a Python test in scripts/ fails', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs', { shouldPass: true }),
      'tests/sub/ok.test.mjs': nodeTestRecording('tests/sub/ok.test.mjs', { shouldPass: true }),
    },
    pyTests: {
      'scripts/test_fail.py': pyTestRecording('scripts/test_fail.py', { shouldPass: false }),
    },
  });
  try {
    const res = await runCi(dir);
    assert.notEqual(res.code, 0, `expected non-zero exit on Python test failure\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC2: exits non-zero when required tool node is missing from PATH', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs'),
    },
    pyTests: {
      'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py'),
    },
  });
  const binDir = makeFilteredBinDir(/^node$/i);
  try {
    const res = await runCi(dir, {
      env: {
        PATH: binDir,
        HOME: process.env.HOME || os.homedir(),
        TMPDIR: process.env.TMPDIR || os.tmpdir(),
      },
    });
    assert.equal(res.code, 1, `expected exit 1 when node is missing\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stdout, /^Missing tool: node \(/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('AC2: exits non-zero when required Python tooling (python3/pytest) is missing from PATH', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs'),
    },
    pyTests: {
      'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py'),
    },
  });
  const binDir = makeFilteredBinDir(/^(python|pytest)/i);
  try {
    const res = await runCi(dir, {
      env: {
        PATH: binDir,
        HOME: process.env.HOME || os.homedir(),
        TMPDIR: process.env.TMPDIR || os.tmpdir(),
      },
    });
    assert.equal(res.code, 1, `expected exit 1 when python3/pytest is missing\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stdout, /^Missing tool: python3 \(/m);
    assert.match(res.stdout, /^Missing tool: pytest \(/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('AC2: exits 1 and names jsonschema when the Python module is not importable', async () => {
  const dir = makeSandbox({
    nodeTests: { 'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs') },
    pyTests: { 'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py') },
  });
  // A python3 that cannot import jsonschema, whatever this machine has installed.
  const realPython = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
  const binDir = mkdtempSync(path.join(os.tmpdir(), 'mh037-bin-'));
  writeFileSync(
    path.join(binDir, 'python3'),
    `#!/bin/sh\ncase "$*" in\n  *jsonschema*) exit 1 ;;\nesac\nexec "${realPython}" "$@"\n`,
    { mode: 0o755 },
  );
  try {
    const res = await runCi(dir, {
      env: {
        PATH: `${binDir}${path.delimiter}${process.env.PATH || '/usr/bin:/bin'}`,
        HOME: process.env.HOME || os.homedir(),
        TMPDIR: process.env.TMPDIR || os.tmpdir(),
      },
    });
    assert.equal(res.code, 1, `expected exit 1\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stdout, /^Missing tool: jsonschema \(/m);
    assert.doesNotMatch(res.stdout, /^Missing tool: pytest /m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('AC2: exits 1 and names wrangler when it is missing', async () => {
  // No linked node_modules: ci.sh would find a locally installed wrangler there.
  const dir = makeSandbox({
    linkDeps: false,
    nodeTests: { 'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs') },
    pyTests: { 'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py') },
    extraFiles: { 'workers/articles/node_modules/markdown-it/package.json': '{}\n' },
  });
  const binDir = makeFilteredBinDir(/^wrangler/i);
  try {
    const res = await runCi(dir, {
      env: {
        PATH: binDir,
        HOME: process.env.HOME || os.homedir(),
        TMPDIR: process.env.TMPDIR || os.tmpdir(),
      },
    });
    assert.equal(res.code, 1, `expected exit 1\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stdout, /^Missing tool: wrangler \(/m);
    assert.doesNotMatch(res.stdout, /^Missing tool: markdown-it /m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('AC2: exits 1 and names markdown-it when workers/articles/node_modules is absent', async () => {
  const dir = makeSandbox({
    linkDeps: false,
    nodeTests: { 'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs') },
    pyTests: { 'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py') },
  });
  try {
    const res = await runCi(dir);
    assert.equal(res.code, 1, `expected exit 1\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    assert.match(res.stdout, /^Missing tool: markdown-it \(/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC2 & AC4: runs test files whose names contain glob characters', async () => {
  const names = ['tests/[id].test.mjs', 'tests/{a,b}.test.mjs', 'tests/{x}/q?*(1).test.mjs'];
  const dir = makeSandbox({
    nodeTests: {
      'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs'),
      ...Object.fromEntries(names.map((n) => [n, nodeTestRecording(n, { shouldPass: n !== 'tests/[id].test.mjs' })])),
    },
    pyTests: { 'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py') },
  });
  const logFile = path.join(dir, 'executed.log');
  try {
    const res = await runCi(dir, {
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: process.env.HOME || os.homedir(),
        TMPDIR: process.env.TMPDIR || os.tmpdir(),
        CI_TEST_LOG: logFile,
      },
    });
    assert.equal(res.code, 1, `expected exit 1\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    const ran = new Set(readFileSync(logFile, 'utf8').trim().split('\n'));
    for (const name of names) assert.ok(ran.has(name), `${name} must run\nstdout:\n${res.stdout}`);
    assert.match(res.stdout, /^ci: node fail \(files=4 pass=3 fail=1 skipped=0\)$/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC3: prints one ci: result line per suite and one overall line with pass and fail counts on passing run', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/one.test.mjs': nodeTestRecording('tests/one.test.mjs'),
      'tests/sub/two.test.mjs': nodeTestRecording('tests/sub/two.test.mjs'),
    },
    pyTests: {
      'scripts/test_one.py': pyTestRecording('scripts/test_one.py'),
    },
  });
  try {
    const res = await runCi(dir);
    assert.equal(res.code, 0, `expected exit 0\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);
    const ciLines = getCiLines(res.stdout);
    assert.ok(ciLines.length >= 3, `expected at least 3 ci: lines (node, python, overall), got ${ciLines.length}:\n${res.stdout}`);

    const nodeLines = ciLines.filter((l) => /\bnode\b/i.test(l));
    const pyLines = ciLines.filter((l) => /\b(python|pytest)\b/i.test(l));
    const overallLines = ciLines.filter((l) => !/\bnode\b/i.test(l) && !/\b(python|pytest)\b/i.test(l));

    assert.equal(nodeLines.length, 1, `expected exactly 1 node ci: line, got:\n${ciLines.join('\n')}`);
    assert.equal(pyLines.length, 1, `expected exactly 1 python ci: line, got:\n${ciLines.join('\n')}`);
    assert.equal(overallLines.length, 1, `expected exactly 1 overall ci: line, got:\n${ciLines.join('\n')}`);

    for (const line of ciLines) {
      const counts = parseCiCounts(line);
      assert.notEqual(counts.passed, null, `missing pass count in ci: line: ${line}`);
      assert.notEqual(counts.failed, null, `missing fail count in ci: line: ${line}`);
      assert.ok(counts.passed > 0, `expected positive pass count in ci: line: ${line}`);
      assert.equal(counts.failed, 0, `expected 0 fail count in passing ci: line: ${line}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC3: prints ci: suite and overall lines with non-zero fail count when Node suite fails', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs', { shouldPass: true }),
      'tests/sub/fail.test.mjs': nodeTestRecording('tests/sub/fail.test.mjs', { shouldPass: false }),
    },
    pyTests: {
      'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py', { shouldPass: true }),
    },
  });
  try {
    const res = await runCi(dir);
    assert.notEqual(res.code, 0);
    const ciLines = getCiLines(res.stdout);
    const nodeLine = ciLines.find((l) => /\bnode\b/i.test(l));
    const pyLine = ciLines.find((l) => /\b(python|pytest)\b/i.test(l));
    const overallLine = ciLines.find((l) => !/\bnode\b/i.test(l) && !/\b(python|pytest)\b/i.test(l));

    assert.ok(nodeLine, `expected node ci: line on failure:\n${res.stdout}`);
    assert.ok(pyLine, `expected python ci: line even when node fails:\n${res.stdout}`);
    assert.ok(overallLine, `expected overall ci: line on failure:\n${res.stdout}`);

    const nodeCounts = parseCiCounts(nodeLine);
    const pyCounts = parseCiCounts(pyLine);
    const overallCounts = parseCiCounts(overallLine);

    assert.ok(nodeCounts.failed !== null && nodeCounts.failed >= 1, `expected node fail count >= 1: ${nodeLine}`);
    assert.equal(pyCounts.failed, 0, `expected python fail count 0: ${pyLine}`);
    assert.ok(overallCounts.failed !== null && overallCounts.failed >= 1, `expected overall fail count >= 1: ${overallLine}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC3: prints ci: suite and overall lines with non-zero fail count when Python suite fails', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/ok.test.mjs': nodeTestRecording('tests/ok.test.mjs', { shouldPass: true }),
    },
    pyTests: {
      'scripts/test_fail.py': pyTestRecording('scripts/test_fail.py', { shouldPass: false }),
    },
  });
  try {
    const res = await runCi(dir);
    assert.notEqual(res.code, 0);
    const ciLines = getCiLines(res.stdout);
    const nodeLine = ciLines.find((l) => /\bnode\b/i.test(l));
    const pyLine = ciLines.find((l) => /\b(python|pytest)\b/i.test(l));
    const overallLine = ciLines.find((l) => !/\bnode\b/i.test(l) && !/\b(python|pytest)\b/i.test(l));

    assert.ok(nodeLine, `expected node ci: line on python failure:\n${res.stdout}`);
    assert.ok(pyLine, `expected python ci: line on python failure:\n${res.stdout}`);
    assert.ok(overallLine, `expected overall ci: line on python failure:\n${res.stdout}`);

    const nodeCounts = parseCiCounts(nodeLine);
    const pyCounts = parseCiCounts(pyLine);
    const overallCounts = parseCiCounts(overallLine);

    assert.equal(nodeCounts.failed, 0, `expected node fail count 0: ${nodeLine}`);
    assert.ok(pyCounts.failed !== null && pyCounts.failed >= 1, `expected python fail count >= 1: ${pyLine}`);
    assert.ok(overallCounts.failed !== null && overallCounts.failed >= 1, `expected overall fail count >= 1: ${overallLine}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC4: number of Node test files run equals the number of *.test.mjs files under tests/', async () => {
  const dir = makeSandbox({
    nodeTests: {
      'tests/alpha.test.mjs': nodeTestRecording('tests/alpha.test.mjs'),
      'tests/beta.test.mjs': nodeTestRecording('tests/beta.test.mjs'),
      'tests/nested/gamma.test.mjs': nodeTestRecording('tests/nested/gamma.test.mjs'),
      'tests/nested/deeper/delta.test.mjs': nodeTestRecording('tests/nested/deeper/delta.test.mjs'),
    },
    extraFiles: {
      'tests/helper.mjs': `import { appendFileSync } from 'node:fs';
if (process.env.CI_TEST_LOG) appendFileSync(process.env.CI_TEST_LOG, 'tests/helper.mjs\\n');
export const x = 1;
`,
      'tests/nested/util.js': `export const y = 2;\n`,
    },
    pyTests: {
      'scripts/test_ok.py': pyTestRecording('scripts/test_ok.py'),
    },
  });
  const logFile = path.join(dir, 'executed.log');
  try {
    const expectedFiles = listNodeTestFiles(dir);
    assert.equal(expectedFiles.length, 4);

    const res = await runCi(dir, {
      env: {
        PATH: process.env.PATH || '/usr/bin:/bin',
        HOME: process.env.HOME || os.homedir(),
        TMPDIR: process.env.TMPDIR || os.tmpdir(),
        CI_TEST_LOG: logFile,
      },
    });
    assert.equal(res.code, 0, `expected exit 0\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

    const ranFiles = readFileSync(logFile, 'utf8')
      .trim()
      .split('\n')
      .filter((line) => line.startsWith('tests/'))
      .sort();

    assert.equal(ranFiles.length, expectedFiles.length, `expected ${expectedFiles.length} Node test files to run, got ${ranFiles.length}: ${ranFiles.join(', ')}`);
    assert.deepEqual(ranFiles, expectedFiles);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('AC5: README or CLAUDE.md and AGENTS.md name bash scripts/ci.sh and ask for its ci: lines in every pull request', () => {
  const readmePath = path.join(ROOT, 'README.md');
  const claudePath = path.join(ROOT, 'CLAUDE.md');
  const agentsPath = path.join(ROOT, 'AGENTS.md');

  function docSatisfies(filePath) {
    if (!existsSync(filePath)) return false;
    const text = readFileSync(filePath, 'utf8');
    const namesCommand = /bash\s+scripts\/ci\.sh/.test(text);
    const asksForCiLinesInPr = text
      .split(/\n\s*\n/)
      .some((para) => /ci:/.test(para) && /(pull request|\bPR\b)/i.test(para));
    return namesCommand && asksForCiLinesInPr;
  }

  assert.ok(
    docSatisfies(readmePath) || docSatisfies(claudePath),
    'README.md or CLAUDE.md must name `bash scripts/ci.sh` and ask for its `ci:` lines in every pull request',
  );
  assert.ok(
    docSatisfies(agentsPath),
    'AGENTS.md must name `bash scripts/ci.sh` and ask for its `ci:` lines in every pull request',
  );
});

test('AC6: no .github/workflows directory exists', () => {
  assert.equal(
    existsSync(path.join(ROOT, '.github', 'workflows')),
    false,
    '.github/workflows directory must not exist',
  );
});
