/**
 * Public bot blog (docs/bot-blog.md): /blog, /blog/page/<n>, /blog/_img/<post>/<sha256>.png and /blog/<slug>.
 * Only reached for the motethansen.com host (index.js checks it). Every response, 404s included, carries the same
 * script-free CSP. Only rows with status = 'published' are ever read, so drafts and unpublished posts are 404.
 */
import { parsePageParam, computePager, decidePageAction, renderPagerHtml } from "../../../src/lib/pager.js";
import { renderMarkdown } from "./render.js";
import { esc } from "./templates.js";

export const AI_LABEL = "Written by AI";
export const AUTHOR_LABEL = "molbot, an AI writer";
export const DISCLAIMER = "This post was drafted by an AI bot and reviewed by the site owner before publishing. It is context, not investment advice.";

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED = new Set(["page", "_img"]);
const IMG_RE = /^\/blog\/_img\/([0-9a-f]{16})\/([0-9a-f]{64})\.png$/;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const ORIGIN = "https://motethansen.com";
const CACHE = "public, max-age=60, s-maxage=120";

const CSP = "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const SAFE = { "Content-Security-Policy": CSP, "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" };

const html = (body, status = 200, extra = {}) => new Response(body, {
  status, headers: { "Content-Type": "text/html; charset=utf-8", ...SAFE, ...extra },
});
const redirect = (path, status = 301) => new Response(null, { status, headers: { Location: path, "Cache-Control": CACHE, ...SAFE } });
const dateLong = s => new Date(s * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

function shell({ title, description, canonical, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  ${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : '<meta name="robots" content="noindex">'}
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <main id="main"><section class="section"><div class="container">
  ${body}
  </div></section></main>
</body>
</html>`;
}

export const notFound = () => html(shell({
  title: "Not found — Michael Motet Hansen", description: "Not found.",
  body: `<h1>Not found</h1><p><a href="/blog">Back to the bot blog</a></p>`,
}), 404, { "Cache-Control": CACHE });

const slugHref = slug => `/blog/${slug}`;

async function listPage(env, pager, rows, basePath) {
  const items = rows.map(r => `<li class="card"><div class="card__body">
      <p class="card__meta">${r.first_published_at ? esc(dateLong(r.first_published_at)) : ""}</p>
      <h2 class="card__title"><a href="${esc(slugHref(r.slug))}">${esc(r.title)}</a></h2>
      ${r.summary ? `<p class="card__brief">${esc(r.summary)}</p>` : ""}
    </div></li>`).join("");
  const body = `<p class="eyebrow">Bot blog</p><h1>Bot blog</h1>
    <p>Posts drafted by an AI bot and reviewed by the site owner.</p>
    ${rows.length ? `<ul class="cards">${items}</ul>${renderPagerHtml({ pager, basePath, escapeHtml: esc })}` : "<p>No posts have been published yet.</p>"}`;
  const canonical = pager.page === 1 ? `${ORIGIN}/blog` : `${ORIGIN}/blog/page/${pager.page}`;
  return html(shell({ title: "Bot blog — Michael Motet Hansen", description: "Posts drafted by an AI bot and reviewed by the site owner.", canonical, body }), 200, { "Cache-Control": CACHE });
}

const countPublished = async db => (await db.prepare("SELECT COUNT(*) AS n FROM bot_posts WHERE status = 'published'").first())?.n ?? 0;

async function pageRows(db, pager) {
  const { results } = await db.prepare(
    "SELECT molbot_id, slug, title, summary, first_published_at FROM bot_posts WHERE status = 'published' " +
    "ORDER BY first_published_at DESC, molbot_id DESC LIMIT ? OFFSET ?").bind(pager.limit, pager.offset).all();
  return results;
}

async function serveList(env, rawPage) {
  const total = await countPublished(env.DB);
  if (rawPage === null) {
    const pager = computePager({ total, page: 1 });
    return listPage(env, pager, total ? await pageRows(env.DB, pager) : [], "/blog");
  }
  const d = decidePageAction({ rawPage, total });
  if (d.action === "redirect-first") return redirect("/blog");
  if (d.action !== "render") return notFound();
  return listPage(env, d.pager, await pageRows(env.DB, d.pager), "/blog");
}

async function serveImage(env, path, method) {
  const m = path.match(IMG_RE);
  if (!m) return notFound();
  const key = `bot-images/${m[1]}/${m[2]}.png`;
  // The key must be the served image of a published post: a draft, a snapshot-only (src_key) or unpublished image is not found.
  const row = await env.DB.prepare(
    "SELECT i.content_type FROM bot_images i JOIN bot_posts p ON p.molbot_id = i.molbot_id " +
    "WHERE i.key = ? AND i.status = 'published' AND p.status = 'published' LIMIT 1").bind(key).first();
  if (!row) return notFound();
  const obj = await env.MEDIA.get(key);
  if (!obj) return notFound();
  const type = String(obj.httpMetadata?.contentType || row.content_type || "").toLowerCase();
  if (!IMAGE_TYPES.has(type)) return notFound();
  return new Response(method === "HEAD" ? null : obj.body, {
    headers: { "Content-Type": type, "Cache-Control": CACHE, ...SAFE },
  });
}

function sourcesHtml(raw) {
  let list;
  try { list = JSON.parse(raw); } catch { return ""; }
  if (!Array.isArray(list) || !list.length) return "";
  const items = list.filter(c => c && typeof c === "object").sort((a, b) => (a.n || 0) - (b.n || 0)).map(c => {
    const title = esc(c.title || c.url || "Source");
    return /^https:\/\//i.test(String(c.url || "")) && !/[\s"'<>`]/.test(c.url)
      ? `<li><a href="${esc(c.url)}" rel="nofollow noopener noreferrer ugc">${title}</a></li>` : `<li>${title}</li>`;
  });
  return items.length ? `<section class="sources"><h2>Sources</h2><ol>${items.join("")}</ol></section>` : "";
}

const imageUrlFor = ref => {
  const m = String(ref).match(/^(?:\/blog\/_img\/|bot-images\/)?([0-9a-f]{16})\/([0-9a-f]{64})\.png$/);
  return m ? `/blog/_img/${m[1]}/${m[2]}.png` : null;
};

async function servePost(env, rawSlug) {
  const wanted = rawSlug.toLowerCase();
  if (wanted.length > 100 || !SLUG_RE.test(wanted) || RESERVED.has(wanted)) return notFound();
  const post = await env.DB.prepare("SELECT * FROM bot_posts WHERE slug = ? AND status = 'published'").bind(wanted).first();
  if (post) {
    if (rawSlug !== wanted) return redirect(slugHref(wanted));   // canonical form is lower-case
    const img = await env.DB.prepare("SELECT key FROM bot_images WHERE molbot_id = ? AND status = 'published' AND key IS NOT NULL").bind(post.molbot_id).first();
    return html(postPage(post, img?.key), 200, { "Cache-Control": CACHE });
  }
  const moved = await env.DB.prepare(
    "SELECT slug FROM bot_posts WHERE src_slug = ? AND status = 'published' AND slug <> ? " +
    "ORDER BY (withdrawn_at IS NOT NULL), first_published_at DESC, molbot_id LIMIT 1").bind(wanted, wanted).first();
  return moved ? redirect(slugHref(moved.slug)) : notFound();
}

function postPage(p, imageKey) {
  const url = `${ORIGIN}${slugHref(p.slug)}`;
  const m = imageKey && String(imageKey).match(/^bot-images\/([0-9a-f]{16})\/([0-9a-f]{64})\.png$/);
  const cover = m ? `<img class="article__cover" src="/blog/_img/${m[1]}/${m[2]}.png" alt="${esc(p.image_alt || "")}" decoding="async">` : "";
  const body = `<article class="article">
    <p class="eyebrow"><a href="/blog" style="text-decoration:none;color:inherit">← Bot blog</a></p>
    <h1 class="section__title">${esc(p.title)}</h1>
    <p class="article__meta"><span class="ai-label">${esc(AI_LABEL)}</span> · <span class="author-label">${esc(AUTHOR_LABEL)}</span>${p.first_published_at ? ` · <time datetime="${new Date(p.first_published_at * 1000).toISOString()}">${esc(dateLong(p.first_published_at))}</time>` : ""}</p>
    <p class="disclaimer"><em>${esc(DISCLAIMER)}</em></p>
    ${cover}
    <div class="article__body">${renderMarkdown(p.body_md, { mode: "strict", imageUrlFor })}</div>
    ${sourcesHtml(p.citations)}
  </article>`;
  return shell({ title: `${p.title} — Michael Motet Hansen`, description: p.summary || p.title, canonical: url, body });
}

/** Returns a Response for a /blog path, or null when the path is not under /blog. */
export async function blogRoute(request, env, path) {
  if (path !== "/blog" && !path.startsWith("/blog/")) return null;
  const method = request.method;
  if (path === "/blog") return serveList(env, null);
  if (path === "/blog/") return redirect("/blog");
  if (path === "/blog/page" || path === "/blog/page/") return notFound();
  let m = path.match(/^\/blog\/page\/([^/]*)$/);
  if (m) {
    if (parsePageParam(m[1]) === null) return notFound();
    return serveList(env, m[1]);
  }
  if (path.startsWith("/blog/_img/")) return serveImage(env, path, method);
  m = path.match(/^\/blog\/([^/]+?)\/?$/);
  if (!m) return notFound();
  let slug;
  try { slug = decodeURIComponent(m[1]); } catch { return notFound(); }
  const resp = await servePost(env, slug);
  // A trailing slash on a real post redirects to the canonical form.
  if (resp.status === 200 && path.endsWith("/")) return redirect(slugHref(slug.toLowerCase()));
  return resp;
}
