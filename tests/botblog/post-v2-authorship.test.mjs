// post.v2 (molbot docs/post-contract.md): validator, ingest snapshot and the post page's byline rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { validateDraft, ERROR_CODES } from '../../src/botblog/validate.js';
import { runIngest } from '../../src/botblog/ingest.js';
import { ENV_NAMES } from '../../src/botblog/feed.js';
import { route } from '../../workers/articles/src/index.js';
import { makeD1, makeR2 } from '../helpers.mjs';

const base = (extra = {}) => ({
  schema_version: 1, id: 'id-x', slug: 'x-post', title: 'T', summary: 's', excerpt: 'e', body_markdown: 'Body text',
  citations: [{ n: 1, url: 'https://example.com/a', title: 'A' }], ai_label: 'Written by AI', disclaimer: 'Owner disclaimer text',
  author_label: 'a', image: null, word_count: 5, ...extra,
});
const owner = (extra = {}) => { const p = base({ schema_version: 2, author_label: 'Written by Test Owner', authorship: { kind: 'owner', name: 'Test Owner' } }); delete p.ai_label; return { ...p, ...extra }; };
const codes = p => validateDraft(p).errors.map(e => e.code);

test('v1 posts are unchanged; an authorship object on a v1 post is just an unknown field', () => {
  assert.equal(validateDraft(base()).ok, true);
  assert.equal(validateDraft(base({ authorship: { kind: 'owner' } })).ok, true);
  assert.ok(codes(base({ schema_version: 3 })).includes(ERROR_CODES.INVALID_CONST));
});

test('v2 bot post: needs authorship and an ai_label', () => {
  const bot = base({ schema_version: 2, authorship: { kind: 'bot', name: 'molbot' } });
  assert.equal(validateDraft(bot).ok, true);
  const noLabel = { ...bot }; delete noLabel.ai_label;
  assert.ok(codes(noLabel).includes(ERROR_CODES.MISSING_REQUIRED_FIELD));
  assert.ok(codes(base({ schema_version: 2 })).includes(ERROR_CODES.BAD_AUTHORSHIP));
  assert.ok(codes(base({ schema_version: 2, authorship: 'owner' })).includes(ERROR_CODES.BAD_AUTHORSHIP));
  assert.ok(codes(base({ schema_version: 2, authorship: { kind: 'robot', name: 'x' } })).includes(ERROR_CODES.INVALID_CONST));
});

test('v2 owner post: no ai_label allowed, null is fine, name and editor_label are bounded', () => {
  assert.equal(validateDraft(owner()).ok, true);
  assert.equal(validateDraft(owner({ ai_label: null })).ok, true);
  assert.ok(codes(owner({ ai_label: 'Written by AI' })).includes(ERROR_CODES.BAD_AUTHORSHIP));
  assert.ok(codes(owner({ authorship: { kind: 'owner', name: 'n'.repeat(81) } })).includes(ERROR_CODES.BAD_AUTHORSHIP));
  assert.ok(codes(owner({ authorship: { kind: 'owner', name: '' } })).includes(ERROR_CODES.BAD_AUTHORSHIP));
  assert.equal(validateDraft(owner({ authorship: { kind: 'owner', name: 'Test Owner', editor_label: 'Edited by molbot, an AI editor' } })).ok, true);
  assert.ok(codes(owner({ authorship: { kind: 'owner', name: 'Test Owner', editor_label: 'e'.repeat(121) } })).includes(ERROR_CODES.BAD_AUTHORSHIP));
  assert.ok(codes(owner({ authorship: { kind: 'owner', name: 'Test Owner', editor_label: 5 } })).includes(ERROR_CODES.BAD_AUTHORSHIP));
});

const feedEnv = () => Object.fromEntries(ENV_NAMES.map(n => [n, n === 'MOLBOT_S3_ENDPOINT' ? 'https://s3.test' : 'x-' + n]));
const feedFor = posts => async url => {
  url = String(url);
  if (url.endsWith('/index.json')) return new Response(JSON.stringify({ schema_version: 1, entries: Object.keys(posts).map(s => ({ slug: s, title: 'T' })) }));
  const m = /posts\/(.+)\.json$/.exec(url);
  return m && posts[m[1]] ? new Response(JSON.stringify(posts[m[1]])) : new Response('', { status: 404 });
};
const quiet = fn => async () => { const l = console.log, w = console.warn; console.log = console.warn = () => {}; try { await fn(); } finally { console.log = l; console.warn = w; } };

test('ingest stores authorship from a v2 post and leaves v1 rows null', quiet(async () => {
  const env = { DB: makeD1(), MEDIA: makeR2(), ...feedEnv() };
  const o = owner({ id: 'id-o', slug: 'owner-post', authorship: { kind: 'owner', name: 'Test Owner', editor_label: 'Edited by molbot, an AI editor' } });
  const b = base({ id: 'id-b', slug: 'bot-post' });
  await runIngest(env, 1000, { fetch: feedFor({ 'owner-post': o, 'bot-post': b }) });
  const rows = Object.fromEntries(env.DB.raw.prepare('SELECT src_slug, src_ai_label, src_authorship_kind, src_author_name, src_editor_label FROM bot_posts').all().map(r => [r.src_slug, r]));
  assert.deepEqual(JSON.parse(JSON.stringify(rows['owner-post'])), { src_slug: 'owner-post', src_ai_label: '', src_authorship_kind: 'owner', src_author_name: 'Test Owner', src_editor_label: 'Edited by molbot, an AI editor' });
  assert.deepEqual(JSON.parse(JSON.stringify(rows['bot-post'])), { src_slug: 'bot-post', src_ai_label: 'Written by AI', src_authorship_kind: null, src_author_name: null, src_editor_label: null });
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM bot_failures').get().n, 0);
}));

function publish(env, slug) { env.DB.raw.prepare("UPDATE bot_posts SET status='published', first_published_at=1000 WHERE src_slug=?").run(slug); }
const page = async (env, slug) => (await route(new Request(`https://motethansen.com/blog/${slug}`), env)).text();

test('post page: owner post shows its author, the editor line and no AI badge; a bot post is unchanged', quiet(async () => {
  const env = { ...(await import('../helpers.mjs')).makeEnv() };
  Object.assign(env, feedEnv());
  const o = owner({ id: 'id-o', slug: 'owner-post', authorship: { kind: 'owner', name: 'Test Owner', editor_label: 'Edited by molbot, an AI editor' } });
  const plain = owner({ id: 'id-p', slug: 'plain-owner', authorship: { kind: 'owner', name: 'Test Owner' } });
  const b = base({ id: 'id-b', slug: 'bot-post' });
  await runIngest(env, 1000, { fetch: feedFor({ 'owner-post': o, 'plain-owner': plain, 'bot-post': b }) });
  for (const s of ['owner-post', 'plain-owner', 'bot-post']) publish(env, s);
  let t = await page(env, 'owner-post');
  assert.match(t, /Written by Test Owner/); assert.match(t, /class="editor-label">Edited by molbot, an AI editor/);
  assert.doesNotMatch(t, /Written by AI/); assert.doesNotMatch(t, /class="ai-label"/);
  assert.match(t, /Owner disclaimer text/);
  t = await page(env, 'plain-owner');
  assert.match(t, /Written by Test Owner/); assert.doesNotMatch(t, /class="editor-label"/); assert.doesNotMatch(t, /Written by AI/);
  t = await page(env, 'bot-post');
  assert.match(t, /class="ai-label">Written by AI/); assert.match(t, /molbot, an AI writer/); assert.doesNotMatch(t, /class="editor-label"/);
}));

test('an editor_label with markup is escaped on the page', quiet(async () => {
  const env = { ...(await import('../helpers.mjs')).makeEnv() }; Object.assign(env, feedEnv());
  const o = owner({ id: 'id-o', slug: 'owner-post', authorship: { kind: 'owner', name: 'Test Owner', editor_label: '<img src=x onerror=alert(1)>' } });
  await runIngest(env, 1000, { fetch: feedFor({ 'owner-post': o }) }); publish(env, 'owner-post');
  const t = await page(env, 'owner-post');
  assert.doesNotMatch(t, /<img src=x/); assert.match(t, /&lt;img src=x/);
}));
