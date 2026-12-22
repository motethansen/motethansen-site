// Bot blog feed reader (docs/bot-blog.md sections 2 and 9). Read-only: GET requests only, no HEAD, no manifest.
// Config comes from env bindings by name; nothing is hard-coded. fetch is injectable (opts.fetch) for tests.
import { signGet, rfc3986 } from './sigv4.js';

export const SITE = 'motethansen.com';
export const PREFIX = `molbot/exports/sites/${SITE}/`;
export const IMAGE_CAP_BYTES = 524288; // 512 KiB per image (section 8)
export const MAX_OBJECT_STORE_REQUESTS = 17; // section 9 table: 1 listing + 8 posts + 8 images
export const MAX_POSTS_PER_RUN = 8;
export const MAX_LIST_PAGES = 1; // the table budgets one listing request
export const ENV_NAMES = ['MOLBOT_S3_ENDPOINT', 'MOLBOT_S3_BUCKET', 'MOLBOT_S3_REGION', 'MOLBOT_S3_ACCESS_KEY_ID', 'MOLBOT_S3_SECRET_ACCESS_KEY'];
const CLOCK_SKEW_CODES = ['RequestTimeTooSkewed', 'RequestExpired'];

// planBudget({pages, posts, images}) -> {requests, cap, withinBudget}. Worst case is {1, 8, 8} = 17.
export function planBudget({ pages = 1, posts = 0, images = 0 } = {}) {
  const requests = pages + posts + images;
  return { requests, cap: MAX_OBJECT_STORE_REQUESTS, withinBudget: requests <= MAX_OBJECT_STORE_REQUESTS };
}

const fail = (type, extra = {}) => ({ type, ...extra });

function config(env) {
  const c = {};
  for (const n of ENV_NAMES) {
    const v = env && env[n];
    if (typeof v !== 'string' || v.trim() === '') return null;
    c[n] = v.trim();
  }
  return c;
}

function objectUrl(c, key, query) {
  const base = c.MOLBOT_S3_ENDPOINT.replace(/\/+$/, '');
  const path = key ? '/' + key.split('/').map(rfc3986).join('/') : '/';
  const qs = query ? '?' + Object.entries(query).map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).join('&') : '';
  return `${base}/${rfc3986(c.MOLBOT_S3_BUCKET)}${path === '/' ? '/' : path}${qs}`;
}

// Per-run request counter shared by listFeed and getObject through opts.budget = {used}.
function spend(opts) {
  const b = opts.budget;
  if (!b) return true;
  const cap = b.cap ?? MAX_OBJECT_STORE_REQUESTS;
  if ((b.used || 0) >= cap) return false;
  b.used = (b.used || 0) + 1;
  return true;
}

const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml);
  return m ? m[1] : null;
};
const unxml = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');

async function request(c, key, query, opts) {
  if (!spend(opts)) return { error: fail('budget_exceeded', { limit: opts.budget.cap ?? MAX_OBJECT_STORE_REQUESTS }) };
  const f = opts.fetch || globalThis.fetch;
  const url = objectUrl(c, key, query);
  let res;
  try {
    const headers = await signGet({
      url,
      region: c.MOLBOT_S3_REGION,
      accessKeyId: c.MOLBOT_S3_ACCESS_KEY_ID,
      secretAccessKey: c.MOLBOT_S3_SECRET_ACCESS_KEY,
      now: opts.now ? new Date(opts.now) : new Date(),
    });
    res = await f(url, { method: 'GET', headers });
  } catch {
    return { error: fail('network') };
  }
  if (res.status >= 200 && res.status < 300) return { res };
  let code = null;
  try {
    code = tag(await res.text(), 'Code');
  } catch {}
  const status = res.status;
  if (code && CLOCK_SKEW_CODES.includes(code)) return { error: fail('clock_skew', { status }) };
  if (status === 403) return { error: fail('forbidden', { status }) };
  if (status >= 500) return { error: fail('server_error', { status }) };
  if (status === 404) return { error: fail('not_found', { status }) };
  return { error: fail('http_error', { status }) };
}

export async function listFeed(env, opts = {}) {
  const c = config(env);
  if (!c) return { complete: false, error: fail('not_configured') };
  const maxPages = opts.maxPages ?? MAX_LIST_PAGES;
  const objects = [];
  const skipped = [];
  let token = null;
  for (let page = 1; ; page++) {
    if (page > maxPages) return { complete: false, error: fail('truncated', { reason: 'page_limit' }) };
    const query = { 'list-type': '2', prefix: PREFIX };
    if (token) query['continuation-token'] = token;
    const r = await request(c, '', query, opts);
    if (r.error) return { complete: false, error: r.error };
    let xml;
    try {
      xml = await r.res.text();
    } catch {
      return { complete: false, error: fail('network') };
    }
    if (!/<ListBucketResult[\s>]/.test(xml)) return { complete: false, error: fail('parse') };
    // Site check from data already in the response: the Prefix element.
    const listedPrefix = tag(xml, 'Prefix');
    if (listedPrefix !== null && unxml(listedPrefix) !== PREFIX) return { complete: false, error: fail('wrong_site') };
    const contents = xml.match(/<Contents>[\s\S]*?<\/Contents>/g) || [];
    for (const blk of contents) {
      const keyRaw = tag(blk, 'Key');
      if (keyRaw === null) return { complete: false, error: fail('parse') };
      const key = unxml(keyRaw);
      if (!key.startsWith(PREFIX)) continue;
      const sizeRaw = tag(blk, 'Size');
      const size = sizeRaw === null ? NaN : Number(sizeRaw);
      if (!Number.isInteger(size) || size < 0) return { complete: false, error: fail('parse') };
      const lm = tag(blk, 'LastModified');
      const etag = tag(blk, 'ETag');
      if (size > IMAGE_CAP_BYTES) skipped.push({ key, reason: 'too_large', size });
      else objects.push({ key, size, lastModified: lm, etag: etag ? unxml(etag).replace(/&quot;|"/g, '') : null });
    }
    const truncated = tag(xml, 'IsTruncated');
    if (truncated === null) return { complete: false, error: fail('parse') };
    if (truncated.trim() !== 'true') break;
    const next = tag(xml, 'NextContinuationToken');
    if (!next || !unxml(next)) return { complete: false, error: fail('truncated', { reason: 'no_token' }) };
    token = unxml(next);
  }
  return { complete: true, empty: objects.length + skipped.length === 0, objects, skipped };
}

// getObject(env, key, {as:'json'|'bytes', fetch, budget, skipped, size}) -> {ok:true,value} | {ok:false,error}
export async function getObject(env, key, opts = {}) {
  const c = config(env);
  if (!c) return { ok: false, error: fail('not_configured') };
  if (typeof key !== 'string' || !key.startsWith(PREFIX) || key.includes('..') || key.length === PREFIX.length) {
    return { ok: false, error: fail('outside_prefix') };
  }
  const sk = opts.skipped;
  const isSkipped = Array.isArray(sk) ? sk.some((s) => (typeof s === 'string' ? s : s.key) === key) : sk && typeof sk.has === 'function' ? sk.has(key) : false;
  if (isSkipped || (typeof opts.size === 'number' && opts.size > IMAGE_CAP_BYTES)) {
    return { ok: false, error: fail('too_large') };
  }
  const r = await request(c, key, null, opts);
  if (r.error) return { ok: false, error: r.error };
  const len = Number(r.res.headers?.get?.('content-length'));
  if (opts.as === 'bytes' && Number.isFinite(len) && len > IMAGE_CAP_BYTES) return { ok: false, error: fail('too_large', { size: len }) };
  try {
    if (opts.as === 'bytes') {
      const buf = new Uint8Array(await r.res.arrayBuffer());
      if (buf.length > IMAGE_CAP_BYTES) return { ok: false, error: fail('too_large', { size: buf.length }) };
      return { ok: true, value: buf };
    }
    return { ok: true, value: JSON.parse(await r.res.text()) };
  } catch (e) {
    return { ok: false, error: fail(e instanceof SyntaxError ? 'parse' : 'network') };
  }
}
