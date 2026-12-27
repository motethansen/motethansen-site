// Independent acceptance tests for S-1 (MH-037): one local command runs every check, with no GitHub Actions.
// Written solely from the acceptance criteria and public interfaces (CLAUDE.md / AGENTS.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import {
  chmodSync,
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
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CI_SCRIPT = path.join(REPO_ROOT, 'scripts', 'ci.sh');

function cleanEnv(extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('NODE_TEST')) continue;
    if (v !== undefined) env[k] = v;
  }
  return { ...env, ...extra };
}

function runExec(cmd, args, opts = {}) {
  const env = opts.env ?? cleanEnv();
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 30000, maxBuffer: 4 * 1024 * 1024, ...opts, env }, (err, stdout, stderr) => {
      resolve({
        code: err ? (typeof err.code === 'number' ? err.code : 1) : 0,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? ''),
      });
    });
  });
}

function makeFixtureRepo({ nodeTests = {}, pythonTests = {}, extraFiles = {} }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'mh037-s1-'));
  mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  mkdirSync(path.join(dir, 'tests'), { recursive: true });

  copyFileSync(CI_SCRIPT, path.join(dir, 'scripts', 'ci.sh'));
  chmodSync(path.join(dir, 'scripts', 'ci.sh'), 0o755);

  const realNodeModules = path.join(REPO_ROOT, 'workers', 'articles', 'node_modules');
  if (existsSync(realNodeModules)) {
    mkdirSync(path.join(dir, 'workers', 'articles'), { recursive: true });
    symlinkSync(realNodeModules, path.join(dir, 'workers', 'articles', 'node_modules'));
  }

  for (const [rel, content] of Object.entries(nodeTests)) {
    const full = path.join(dir, 'tests', rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  for (const [rel, content] of Object.entries(pythonTests)) {
    const full = path.join(dir, 'scripts', rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  for (const [rel, content] of Object.entries(extraFiles)) {
    const full = path.join(dir, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content, 'utf8');
  }
  return dir;
}

function makeRestrictedPath({ exclude = [], blockPytest = false } = {}) {
  const binDir = mkdtempSync(path.join(tmpdir(), 'mh037-bin-'));
  const excluded = new Set(exclude);
  const seen = new Set();
  const pathDirs = (process.env.PATH || '/usr/bin:/bin').split(path.delimiter).filter(Boolean);

  if (blockPytest) {
    let realPython = null;
    for (const d of pathDirs) {
      const candidate = path.join(d, 'python3');
      if (existsSync(candidate)) {
        realPython = candidate;
        break;
      }
    }
    if (realPython) {
      const wrapper = path.join(binDir, 'python3');
      writeFileSync(
        wrapper,
        `#!/bin/sh\ncase " $* " in\n  *pytest*) echo "No module named pytest" >&2; exit 1 ;;\nesac\nexec "${realPython}" "$@"\n`,
        'utf8',
      );
      chmodSync(wrapper, 0o755);
      seen.add('python3');
    }
    excluded.add('pytest');
    excluded.add('pytest-3');
  }

  for (const d of pathDirs) {
    let entries;
    try {
      entries = readdirSync(d);
    } catch {
      continue;
    }
    for (const name of entries) {
      if (excluded.has(name) || seen.has(name)) continue;
      const src = path.join(d, name);
      try {
        const st = lstatSync(src);
        if (st.isDirectory()) continue;
        symlinkSync(src, path.join(binDir, name));
        seen.add(name);
      } catch {
        // Ignore unreadable or colliding entries
      }
    }
  }
  return binDir;
}

function extractCiLines(output) {
  return output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => /^ci:/i.test(l));
}

function parseCounts(line) {
  // Accept common formats like "pass=3 fail=0", "passed: 3, failed: 0", or "3 passed, 0 failed".
  const passMatch =
    line.match(/\bpass(?:ed)?\s*[:=]\s*(\d+)\b/i) ||
    line.match(/(?<![:=])\b(\d+)\s+pass(?:ed|ing)?\b/i);
  const failMatch =
    line.match(/\bfail(?:ed|ures?)?\s*[:=]\s*(\d+)\b/i) ||
    line.match(/(?<![:=])\b(\d+)\s+fail(?:ed|ing|ures?)?\b/i);
  return {
    passed: passMatch ? Number(passMatch[1]) : null,
    failed: failMatch ? Number(failMatch[1]) : null,
  };
}

function listTestMjs(rootDir) {
  const found = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.test.mjs')) found.push(path.relative(rootDir, full));
    }
  }
  walk(rootDir);
  return found.sort();
}

test('S1-AC1: scripts/ci.sh exists and runs top-level Node tests, subfolder Node tests, and Python tests in scripts/', async () => {
  assert.ok(existsSync(CI_SCRIPT), 'scripts/ci.sh must exist');

  const markerFile = path.join(tmpdir(), `mh037-ac1-${Date.now()}-${Math.random().toString(16).slice(2)}.log`);
  const repo = makeFixtureRepo({
    nodeTests: {
      'top.test.mjs': `
        import test from 'node:test';
        import { appendFileSync } from 'node:fs';
        test('top node test', () => { appendFileSync(process.env.CI_MARKER, 'node:top\\n'); });
      `,
      'sub/nested.test.mjs': `
        import test from 'node:test';
        import { appendFileSync } from 'node:fs';
        test('nested node test', () => { appendFileSync(process.env.CI_MARKER, 'node:sub\\n'); });
      `,
      'sub/deep/leaf.test.mjs': `
        import test from 'node:test';
        import { appendFileSync } from 'node:fs';
        test('deep node test', () => { appendFileSync(process.env.CI_MARKER, 'node:deep\\n'); });
      `,
    },
    pythonTests: {
      'test_sample.py': `
import os
def test_python_runs():
    with open(os.environ['CI_MARKER'], 'a', encoding='utf-8') as f:
        f.write('python:sample\\n')
`,
    },
  });

  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('bash', ['scripts/ci.sh'], {
      cwd: repo,
      env: cleanEnv({ CI_MARKER: markerFile }),
    });
    assert.equal(res.code, 0, `expected exit 0, got ${res.code}\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
    const ran = readFileSync(markerFile, 'utf8').trim().split('\n').sort();
    assert.deepEqual(ran, ['node:deep', 'node:sub', 'node:top', 'python:sample']);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(markerFile, { force: true });
  }
});

test('S1-AC2: exits non-zero when a top-level Node test fails', async () => {
  const repo = makeFixtureRepo({
    nodeTests: {
      'pass.test.mjs': `import test from 'node:test'; test('ok', () => {});`,
      'fail.test.mjs': `import test from 'node:test'; import assert from 'node:assert/strict'; test('boom', () => { assert.equal(1, 2); });`,
    },
    pythonTests: {
      'test_ok.py': `def test_ok():\n    assert True\n`,
    },
  });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('bash', ['scripts/ci.sh'], { cwd: repo });
    assert.notEqual(res.code, 0, `expected non-zero exit when top-level Node test fails\nSTDOUT:\n${res.stdout}`);
    const nodeLine = extractCiLines(res.stdout).find((l) => /\bnode\b/i.test(l));
    assert.ok(nodeLine && parseCounts(nodeLine).failed === 1, `expected node fail=1 in:\n${res.stdout}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('S1-AC2: exits non-zero when a subfolder Node test fails', async () => {
  const repo = makeFixtureRepo({
    nodeTests: {
      'pass.test.mjs': `import test from 'node:test'; test('ok', () => {});`,
      'sub/fail.test.mjs': `import test from 'node:test'; import assert from 'node:assert/strict'; test('sub boom', () => { assert.equal(1, 2); });`,
    },
    pythonTests: {
      'test_ok.py': `def test_ok():\n    assert True\n`,
    },
  });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('bash', ['scripts/ci.sh'], { cwd: repo });
    assert.notEqual(res.code, 0, `expected non-zero exit when subfolder Node test fails\nSTDOUT:\n${res.stdout}`);
    const nodeLine = extractCiLines(res.stdout).find((l) => /\bnode\b/i.test(l));
    assert.ok(nodeLine && parseCounts(nodeLine).failed === 1, `expected node fail=1 in:\n${res.stdout}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('S1-AC2: exits non-zero when a Python test fails', async () => {
  const repo = makeFixtureRepo({
    nodeTests: {
      'pass.test.mjs': `import test from 'node:test'; test('ok', () => {});`,
    },
    pythonTests: {
      'test_fail.py': `def test_fail():\n    assert 1 == 2\n`,
    },
  });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('bash', ['scripts/ci.sh'], { cwd: repo });
    assert.notEqual(res.code, 0, `expected non-zero exit when Python test fails\nSTDOUT:\n${res.stdout}`);
    const pyLine = extractCiLines(res.stdout).find((l) => /\b(python|pytest)\b/i.test(l));
    const nodeLine = extractCiLines(res.stdout).find((l) => /\bnode\b/i.test(l));
    assert.ok(nodeLine && parseCounts(nodeLine).passed === 1 && parseCounts(nodeLine).failed === 0, `expected node pass=1 fail=0 in:\n${res.stdout}`);
    assert.ok(pyLine && parseCounts(pyLine).failed === 1, `expected python fail=1 in:\n${res.stdout}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('S1-AC2: exits 0 when every suite passes and all required tools are present (control for restricted PATH)', async () => {
  const repo = makeFixtureRepo({
    nodeTests: { 'ok.test.mjs': `import test from 'node:test'; test('ok', () => {});` },
    pythonTests: { 'test_ok.py': `def test_ok():\n    assert True\n` },
  });
  const binDir = makeRestrictedPath({});
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('/bin/bash', ['scripts/ci.sh'], {
      cwd: repo,
      env: cleanEnv({ PATH: binDir }),
    });
    assert.equal(res.code, 0, `expected exit 0 with all tools present\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('S1-AC2: exits non-zero when a required tool (node) is missing', async () => {
  const repo = makeFixtureRepo({
    nodeTests: { 'ok.test.mjs': `import test from 'node:test'; test('ok', () => {});` },
    pythonTests: { 'test_ok.py': `def test_ok():\n    assert True\n` },
  });
  const binDir = makeRestrictedPath({ exclude: ['node'] });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('/bin/bash', ['scripts/ci.sh'], {
      cwd: repo,
      env: cleanEnv({ PATH: binDir }),
    });
    assert.notEqual(res.code, 0, `expected non-zero exit when node is missing\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('S1-AC2: exits non-zero when a required tool (python3) is missing', async () => {
  const repo = makeFixtureRepo({
    nodeTests: { 'ok.test.mjs': `import test from 'node:test'; test('ok', () => {});` },
    pythonTests: { 'test_ok.py': `def test_ok():\n    assert True\n` },
  });
  const binDir = makeRestrictedPath({ exclude: ['python3'] });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('/bin/bash', ['scripts/ci.sh'], {
      cwd: repo,
      env: cleanEnv({ PATH: binDir }),
    });
    assert.notEqual(res.code, 0, `expected non-zero exit when python3 is missing\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('S1-AC2: exits non-zero when a required tool (pytest) is missing', async () => {
  const repo = makeFixtureRepo({
    nodeTests: { 'ok.test.mjs': `import test from 'node:test'; test('ok', () => {});` },
    pythonTests: { 'test_ok.py': `def test_ok():\n    assert True\n` },
  });
  const binDir = makeRestrictedPath({ blockPytest: true });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('/bin/bash', ['scripts/ci.sh'], {
      cwd: repo,
      env: cleanEnv({ PATH: binDir }),
    });
    assert.notEqual(res.code, 0, `expected non-zero exit when pytest is missing\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('S1-AC2: exits non-zero when a required tool (wrangler) is missing', async () => {
  const repo = makeFixtureRepo({
    nodeTests: { 'ok.test.mjs': `import test from 'node:test'; test('ok', () => {});` },
    pythonTests: { 'test_ok.py': `def test_ok():\n    assert True\n` },
  });
  const binDir = makeRestrictedPath({ exclude: ['wrangler'] });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('/bin/bash', ['scripts/ci.sh'], {
      cwd: repo,
      env: cleanEnv({ PATH: binDir }),
    });
    assert.notEqual(res.code, 0, `expected non-zero exit when wrangler is missing\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(binDir, { recursive: true, force: true });
  }
});

test('S1-AC3: prints one ci: result line per suite and one overall line with pass and fail counts (passing run)', async () => {
  const repo = makeFixtureRepo({
    nodeTests: {
      'a.test.mjs': `import test from 'node:test'; test('a', () => {});`,
      'sub/b.test.mjs': `import test from 'node:test'; test('b', () => {});`,
    },
    pythonTests: {
      'test_p.py': `def test_one():\n    assert True\n\ndef test_two():\n    assert True\n`,
    },
  });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('bash', ['scripts/ci.sh'], { cwd: repo });
    assert.equal(res.code, 0, res.stdout + res.stderr);

    const ciLines = extractCiLines(res.stdout);
    assert.equal(ciLines.length, 3, `expected 3 ci: lines (node, python, overall), got:\n${ciLines.join('\n')}\nFULL STDOUT:\n${res.stdout}`);

    const nodeLine = ciLines.find((l) => /\bnode\b/i.test(l));
    const pyLine = ciLines.find((l) => /\b(python|pytest)\b/i.test(l));
    const overallLine = ciLines.find((l) => l !== nodeLine && l !== pyLine);
    assert.ok(nodeLine, `missing node ci: line in:\n${ciLines.join('\n')}`);
    assert.ok(pyLine, `missing python ci: line in:\n${ciLines.join('\n')}`);
    assert.ok(overallLine, `missing overall ci: line in:\n${ciLines.join('\n')}`);

    for (const [label, line] of [['node', nodeLine], ['python', pyLine], ['overall', overallLine]]) {
      const counts = parseCounts(line);
      assert.notEqual(counts.passed, null, `${label} ci: line missing pass count: ${line}`);
      assert.notEqual(counts.failed, null, `${label} ci: line missing fail count: ${line}`);
      assert.ok(counts.passed > 0, `${label} ci: line should report >0 passed: ${line}`);
      assert.equal(counts.failed, 0, `${label} ci: line should report 0 failed: ${line}`);
    }

    assert.equal(parseCounts(nodeLine).passed, 2, `node line expected 2 passed: ${nodeLine}`);
    assert.equal(parseCounts(pyLine).passed, 2, `python line expected 2 passed: ${pyLine}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('S1-AC3: prints one ci: result line per suite and one overall line with accurate fail counts on failure', async () => {
  const repo = makeFixtureRepo({
    nodeTests: {
      'ok.test.mjs': `import test from 'node:test'; test('ok', () => {});`,
      'sub/bad.test.mjs': `import test from 'node:test'; import assert from 'node:assert/strict'; test('bad', () => { assert.fail('boom'); });`,
    },
    pythonTests: {
      'test_ok.py': `def test_ok():\n    assert True\n`,
    },
  });
  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const res = await runExec('bash', ['scripts/ci.sh'], { cwd: repo });
    assert.notEqual(res.code, 0);

    const ciLines = extractCiLines(res.stdout);
    assert.equal(ciLines.length, 3, `expected 3 ci: lines even on failure, got:\n${ciLines.join('\n')}\nFULL STDOUT:\n${res.stdout}`);

    const nodeLine = ciLines.find((l) => /\bnode\b/i.test(l));
    const pyLine = ciLines.find((l) => /\b(python|pytest)\b/i.test(l));
    const overallLine = ciLines.find((l) => l !== nodeLine && l !== pyLine);
    assert.ok(nodeLine && pyLine && overallLine, `expected node, python, and overall ci: lines:\n${ciLines.join('\n')}`);

    const nc = parseCounts(nodeLine);
    const pc = parseCounts(pyLine);
    const oc = parseCounts(overallLine);
    assert.equal(nc.passed, 1, `node passed: ${nodeLine}`);
    assert.equal(nc.failed, 1, `node failed: ${nodeLine}`);
    assert.equal(pc.passed, 1, `python passed: ${pyLine}`);
    assert.equal(pc.failed, 0, `python failed: ${pyLine}`);
    assert.ok(oc.failed !== null && oc.failed >= 1, `overall should report >=1 failed: ${overallLine}`);
    assert.ok(oc.passed !== null && oc.passed >= 1, `overall should report >=1 passed: ${overallLine}`);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});

test('S1-AC4: runs every *.test.mjs file under tests/ (any depth) and skips non-*.test.mjs files', async () => {
  const markerFile = path.join(tmpdir(), `mh037-ac4-${Date.now()}-${Math.random().toString(16).slice(2)}.log`);
  const mkNodeTest = (id) => `
    import test from 'node:test';
    import { appendFileSync } from 'node:fs';
    test(${JSON.stringify(id)}, () => { appendFileSync(process.env.CI_MARKER, ${JSON.stringify(id + '\n')}); });
  `;

  const repo = makeFixtureRepo({
    nodeTests: {
      'root-a.test.mjs': mkNodeTest('root-a.test.mjs'),
      'dir1/b.test.mjs': mkNodeTest('dir1/b.test.mjs'),
      'dir2/c.test.mjs': mkNodeTest('dir2/c.test.mjs'),
      'dir1/deep/d.test.mjs': mkNodeTest('dir1/deep/d.test.mjs'),
      'helper.mjs': `throw new Error('helper.mjs must not be executed as a test');`,
      'dir1/not-a-test.js': `throw new Error('not-a-test.js must not be executed');`,
      'dir1/readme.txt': `just a fixture note`,
    },
    pythonTests: {
      'test_ok.py': `def test_ok():\n    assert True\n`,
    },
  });

  try {
    await runExec('git', ['init', '-q'], { cwd: repo });
    const expectedFiles = listTestMjs(path.join(repo, 'tests'));
    assert.equal(expectedFiles.length, 4);

    const res = await runExec('bash', ['scripts/ci.sh'], {
      cwd: repo,
      env: cleanEnv({ CI_MARKER: markerFile }),
    });
    assert.equal(res.code, 0, res.stdout + res.stderr);

    const executedFiles = readFileSync(markerFile, 'utf8').trim().split('\n').sort();
    assert.deepEqual(executedFiles, expectedFiles);
    assert.equal(executedFiles.length, expectedFiles.length);
  } finally {
    rmSync(repo, { recursive: true, force: true });
    rmSync(markerFile, { force: true });
  }
});

test('S1-AC5: README or CLAUDE.md and AGENTS.md name bash scripts/ci.sh and require its ci: lines in every PR', () => {
  const readmePath = path.join(REPO_ROOT, 'README.md');
  const claudePath = path.join(REPO_ROOT, 'CLAUDE.md');
  const agentsPath = path.join(REPO_ROOT, 'AGENTS.md');

  assert.ok(existsSync(agentsPath), 'AGENTS.md must exist');
  assert.ok(existsSync(readmePath) || existsSync(claudePath), 'README.md or CLAUDE.md must exist');

  const docsToCheck = [agentsPath];
  if (existsSync(claudePath)) docsToCheck.push(claudePath);
  if (existsSync(readmePath)) docsToCheck.push(readmePath);

  for (const docPath of docsToCheck) {
    const text = readFileSync(docPath, 'utf8');
    const name = path.basename(docPath);
    assert.match(text, /bash\s+scripts\/ci\.sh/, `${name} must name "bash scripts/ci.sh"`);
    assert.match(text, /`?ci:`?/, `${name} must reference ci: lines`);
    assert.match(text, /pull request|\bPR\b/i, `${name} must mention pull requests`);
    // Verify ci: and pull request appear in the same sentence/line context
    const hasPrRequirement = text
      .split(/\r?\n/)
      .some((line) => /pull request|\bPR\b/i.test(line) && /ci:/i.test(line));
    assert.ok(hasPrRequirement, `${name} must ask for ci: lines in every pull request`);
  }
});

test('S1-AC6: no .github/workflows directory exists', async () => {
  assert.equal(existsSync(path.join(REPO_ROOT, '.github', 'workflows')), false, '.github/workflows must not exist');
  const gitRes = await runExec('git', ['ls-files', '.github/workflows'], { cwd: REPO_ROOT });
  assert.equal(gitRes.code, 0);
  assert.equal(gitRes.stdout.trim(), '', 'no files under .github/workflows may be tracked');
});
