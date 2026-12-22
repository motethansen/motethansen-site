// S-5 criterion 7: no credential, bucket or endpoint value in tracked files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

test('S5-AC7 no credential, bucket or endpoint value in the repo', () => {
  const root = new URL('..', import.meta.url);
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', cwd: root }).split('\0').filter(Boolean);
  const pats = [
    new RegExp('\\b(AK' + 'IA|AS' + 'IA)[A-Z0-9]{16}\\b'),
    new RegExp('[a-z0-9.-]*wasabi' + 'sys\\.com'),
    new RegExp('s3\\.[a-z0-9-]+\\.wasabi'),
    new RegExp('(secret|SECRET)[A-Za-z_]*["\']?\\s*[:=]\\s*["\'][A-Za-z0-9/+]{40}["\']'),
  ];
  const hits = [];
  for (const f of files) {
    if (/\.(png|jpe?g|gif|ico|woff2?|pdf)$/i.test(f) || f.endsWith('s-5-independent-secrets.test.mjs')) continue;
    let t; try { t = readFileSync(new URL(f, root), 'utf8'); } catch { continue; }
    for (const re of pats) if (re.test(t)) hits.push(f);
  }
  assert.deepEqual(hits, []);
});
