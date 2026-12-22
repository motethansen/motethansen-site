import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderStrictMarkdown } from '../src/lib/strict-markdown.js';

const POST = [
  '# Bot post',
  '',
  '<script>alert(1)</script>',
  '',
  '<img src=x onerror=alert(1)>',
  '',
  '[a](http://x.test) [b](mailto:a@b.test) [c](/admin) [d](javascript:alert(1)) [e](data:text/html;base64,AAAA) [f](https://ok.test/p)',
  '',
  '![remote](https://evil.test/i.png)',
  '',
  'https://www.youtube.com/watch?v=abc',
].join('\n');

test('default run neutralises hostile input', () => {
  const html = renderStrictMarkdown(POST);
  assert.ok(!html.includes('<script'));
  assert.ok(!/<[^>]*onerror/i.test(html));
  assert.equal(html.split('<a ').length - 1, 1);
  assert.match(html, /<a href="https:\/\/ok\.test\/p" rel="nofollow noopener noreferrer ugc">f<\/a>/);
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<iframe'));
  assert.ok(html.includes('&lt;script&gt;'));
  for (const t of ['http://x.test', 'mailto:a@b.test', '/admin', 'javascript:alert(1)', 'data:text/html;base64,AAAA']) {
    assert.ok(html.includes(`(${t})`), t);
    assert.ok(!html.includes(`href="${t}`), t);
  }
  assert.ok(!/<[^>]*\son\w+=/i.test(html));
  assert.ok(!/style=/i.test(html));
});

test('imageUrlFor maps to the supplied route only', () => {
  const html = renderStrictMarkdown('![pic](img-key-1)', { imageUrlFor: (ref) => `/blog/img/${ref}` });
  assert.equal(html, '<p><img src="/blog/img/img-key-1" alt="pic" loading="lazy"></p>');
  const dropped = renderStrictMarkdown('![pic](x)', { imageUrlFor: () => null });
  assert.ok(!dropped.includes('<img'));
});

test('remote images only with allowRemoteImages', () => {
  assert.ok(!renderStrictMarkdown('![r](https://h.test/i.png)').includes('<img'));
  assert.ok(renderStrictMarkdown('![r](https://h.test/i.png)', { allowRemoteImages: true }).includes('<img src="https://h.test/i.png"'));
});

test('obfuscated schemes are plain text', () => {
  for (const url of ['JaVa\tScRiPt:alert(1)', ' javascript:alert(1)', 'java\nscript:alert(1)', 'java\u0000script:x', 'HTTP://x.test', '//evil.test', 'vbscript:x', '../x']) {
    const html = renderStrictMarkdown(`[x](${url})`);
    assert.ok(!html.includes('<a '), JSON.stringify(url));
    assert.ok(!html.includes('href'), JSON.stringify(url));
  }
  assert.ok(!renderStrictMarkdown('[x](JaVa\tScRiPt:alert(1))').includes('<a '));
});

test('a double quote in an href cannot break out of the attribute', () => {
  const html = renderStrictMarkdown('[x](https://ok.test/a"onmouseover="alert(1))');
  const href = /href="([^"]*)"/.exec(html);
  assert.ok(href);
  assert.ok(!href[1].includes('"'));
  assert.ok(!/<[^>]*\sonmouseover=/.test(html));
});

test('supported syntax renders', () => {
  const html = renderStrictMarkdown('## H\n\n*e* **s** `c<`\n\n- a\n- b\n\n1. x\n2. y\n\n> q\n\n---\n\n```\n<b>\n```');
  for (const frag of ['<h2>H</h2>', '<em>e</em>', '<strong>s</strong>', '<code>c&lt;</code>', '<ul><li>a</li><li>b</li></ul>', '<ol><li>x</li><li>y</li></ol>', '<blockquote><p>q</p></blockquote>', '<hr>', '<pre><code>&lt;b&gt;</code></pre>']) {
    assert.ok(html.includes(frag), frag);
  }
});

test('youtube is never an embed by default; opt-in gives one nocookie iframe', () => {
  const md = '[v](https://youtu.be/abcdefghijk) [w](https://www.youtube.com/watch?v=abcdefghijk)';
  assert.ok(!renderStrictMarkdown(md).includes('<iframe'));
  const html = renderStrictMarkdown(md, { allowEmbeds: true });
  assert.equal(html.split('<iframe').length - 1, 1);
  assert.ok(html.includes('src="https://www.youtube-nocookie.com/embed/abcdefghijk"'));
});

test('deterministic', () => {
  assert.equal(renderStrictMarkdown(POST), renderStrictMarkdown(POST));
});

import { renderMarkdown } from '../workers/articles/src/render.js';

test('renderMarkdown strict mode: escapes script, drops remote images and YouTube, https links only', () => {
  const src = [
    '<script>alert(1)</script>', '',
    '[a](http://x.test) [b](javascript:alert(1)) [c](https://ok.test/p)', '',
    '![remote](https://evil.test/i.png)', '',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
  ].join('\n');
  const html = renderMarkdown(src, { mode: 'strict' });
  assert.ok(!html.includes('<script'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('<img'));
  assert.ok(!html.includes('<iframe'));
  assert.equal(html.split('<a ').length - 1, 1);
  assert.ok(html.includes('href="https://ok.test/p"'));
  const opted = renderMarkdown('[v](https://youtu.be/abcdefghijk)', { mode: 'strict', allowEmbeds: true });
  assert.ok(opted.includes('youtube-nocookie.com'));
  // default mode is still the original renderer (its byte-for-byte output is pinned in snapshots.test.mjs)
  assert.ok(renderMarkdown('[a](http://x.test)').includes('target="_blank"'));
});
