// Independent black-box validation tests for S-1 (MH-037):
// One local command (`bash scripts/ci.sh`) runs every check, with no GitHub Actions.
// Derived strictly from the acceptance criteria and public documentation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CI_SCRIPT = join(ROOT, 'scripts', 'ci.sh');
const WORKER_NODE_MODULES = join(ROOT, 'workers', 'articles', 'node_modules');

function resolveOnPath(cmd) {
  const r = spawnSync('/usr/bin/which', [cmd], { encoding: 'utf8' });
  assert.equal(r.status, 0, `expected ${cmd} to be available on PATH`);
  return r.stdout.trim();
}

const TOOL_PATHS = {
  node: resolveOnPath('node'),
  python3: resolveOnPath('python3'),
  wrangler: resolveOnPath('wrangler'),
};

function makeFixtureRepo(t, { withWorkerDeps = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'mh037-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  mkdirSync(join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'tests'), { recursive: true });
  copyFileSync(CI_SCRIPT, join(dir, 'scripts', 'ci.sh'));

  if (withWorkerDeps) {
    mkdirSync(join(dir, 'workers', 'articles'), { recursive: true });
    symlinkSync(WORKER_NODE_MODULES, join(dir, 'workers', 'articles', 'node_modules'));
  } else {
    mkdirSync(join(dir, 'workers', 'articles'), { recursive: true });
  }

  return dir;
}

function writeFixtureFile(root, relPath, content) {
  const full = join(root, relPath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content, 'utf8');
  return full;
}

function runCi(cwd, envOverrides = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('NODE_TEST_')) delete env[key];
  }
  Object.assign(env, envOverrides);
  return spawnSync('/bin/bash', ['scripts/ci.sh'], {
    cwd,
    env,
    encoding: 'utf8',
    timeout: 60_000,
  });
}

function makeRestrictedBinDir(t, omitTools = []) {
  const omit = new Set(omitTools);
  const binDir = mkdtempSync(join(tmpdir(), 'mh037-bin-'));
  t.after(() => rmSync(binDir, { recursive: true, force: true }));

  for (const sysDir of ['/bin', '/usr/bin']) {
    if (!existsSync(sysDir)) continue;
    for (const entry of readdirSync(sysDir)) {
      if (omit.has(entry)) continue;
      const dest = join(binDir, entry);
      if (existsSync(dest)) continue;
      try {
        symlinkSync(join(sysDir, entry), dest);
      } catch {
        // Ignore entries that cannot be linked.
      }
    }
  }

  for (const [name, fullPath] of Object.entries(TOOL_PATHS)) {
    if (omit.has(name)) continue;
    const dest = join(binDir, name);
    try {
      rmSync(dest, { force: true });
    } catch {
      // Ignore if absent.
    }
    symlinkSync(fullPath, dest);
  }

  return binDir;
}

function makePythonBlockerDir(t, blockedModules) {
  const dir = mkdtempSync(join(tmpdir(), 'mh037-pyblock-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const listLiteral = JSON.stringify(blockedModules);
  writeFileSync(
    join(dir, 'sitecustomize.py'),
    [
      'import sys',
      `BLOCKED = set(${listLiteral})`,
      'class _Blocker:',
      '    def find_spec(self, fullname, path, target=None):',
      '        root = fullname.split(".")[0]',
      '        if root in BLOCKED:',
      '            raise ModuleNotFoundError(f"No module named {root!r}")',
      '        return None',
      'sys.meta_path.insert(0, _Blocker())',
      '',
    ].join('\n'),
    'utf8',
  );
  return dir;
}

function extractCiLines(output) {
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^ci:/i.test(line));
}

function parseCounts(line) {
  const passMatch =
    line.match(/\bpass(?:ed)?\s*[:=]\s*(\d+)/i) ||
    line.match(/(?<![=:])\b(\d+)\s+pass(?:ed)?\b/i);
  const failMatch =
    line.match(/\bfail(?:ed)?\s*[:=]\s*(\d+)/i) ||
    line.match(/(?<![=:])\b(\d+)\s+fail(?:ed)?\b/i);
  return {
    pass: passMatch ? Number(passMatch[1]) : null,
    fail: failMatch ? Number(failMatch[1]) : null,
  };
}

function findTestMjsFiles(dir, base = dir) {
  const found = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...findTestMjsFiles(full, base));
    } else if (entry.isFile() && entry.name.endsWith('.test.mjs')) {
      found.push(relative(base, full));
    }
  }
  return found.sort();
}

// --- AC 1: bash scripts/ci.sh runs Node tests (including subfolders) and Python tests in scripts/ ---

test('S-1 AC1: scripts/ci.sh exists and runs Node tests (root + subfolders) and Python tests in scripts/', (t) => {
  assert.equal(existsSync(CI_SCRIPT), true, 'scripts/ci.sh must exist');

  const dir = makeFixtureRepo(t);
  const logFile = join(dir, 'executed.log');

  writeFixtureFile(
    dir,
    'tests/root.test.mjs',
    `import test from 'node:test';
import { appendFileSync } from 'node:fs';
test('root node test', () => { appendFileSync(${JSON.stringify(logFile)}, 'tests/root.test.mjs\\n'); });
`,
  );
  writeFixtureFile(
    dir,
    'tests/sub/nested.test.mjs',
    `import test from 'node:test';
import { appendFileSync } from 'node:fs';
test('nested node test', () => { appendFileSync(${JSON.stringify(logFile)}, 'tests/sub/nested.test.mjs\\n'); });
`,
  );
  writeFixtureFile(
    dir,
    'tests/sub/deep/leaf.test.mjs',
    `import test from 'node:test';
import { appendFileSync } from 'node:fs';
test('deep node test', () => { appendFileSync(${JSON.stringify(logFile)}, 'tests/sub/deep/leaf.test.mjs\\n'); });
`,
  );
  writeFixtureFile(
    dir,
    'tests/helper.mjs',
    `import { appendFileSync } from 'node:fs';
appendFileSync(${JSON.stringify(logFile)}, 'tests/helper.mjs\\n');
`,
  );
  writeFixtureFile(
    dir,
    'scripts/test_alpha.py',
    `def test_alpha():
    with open(${JSON.stringify(logFile)}, "a") as f:
        f.write("scripts/test_alpha.py\\n")
    assert 1 + 1 == 2
`,
  );
  writeFixtureFile(
    dir,
    'scripts/test_beta.py',
    `def test_beta():
    with open(${JSON.stringify(logFile)}, "a") as f:
        f.write("scripts/test_beta.py\\n")
    assert True
`,
  );

  const res = runCi(dir);
  assert.equal(res.status, 0, `expected exit 0, got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

  const executed = readFileSync(logFile, 'utf8').trim().split('\n').sort();
  assert.deepEqual(executed, [
    'scripts/test_alpha.py',
    'scripts/test_beta.py',
    'tests/root.test.mjs',
    'tests/sub/deep/leaf.test.mjs',
    'tests/sub/nested.test.mjs',
  ]);
});

// --- AC 2: exits 0 only if every suite passes; non-zero if any suite fails or a required tool is missing ---

test('S-1 AC2: exits non-zero when a root Node test fails', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(
    dir,
    'tests/fail.test.mjs',
    `import test from 'node:test';
import assert from 'node:assert/strict';
test('failing root node test', () => { assert.equal(1, 2); });
`,
  );
  writeFixtureFile(dir, 'scripts/test_ok.py', 'def test_ok():\n    assert True\n');

  const res = runCi(dir);
  assert.notEqual(res.status, 0, 'must exit non-zero when a root Node test fails');
  const nodeLine = extractCiLines(res.stdout).find((l) => /\bnode\b/i.test(l));
  assert.ok(nodeLine, `expected node ci: line in:\n${res.stdout}`);
  assert.equal(parseCounts(nodeLine).fail, 1, `expected node fail=1 in: ${nodeLine}`);
});

test('S-1 AC2: exits non-zero when a subfolder Node test fails', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(dir, 'tests/ok.test.mjs', `import test from 'node:test';\ntest('ok', () => {});\n`);
  writeFixtureFile(
    dir,
    'tests/nested/fail.test.mjs',
    `import test from 'node:test';
import assert from 'node:assert/strict';
test('failing nested node test', () => { assert.fail('boom'); });
`,
  );
  writeFixtureFile(dir, 'scripts/test_ok.py', 'def test_ok():\n    assert True\n');

  const res = runCi(dir);
  assert.notEqual(res.status, 0, 'must exit non-zero when a subfolder Node test fails');
  const nodeLine = extractCiLines(res.stdout).find((l) => /\bnode\b/i.test(l));
  assert.ok(nodeLine, `expected node ci: line in:\n${res.stdout}`);
  assert.deepEqual(parseCounts(nodeLine), { pass: 1, fail: 1 }, `node line: ${nodeLine}`);
});

test('S-1 AC2: exits non-zero when a Python test in scripts/ fails', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(dir, 'tests/ok.test.mjs', `import test from 'node:test';\ntest('ok', () => {});\n`);
  writeFixtureFile(dir, 'scripts/test_fail.py', 'def test_fail():\n    assert False\n');

  const res = runCi(dir);
  assert.notEqual(res.status, 0, 'must exit non-zero when a Python test fails');
  const ciLines = extractCiLines(res.stdout);
  const nodeLine = ciLines.find((l) => /\bnode\b/i.test(l));
  const pyLine = ciLines.find((l) => /\b(python|pytest)\b/i.test(l));
  assert.ok(nodeLine && pyLine, `expected node and python ci: lines in:\n${res.stdout}`);
  assert.deepEqual(parseCounts(nodeLine), { pass: 1, fail: 0 }, `node line: ${nodeLine}`);
  assert.deepEqual(parseCounts(pyLine), { pass: 0, fail: 1 }, `python line: ${pyLine}`);
});

test('S-1 AC2: exits non-zero when both Node and Python suites fail', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(
    dir,
    'tests/fail.test.mjs',
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fail', () => assert.fail('x'));\n`,
  );
  writeFixtureFile(dir, 'scripts/test_fail.py', 'def test_fail():\n    assert 0 == 1\n');

  const res = runCi(dir);
  assert.notEqual(res.status, 0, 'must exit non-zero when both suites fail');
});

test('S-1 AC2: control — restricted PATH with all required tools present exits 0', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(dir, 'tests/ok.test.mjs', `import test from 'node:test';\ntest('ok', () => {});\n`);
  writeFixtureFile(dir, 'scripts/test_ok.py', 'def test_ok():\n    assert True\n');

  const binDir = makeRestrictedBinDir(t, []);
  const res = runCi(dir, { PATH: binDir });
  assert.equal(
    res.status,
    0,
    `control with all required tools in restricted PATH must exit 0\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
  );
});

for (const missingTool of ['node', 'python3', 'wrangler']) {
  test(`S-1 AC2: exits non-zero when required tool '${missingTool}' is missing from PATH`, (t) => {
    const dir = makeFixtureRepo(t);
    writeFixtureFile(dir, 'tests/ok.test.mjs', `import test from 'node:test';\ntest('ok', () => {});\n`);
    writeFixtureFile(dir, 'scripts/test_ok.py', 'def test_ok():\n    assert True\n');

    const binDir = makeRestrictedBinDir(t, [missingTool]);
    const res = runCi(dir, { PATH: binDir });
    assert.notEqual(
      res.status,
      0,
      `expected non-zero exit when '${missingTool}' is missing\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    );
  });
}

for (const blockedModule of ['pytest', 'jsonschema']) {
  test(`S-1 AC2: exits non-zero when required Python dependency '${blockedModule}' is missing`, (t) => {
    const dir = makeFixtureRepo(t);
    writeFixtureFile(dir, 'tests/ok.test.mjs', `import test from 'node:test';\ntest('ok', () => {});\n`);
    writeFixtureFile(
      dir,
      'scripts/test_ok.py',
      `import pytest
def test_ok():
    pytest.importorskip("jsonschema")
    assert True
`,
    );

    const blockerDir = makePythonBlockerDir(t, [blockedModule]);
    const pythonPath = process.env.PYTHONPATH
      ? `${blockerDir}:${process.env.PYTHONPATH}`
      : blockerDir;
    const res = runCi(dir, { PYTHONPATH: pythonPath });
    assert.notEqual(
      res.status,
      0,
      `expected non-zero exit when Python module '${blockedModule}' is missing\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
    );
  });
}

test('S-1 AC2: exits non-zero when a Node test file throws at top-level load time', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(dir, 'tests/crash.test.mjs', 'throw new Error("top-level load crash");\n');
  writeFixtureFile(dir, 'scripts/test_ok.py', 'def test_ok():\n    assert True\n');

  const res = runCi(dir);
  assert.notEqual(res.status, 0, 'must exit non-zero on top-level Node test crash');
});

test('S-1 AC2: exits non-zero when a Python test file fails pytest collection', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(dir, 'tests/ok.test.mjs', `import test from 'node:test';\ntest('ok', () => {});\n`);
  writeFixtureFile(dir, 'scripts/test_broken.py', 'import definitely_nonexistent_module_xyz\n');

  const res = runCi(dir);
  assert.notEqual(res.status, 0, 'must exit non-zero on pytest collection error');
});

test('S-1 AC2: exits non-zero when workers/articles dependencies are not installed', (t) => {
  const dir = makeFixtureRepo(t, { withWorkerDeps: false });
  writeFixtureFile(dir, 'tests/ok.test.mjs', `import test from 'node:test';\ntest('ok', () => {});\n`);
  writeFixtureFile(dir, 'scripts/test_ok.py', 'def test_ok():\n    assert True\n');

  const res = runCi(dir);
  assert.notEqual(
    res.status,
    0,
    `expected non-zero exit when workers/articles/node_modules is missing\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
  );
});

// --- AC 3: prints one `ci:` result line per suite and one overall line, with pass and fail counts ---

test('S-1 AC3: prints one ci: line per suite and one overall ci: line with pass and fail counts when all pass', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(dir, 'tests/one.test.mjs', `import test from 'node:test';\ntest('one', () => {});\n`);
  writeFixtureFile(dir, 'tests/sub/two.test.mjs', `import test from 'node:test';\ntest('two', () => {});\n`);
  writeFixtureFile(dir, 'tests/sub/three.test.mjs', `import test from 'node:test';\ntest('three', () => {});\n`);
  writeFixtureFile(
    dir,
    'scripts/test_py.py',
    'def test_a():\n    assert True\n\ndef test_b():\n    assert True\n',
  );

  const res = runCi(dir);
  assert.equal(res.status, 0, `expected exit 0\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`);

  const ciLines = extractCiLines(res.stdout);
  assert.equal(
    ciLines.length,
    3,
    `expected 3 ci: lines (node, python, overall), got ${ciLines.length}:\n${ciLines.join('\n')}`,
  );

  const nodeLine = ciLines.find((l) => /\bnode\b/i.test(l));
  const pyLine = ciLines.find((l) => /\b(python|pytest)\b/i.test(l));
  const overallLine = ciLines.find((l) => l !== nodeLine && l !== pyLine);

  assert.ok(nodeLine, `missing Node suite ci: line in:\n${ciLines.join('\n')}`);
  assert.ok(pyLine, `missing Python suite ci: line in:\n${ciLines.join('\n')}`);
  assert.ok(overallLine, `missing overall ci: line in:\n${ciLines.join('\n')}`);

  const nodeCounts = parseCounts(nodeLine);
  const pyCounts = parseCounts(pyLine);
  const overallCounts = parseCounts(overallLine);

  assert.deepEqual(nodeCounts, { pass: 3, fail: 0 }, `node line: ${nodeLine}`);
  assert.deepEqual(pyCounts, { pass: 2, fail: 0 }, `python line: ${pyLine}`);
  assert.equal(overallCounts.fail, 0, `overall line should report 0 failed: ${overallLine}`);
  assert.ok(
    overallCounts.pass === 5 || overallCounts.pass === 2,
    `overall line should report total passed count (5 tests or 2 suites): ${overallLine}`,
  );
});

test('S-1 AC3: prints ci: lines for both suites and overall with accurate fail counts when suites fail', (t) => {
  const dir = makeFixtureRepo(t);
  writeFixtureFile(dir, 'tests/pass1.test.mjs', `import test from 'node:test';\ntest('p1', () => {});\n`);
  writeFixtureFile(dir, 'tests/sub/pass2.test.mjs', `import test from 'node:test';\ntest('p2', () => {});\n`);
  writeFixtureFile(
    dir,
    'tests/sub/fail1.test.mjs',
    `import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('f1', () => assert.fail('nope'));\n`,
  );
  writeFixtureFile(
    dir,
    'scripts/test_mixed.py',
    'def test_p1():\n    assert True\n\ndef test_f1():\n    assert False\n',
  );

  const res = runCi(dir);
  assert.notEqual(res.status, 0, 'expected non-zero exit when suites fail');

  const ciLines = extractCiLines(res.stdout);
  assert.equal(
    ciLines.length,
    3,
    `expected 3 ci: lines even on failure, got ${ciLines.length}:\n${ciLines.join('\n')}`,
  );

  const nodeLine = ciLines.find((l) => /\bnode\b/i.test(l));
  const pyLine = ciLines.find((l) => /\b(python|pytest)\b/i.test(l));
  const overallLine = ciLines.find((l) => l !== nodeLine && l !== pyLine);

  assert.ok(nodeLine, `missing Node ci: line:\n${ciLines.join('\n')}`);
  assert.ok(pyLine, `missing Python ci: line:\n${ciLines.join('\n')}`);
  assert.ok(overallLine, `missing overall ci: line:\n${ciLines.join('\n')}`);

  assert.deepEqual(parseCounts(nodeLine), { pass: 2, fail: 1 }, `node line: ${nodeLine}`);
  assert.deepEqual(parseCounts(pyLine), { pass: 1, fail: 1 }, `python line: ${pyLine}`);

  const overallCounts = parseCounts(overallLine);
  assert.equal(overallCounts.fail, 2, `overall line should report 2 failed: ${overallLine}`);
  assert.ok(
    overallCounts.pass === 3 || overallCounts.pass === 0,
    `overall line should report passed count (3 tests or 0 suites): ${overallLine}`,
  );
});

// --- AC 4: number of Node test files run equals number of *.test.mjs files under tests/ ---

test('S-1 AC4: number of Node test files run equals exact count of *.test.mjs files under tests/', (t) => {
  const dir = makeFixtureRepo(t);
  const runLog = join(dir, 'node-files-run.log');

  const testFiles = [
    'tests/first.test.mjs',
    'tests/second.test.mjs',
    'tests/sub-a/third.test.mjs',
    'tests/sub-a/deep/fourth.test.mjs',
    'tests/sub-b/fifth.test.mjs',
    'tests/sub-b/with space.test.mjs',
  ];
  for (const rel of testFiles) {
    writeFixtureFile(
      dir,
      rel,
      `import test from 'node:test';
import { appendFileSync } from 'node:fs';
test(${JSON.stringify(rel)}, () => {
  appendFileSync(${JSON.stringify(runLog)}, ${JSON.stringify(rel + '\n')});
});
`,
    );
  }
  // Non-*.test.mjs decoy files must not be executed as test files.
  writeFixtureFile(dir, 'tests/helper.mjs', 'export const x = 1;\n');
  writeFixtureFile(dir, 'tests/sub-a/not-a-test.js', 'throw new Error("should not run");\n');
  writeFixtureFile(dir, 'tests/sub-b/also.test.js', 'throw new Error("should not run");\n');
  writeFixtureFile(dir, 'scripts/test_ok.py', 'def test_ok():\n    assert True\n');

  const expected1 = findTestMjsFiles(join(dir, 'tests'), dir);
  assert.equal(expected1.length, 6);

  const res1 = runCi(dir);
  assert.equal(res1.status, 0, `expected exit 0\nstdout:\n${res1.stdout}\nstderr:\n${res1.stderr}`);

  const ran1 = readFileSync(runLog, 'utf8').trim().split('\n');
  assert.equal(ran1.length, expected1.length, 'count of Node test files run must equal count of *.test.mjs files');
  assert.deepEqual([...ran1].sort(), expected1);

  // Add one more *.test.mjs in a new subfolder and verify the count increases to match.
  rmSync(runLog, { force: true });
  const extra = 'tests/sub-c/seventh.test.mjs';
  writeFixtureFile(
    dir,
    extra,
    `import test from 'node:test';
import { appendFileSync } from 'node:fs';
test(${JSON.stringify(extra)}, () => {
  appendFileSync(${JSON.stringify(runLog)}, ${JSON.stringify(extra + '\n')});
});
`,
  );

  const expected2 = findTestMjsFiles(join(dir, 'tests'), dir);
  assert.equal(expected2.length, 7);

  const res2 = runCi(dir);
  assert.equal(res2.status, 0, `expected exit 0 after adding 6th test\nstdout:\n${res2.stdout}\nstderr:\n${res2.stderr}`);

  const ran2 = readFileSync(runLog, 'utf8').trim().split('\n');
  assert.equal(ran2.length, expected2.length, 'count of Node test files run must track added *.test.mjs files');
  assert.deepEqual([...ran2].sort(), expected2);
});

// --- AC 5: README or CLAUDE.md and AGENTS.md name the command and ask for its ci: lines in every PR ---

function assertDocNamesCiCommandAndPrLines(docPath) {
  const text = readFileSync(docPath, 'utf8');
  assert.match(text, /bash\s+scripts\/ci\.sh/, `${docPath} must name 'bash scripts/ci.sh'`);
  assert.match(text, /`ci:`|\bci:\s*(?:result\s+)?lines/i, `${docPath} must mention ci: lines`);
  assert.match(
    text,
    /pull request[^\n]*ci:|ci:[^\n]*pull request/i,
    `${docPath} must ask for ci: lines in every pull request`,
  );
}

test('S-1 AC5: AGENTS.md and (README.md or CLAUDE.md) name the command and ask for its ci: lines in every PR', () => {
  const agentsPath = join(ROOT, 'AGENTS.md');
  assert.equal(existsSync(agentsPath), true, 'AGENTS.md must exist');
  assertDocNamesCiCommandAndPrLines(agentsPath);

  const readmePath = join(ROOT, 'README.md');
  const claudePath = join(ROOT, 'CLAUDE.md');
  const primaryDoc = existsSync(readmePath) ? readmePath : claudePath;
  assert.equal(existsSync(primaryDoc), true, 'README.md or CLAUDE.md must exist');
  assertDocNamesCiCommandAndPrLines(primaryDoc);
});

// --- AC 6: no .github/workflows directory exists ---

test('S-1 AC6: no .github/workflows directory exists and none is tracked in git', () => {
  assert.equal(
    existsSync(join(ROOT, '.github', 'workflows')),
    false,
    '.github/workflows directory must not exist',
  );

  const tracked = spawnSync('git', ['ls-files', '.github/workflows'], {
    cwd: ROOT,
    encoding: 'utf8',
  });
  assert.equal(tracked.status, 0);
  assert.equal(tracked.stdout.trim(), '', 'no files under .github/workflows should be tracked');
});
