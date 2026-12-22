// Independent acceptance tests for S-12 (MH-038): home page always links to /blog (nav after Writing, and footer).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const ROOT = new URL('../', import.meta.url);
const html = readFileSync(new URL('public/index.html', ROOT), 'utf8');
const between = (open, close) => {
  const s = html.indexOf(open); const e = html.indexOf(close, s);
  assert.ok(s >= 0 && e > s, `${open} found`);
  return html.slice(s, e);
};
const nav = between('<nav', '</nav>');
const footerLinks = between('<ul class="site-footer__links">', '</ul>');
const BLOG = /<a\s+href="\/blog"[^>]*>\s*Blog\s*<\/a>/;

test('S-12: primary nav has a Blog link to /blog', () => {
  assert.match(nav, BLOG);
});

test('S-12: nav Blog link comes after Writing', () => {
  assert.ok(nav.search(BLOG) > nav.indexOf('href="#writing"'));
  assert.ok(nav.indexOf('href="#writing"') >= 0);
});

test('S-12: footer links include a Blog link to /blog', () => {
  assert.match(footerLinks, BLOG);
});

test('S-12: Blog links are plain static anchors (no conditions, no script, no D1)', () => {
  for (const chunk of [nav, footerLinks]) {
    const li = chunk.match(/<li[^>]*>\s*<a\s+href="\/blog"[^>]*>[^<]*<\/a>\s*<\/li>/);
    assert.ok(li, 'plain li>a');
    assert.doesNotMatch(li[0], /hidden|style=|data-|display|\$\{|onclick/i);
  }
  assert.equal((html.match(/href="\/blog"/g) || []).length, 2);
  assert.doesNotMatch(html, /fetch\(\s*['"`]\/(api\/)?blog/);
  assert.doesNotMatch(html, /querySelector[^;]*\/blog/);
});

test('S-12: home page hash snapshot matches current public/index.html', () => {
  const want = readFileSync(new URL('tests/snapshots/home.motethansen.sha256', ROOT), 'utf8').trim();
  assert.equal(createHash('sha256').update(readFileSync(new URL('public/index.html', ROOT))).digest('hex'), want);
});
