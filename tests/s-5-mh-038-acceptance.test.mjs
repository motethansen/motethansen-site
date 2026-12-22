// Acceptance checks for S-5 that do not need the feed client: binding names match the note, and nothing secret is committed.
// Behaviour tests are in tests/botblog/feed.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { ENV_NAMES } from '../src/botblog/feed.js';

test('AC1: the five binding names match docs/bot-blog.md', () => {
  const doc = readFileSync(new URL('../docs/bot-blog.md', import.meta.url), 'utf8');
  for (const n of ['MOLBOT_S3_ACCESS_KEY_ID', 'MOLBOT_S3_SECRET_ACCESS_KEY', 'MOLBOT_S3_ENDPOINT', 'MOLBOT_S3_REGION', 'MOLBOT_S3_BUCKET']) {
    assert.ok(doc.includes(n)); assert.ok(ENV_NAMES.includes(n));
  }
  assert.equal(ENV_NAMES.length, 5);
});

// Binding assignments with literal values are allowed only inside tests/ (obviously fake values).
test('AC7: no credential, bucket or endpoint value is committed', () => {
  const files = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', cwd: new URL('..', import.meta.url) }).split('\0').filter(Boolean);
  const bad = [new RegExp('\\b(AK' + 'IA|AS' + 'IA)[A-Z0-9]{16}\\b'), new RegExp('[a-z0-9.-]*wasabi' + 'sys\\.com'), new RegExp('MOLBOT_S3_(BUCKET|ENDPOINT|REGION|ACCESS_KEY_ID|SECRET_ACCESS_KEY)["\']?\\s*[:=]\\s*["\'][^"\']{3,}["\']')];
  const hits = [];
  for (const f of files) {
    if (/\.(png|jpg|jpeg|gif|ico|woff2?|pdf)$/i.test(f) || f.endsWith('tests/s-5-mh-038-acceptance.test.mjs')) continue;
    let t; try { t = readFileSync(new URL('../' + f, import.meta.url), 'utf8'); } catch { continue; }
    for (const re of bad) if (re.test(t) && !(re === bad[2] && f.startsWith('tests/'))) hits.push(f + ' ' + re.source.slice(0, 20));
  }
  assert.deepEqual(hits, []);
});
