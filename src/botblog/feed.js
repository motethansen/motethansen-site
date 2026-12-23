// Bot blog feed reader (docs/bot-blog.md sections 2, 3, 6 and 9). Read-only: SigV4 GET requests only, no HEAD.
// The object store is not enumerated: the listing is one GET of index.json. Config comes from env bindings by name;
// nothing is hard-coded. fetch is injectable (opts.fetch) for tests. Errors never carry credentials or signed headers.
// Requests use redirect: 'manual': a signed request is never re-sent to a Location, and any 3xx is the typed error 'redirect'.
// Typed errors ({type, ...}): not_configured, invalid, wrong_site, budget_exceeded, timeout, network, clock_skew, forbidden, server_error,
// not_found, redirect, http_error, parse, too_large. Bodies are read in chunks and stop at the cap (real downloaded bytes): too_large.
import { signGet, rfc3986 } from './sigv4.js';

export const SITE = 'motethansen.com';
export const PREFIX = `molbot/exports/sites/${SITE}/`;
// One feed per site, each under its own prefix. `opts.site` names the site (default motethansen); an unknown name is an error, never a guess.
export const FEED_HOSTS = Object.freeze({ motethansen: SITE, vizneo: 'vizneo.com' });
export const feedOf = (opts = {}) => {
  const host = FEED_HOSTS[opts.site ?? 'motethansen'];
  return host ? { host, prefix: `molbot/exports/sites/${host}/` } : null;
};
export const IMAGE_CAP_BYTES = 524288; // 512 KiB per image (section 8)
export const MAX_POST_BYTES = 256 * 1024; // section 3, rule 3: a post file over 256 KiB
export const MAX_INDEX_BYTES = 2 * 1024 * 1024; // section 3 names no limit for index.json: conservative 2 MiB
export const MAX_OBJECT_STORE_REQUESTS = 17; // section 9 table: 1 index + 8 posts + 8 images
export const MAX_POSTS_PER_RUN = 8;
export const ENV_NAMES = ['MOLBOT_S3_ENDPOINT', 'MOLBOT_S3_BUCKET', 'MOLBOT_S3_REGION', 'MOLBOT_S3_ACCESS_KEY_ID', 'MOLBOT_S3_SECRET_ACCESS_KEY'];
const CLOCK_SKEW_CODES = ['RequestTimeTooSkewed', 'RequestExpired'];
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/; // same rule as validate.js (section 3 / BAD_SLUG)
const IMAGE_PATH_RE = /^images\/[a-z0-9-]+\.png$/; // same rule as validate.js
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(\.\d+)?Z$/;
const DEFAULT_TIMEOUT_MS = 10000;
const MAX_ERROR_BODY = 4096;

// planBudget({posts, images, index}) -> {requests, cap, withinBudget}. Worst case is {1, 8, 8} = 17.
export function planBudget({ index = 1, posts = 0, images = 0 } = {}) {
  const requests = index + posts + images;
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

function objectUrl(c, key) {
  const base = c.MOLBOT_S3_ENDPOINT.replace(/\/+$/, '');
  return `${base}/${rfc3986(c.MOLBOT_S3_BUCKET)}/${key.split('/').map(rfc3986).join('/')}`;
}

// Per-run request counter, optional: opts.budget = {used, cap}. Shared by the three getters.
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

// One signed GET. Returns {res, timer, ctl} on 2xx (caller reads the body, then calls done()) or {error}.
async function request(c, key, opts) {
  if (!spend(opts)) return { error: fail('budget_exceeded', { limit: opts.budget.cap ?? MAX_OBJECT_STORE_REQUESTS }) };
  const f = opts.fetch || globalThis.fetch;
  const url = objectUrl(c, key);
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const done = () => clearTimeout(timer);
  let res;
  try {
    const headers = await signGet({
      url,
      region: c.MOLBOT_S3_REGION,
      accessKeyId: c.MOLBOT_S3_ACCESS_KEY_ID,
      secretAccessKey: c.MOLBOT_S3_SECRET_ACCESS_KEY,
      now: opts.now ? new Date(opts.now) : new Date(),
    });
    res = await f(url, { method: 'GET', headers, signal: ctl.signal, redirect: 'manual' });
  } catch {
    done();
    return { error: fail(ctl.signal.aborted ? 'timeout' : 'network') };
  }
  if (res.status >= 200 && res.status < 300) return { res, ctl, done };
  if (res.status >= 300 && res.status < 400) { // never followed; the body is not read
    done();
    try { await res.body?.cancel(); } catch {}
    return { error: fail('redirect', { status: res.status }) };
  }
  let code = null;
  try {
    code = tag((await res.text()).slice(0, MAX_ERROR_BODY), 'Code');
  } catch {}
  done();
  const status = res.status;
  if (code && CLOCK_SKEW_CODES.includes(code)) return { error: fail('clock_skew', { status }) };
  if (status === 403) return { error: fail('forbidden', { status }) };
  if (status >= 500) return { error: fail('server_error', { status }) };
  if (status === 404) return { error: fail('not_found', { status }) };
  return { error: fail('http_error', { status }) };
}

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const nonEmptyStr = (v) => typeof v === 'string' && v.length > 0;

function validDateTimeZ(s) {
  const m = DATE_RE.exec(s);
  if (!m) return false;
  const [y, mo, d, h, mi, se] = m.slice(1, 7).map(Number);
  if (h > 23 || mi > 59 || se > 60) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

// post-index.v1, minimal checks from section 3 (validate.js only validates whole posts, so these are local):
// schema_version 1; each entry has a valid slug and a non-empty title; approved_at optional, but if present a UTC date-time;
// unknown fields accepted and dropped. The entry array is `entries` (or `posts`); the note does not name it.
// Returns {entries} or {error}.
function parseIndex(doc, host = SITE) {
  if (!isObj(doc)) return { error: fail('invalid', { reason: 'not_object' }) };
  if (doc.schema_version !== 1) return { error: fail('invalid', { reason: 'schema_version' }) };
  if (doc.site !== undefined && doc.site !== host) return { error: fail('wrong_site') };
  const list = Array.isArray(doc.entries) ? doc.entries : Array.isArray(doc.posts) ? doc.posts : null;
  if (!list) return { error: fail('invalid', { reason: 'entries' }) };
  const entries = [];
  const seen = new Set();
  for (let i = 0; i < list.length; i++) {
    const e = list[i];
    if (!isObj(e)) return { error: fail('invalid', { reason: 'entry', index: i }) };
    if (typeof e.slug !== 'string' || !SLUG_RE.test(e.slug) || [...e.slug].length > 100) return { error: fail('invalid', { reason: 'slug', index: i }) };
    if (!nonEmptyStr(e.title)) return { error: fail('invalid', { reason: 'title', index: i }) };
    if (e.approved_at !== undefined && (typeof e.approved_at !== 'string' || !validDateTimeZ(e.approved_at))) {
      return { error: fail('invalid', { reason: 'approved_at', index: i }) };
    }
    if (seen.has(e.slug)) return { error: fail('invalid', { reason: 'duplicate_slug', index: i }) };
    seen.add(e.slug);
    const out = { slug: e.slug, title: e.title };
    if (e.approved_at !== undefined) out.approved_at = e.approved_at;
    entries.push(out);
  }
  return { entries };
}

// Reads the body in chunks and stops as soon as more than cap bytes have arrived (a Content-Length over the cap is refused before any read).
// Returns {bytes, total} or {error}: too_large carries size = Content-Length when given, else cap + 1.
async function readCapped(r, cap) {
  const header = r.res.headers?.get?.('content-length');
  const len = Number(header);
  if (header != null && Number.isFinite(len) && len > cap) {
    r.done();
    try { await r.res.body?.cancel(); } catch {}
    return { error: fail('too_large', { size: len }) };
  }
  try {
    const reader = r.res.body?.getReader?.();
    if (!reader) {
      const buf = new Uint8Array(await r.res.arrayBuffer());
      r.done();
      if (buf.length > cap) return { error: fail('too_large', { size: cap + 1 }) };
      return { bytes: buf, total: buf.length };
    }
    const chunks = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > cap) {
        r.done();
        try { await reader.cancel(); } catch {}
        return { error: fail('too_large', { size: cap + 1 }) };
      }
      chunks.push(value);
    }
    r.done();
    const bytes = new Uint8Array(total);
    let o = 0;
    for (const ch of chunks) { bytes.set(ch, o); o += ch.length; }
    return { bytes, total };
  } catch {
    r.done();
    return { error: fail(r.ctl.signal.aborted ? 'timeout' : 'network') };
  }
}

async function readJson(r, cap) {
  const got = await readCapped(r, cap);
  if (got.error) return got;
  try {
    return { value: JSON.parse(new TextDecoder().decode(got.bytes)) };
  } catch {
    return { error: fail('parse') };
  }
}

// getIndex(env, opts) -> {complete:true, empty, entries} | {complete:false, error}. One GET; never partial entries.
export async function getIndex(env, opts = {}) {
  const c = config(env);
  if (!c) return { complete: false, error: fail('not_configured') };
  const feed = feedOf(opts);
  if (!feed) return { complete: false, error: fail('invalid', { reason: 'site' }) };
  const r = await request(c, feed.prefix + 'index.json', opts);
  if (r.error) return { complete: false, error: r.error };
  if (r.res.status !== 200) {
    r.done();
    return { complete: false, error: fail('http_error', { status: r.res.status }) };
  }
  const j = await readJson(r, MAX_INDEX_BYTES);
  if (j.error) return { complete: false, error: j.error };
  const p = parseIndex(j.value, feed.host);
  if (p.error) return { complete: false, error: p.error };
  return { complete: true, empty: p.entries.length === 0, entries: p.entries };
}

// getPost(env, slug, opts) -> {ok:true, post} | {ok:false, error}. One GET of posts/<slug>.json.
export async function getPost(env, slug, opts = {}) {
  const c = config(env);
  if (!c) return { ok: false, error: fail('not_configured') };
  if (typeof slug !== 'string' || !SLUG_RE.test(slug)) return { ok: false, error: fail('invalid', { reason: 'slug' }) };
  const feed = feedOf(opts);
  if (!feed) return { ok: false, error: fail('invalid', { reason: 'site' }) };
  const r = await request(c, `${feed.prefix}posts/${slug}.json`, opts);
  if (r.error) return { ok: false, error: r.error };
  const j = await readJson(r, MAX_POST_BYTES);
  if (j.error) return { ok: false, error: j.error };
  if (!isObj(j.value)) return { ok: false, error: fail('invalid', { reason: 'not_object' }) };
  if (j.value.site !== undefined && j.value.site !== feed.host) return { ok: false, error: fail('wrong_site') };
  return { ok: true, post: j.value };
}

// getImage(env, imagePath, opts) -> {ok:true, bytes:Uint8Array, size} | {ok:false, error}. Reading stops past the cap:
// too_large carries size = Content-Length when the header gave it, otherwise IMAGE_CAP_BYTES + 1 (section 5).
export async function getImage(env, imagePath, opts = {}) {
  const c = config(env);
  if (!c) return { ok: false, error: fail('not_configured') };
  if (typeof imagePath !== 'string' || imagePath.includes('..') || imagePath.startsWith('/') || !IMAGE_PATH_RE.test(imagePath)) {
    return { ok: false, error: fail('invalid', { reason: 'image_path' }) };
  }
  const feed = feedOf(opts);
  if (!feed) return { ok: false, error: fail('invalid', { reason: 'site' }) };
  const r = await request(c, feed.prefix + imagePath, opts);
  if (r.error) return { ok: false, error: r.error };
  const got = await readCapped(r, IMAGE_CAP_BYTES);
  if (got.error) return { ok: false, error: got.error };
  return { ok: true, bytes: got.bytes, size: got.total };
}
