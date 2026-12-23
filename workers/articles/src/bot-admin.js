/**
 * Owner pages for bot posts (docs/bot-blog.md sections 4, 8, 10), mounted by index.js under /api/admin/bot-posts after
 * requireAdmin and the same-origin check, so an unauthenticated request gets the same 401 as every other admin route.
 * Server-rendered HTML; every write reads the `version` the form sent. Nothing here is reachable without the sign-in.
 *   GET  /api/admin/bot-posts?page=<n>          list           GET  /api/admin/bot-posts/<id>            editor
 *   GET  /api/admin/bot-posts/<id>/failures     failure record GET  /api/admin/bot-posts/<id>/image[?src=1]  image (R2)
 *   POST /api/admin/bot-posts/<id>/(save|publish|unpublish|use-molbot|keep-mine)
 */
import {
  COLS, ADMIN_PAGE_SIZE, BOT_IMAGE_PREFIX, saveBotPost, setPublished, keepMine, useMolbotVersion, listBotPosts, validateBotPostSave,
} from "../../../src/lib/bot-post-admin.js";
import { parsePageParam, computePager } from "../../../src/lib/pager.js";
import { renderMarkdown } from "./render.js";
import { esc } from "./templates.js";

const RESERVED = ["page", "_img"];
// Which site's posts a host manages. Any other host gets a 404, and a post of the other site is not found either.
export const ADMIN_HOSTS = { "motethansen.com": "motethansen", "www.motethansen.com": "motethansen", "vizneo.com": "vizneo" };
const HEADERS = {
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  "X-Frame-Options": "DENY", "X-Content-Type-Options": "nosniff", "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow",
};
const BASE = "/api/admin/bot-posts";

const page = (body, status = 200) => new Response(
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">` +
  `<meta name="robots" content="noindex, nofollow"><title>Bot posts</title><link rel="stylesheet" href="/admin/admin.css"></head>` +
  `<body><main><p><a href="/admin/">← Admin</a> · <a href="${BASE}">Bot posts</a></p>${body}</main></body></html>`,
  { status, headers: { "Content-Type": "text/html; charset=utf-8", ...HEADERS } });
const missing = () => page("<h1>Not found</h1>", 404);
const when = s => (s ? new Date(s * 1000).toISOString().replace("T", " ").slice(0, 16) + " UTC" : "never");

export async function botAdminRoute(request, env, sub, now = Math.floor(Date.now() / 1000)) {
  const host = new URL(request.url).hostname;
  const site = Object.hasOwn(ADMIN_HOSTS, host) ? ADMIN_HOSTS[host] : undefined;
  if (!site) return new Response("Not found", { status: 404, headers: HEADERS });
  const method = request.method;
  const url = new URL(request.url);
  if (sub === "bot-posts") {
    if (method !== "GET") return new Response("Method not allowed", { status: 405 });
    return listView(env, url.searchParams.get("page"), site);
  }
  const m = sub.match(/^bot-posts\/([^/]{1,64})(?:\/(failures|image|save|publish|unpublish|use-molbot|keep-mine))?$/);
  if (!m) return missing();
  const [, id, action] = m;
  if (!action && method === "GET") return editorView(env, id, site);
  if (action === "failures" && method === "GET") return failuresView(env, id, site);
  if (action === "image" && method === "GET") return imageView(env, id, url.searchParams.get("src") === "1", site);
  if (!action || method !== "POST" || ["failures", "image"].includes(action)) return new Response("Method not allowed", { status: 405 });
  return write(request, env, id, action, now, site);
}

const getPost = (env, id, site) => env.DB.prepare(`SELECT * FROM ${COLS.posts} WHERE ${COLS.id} = ? AND site = ?`).bind(id, site).first();
// Failure records of a site other than motethansen are keyed "<site>/<source slug>" (migration 0007).
const failKey = (site, slug) => (site === "motethansen" ? slug : `${site}/${slug}`);
const getImage = (env, id) => env.DB.prepare(`SELECT * FROM ${COLS.images} WHERE ${COLS.id} = ?`).bind(id).first();

async function listView(env, raw, site) {
  const n = raw === null ? 1 : parsePageParam(raw);
  if (n === null) return missing();
  const r = await listBotPosts(env.DB, { page: n, pageSize: ADMIN_PAGE_SIZE, site });
  if (n > 1 && !r.rows.length) return missing();
  const pager = computePager({ page: n, rows: r.hasOlder ? ADMIN_PAGE_SIZE + 1 : r.rows.length, pageSize: ADMIN_PAGE_SIZE });
  const href = p => (p === 1 ? BASE : `${BASE}?page=${p}`);
  const rows = r.rows.map(p => `<tr><td><a href="${BASE}/${esc(p.id)}">${esc(p.title)}</a></td><td>${esc(p.status)}</td>` +
    `<td>from molbot</td><td>${p.has_newer_source ? "newer from molbot" : ""}</td>` +
    `<td>${p.withdrawn ? "no longer listed by molbot" : ""}</td>` +
    `<td>${p.fail_count ? `<a href="${BASE}/${esc(p.id)}/failures">${p.fail_count} failure${p.fail_count === 1 ? "" : "s"}</a>` : ""}</td></tr>`).join("");
  const nav = [pager.hasNewer ? `<a href="${esc(href(pager.newerPage))}">Newer</a>` : "", pager.hasOlder ? `<a href="${esc(href(pager.olderPage))}">Older</a>` : ""].filter(Boolean).join(" ");
  return page(`<h1>Bot posts</h1>${r.rows.length
    ? `<table><thead><tr><th>Title</th><th>Status</th><th>Source</th><th>Update</th><th>Listing</th><th>Failures</th></tr></thead><tbody>${rows}</tbody></table>`
    : "<p>No bot posts yet.</p>"}${nav ? `<nav>${nav}</nav>` : ""}`);
}

async function failuresView(env, id, site) {
  const p = await getPost(env, id, site);
  if (!p) return missing();
  const f = await env.DB.prepare(`SELECT fail_count, last_checked_at FROM ${COLS.failures} WHERE ${COLS.srcSlug} = ?`).bind(failKey(site, p[COLS.srcSlug])).first();
  return page(`<h1>Failures: ${esc(p.title)}</h1>${f
    ? `<p>Molbot's post <code>${esc(p[COLS.srcSlug])}</code> failed to import ${f.fail_count} time${f.fail_count === 1 ? "" : "s"}; last tried ${esc(when(f.last_checked_at))}.</p>`
    : "<p>No failures are recorded for this post.</p>"}<p><a href="${BASE}/${esc(id)}">Back to the post</a></p>`);
}

async function imageView(env, id, src, site) {
  const img = (await getPost(env, id, site)) ? await getImage(env, id) : null;
  const key = img && (src ? img[COLS.srcImageKey] : img[COLS.imageKey]);
  // only keys under the bot prefix, read from the bound bucket, only for the signed-in owner
  if (!key || !String(key).startsWith(BOT_IMAGE_PREFIX)) return new Response("Not found", { status: 404, headers: HEADERS });
  const obj = await env.MEDIA.get(key);
  if (!obj) return new Response("Not found", { status: 404, headers: HEADERS });
  const type = String(obj.httpMetadata?.contentType || img.content_type || "image/png").toLowerCase();
  if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) return new Response("Not found", { status: 404, headers: HEADERS });
  return new Response(obj.body, { headers: { ...HEADERS, "Content-Type": type } });
}

async function editorView(env, id, site, { message = "", mine = null, status = 200, formVersion = null } = {}) {
  const p = await getPost(env, id, site);
  if (!p) return missing();
  const img = await getImage(env, id);
  const hidden = `<input type="hidden" name="version" value="${formVersion ?? p.version}">`;
  const form = (action, label, extra = "") => `<form method="post" action="${BASE}/${esc(id)}/${action}">${hidden}<button type="submit">${label}</button>${extra}</form>`;
  const newer = p[COLS.newer] || (img && img[COLS.newer]);
  const imgTag = (src, alt) => `<img src="${BASE}/${esc(id)}/image${src ? "?src=1" : ""}" alt="${esc(alt || "")}" class="bot-img">`;
  const compare = newer ? `<section><h2>Newer from molbot</h2>
    <p>Molbot's snapshot changed after you last chose. Your version is the form below.</p>
    <h3>Molbot's title</h3><p>${esc(p[COLS.srcTitle])}</p>
    <h3>Molbot's text</h3><div>${renderMarkdown(p[COLS.srcBody], { mode: "strict", imageUrlFor: () => null })}</div>
    ${img && img[COLS.srcImageKey] ? `<h3>Molbot's image</h3>${imgTag(true, p[COLS.srcImageAlt])}` : ""}
    ${img && img[COLS.imageKey] ? `<h3>Current image</h3>${imgTag(false, p[COLS.imageAlt])}` : ""}
    <div>${form("use-molbot", "Use molbot's version")} ${form("keep-mine", "Keep mine")}</div></section>` : "";
  // The preview shows what is stored (strict renderer, no inline images); the cover comes only from the admin image route.
  const preview = `<section><h2>Preview</h2>${img && img[COLS.imageKey] ? imgTag(false, p[COLS.imageAlt]) : ""}
    <div>${renderMarkdown(p[COLS.body], { mode: "strict", imageUrlFor: () => null })}</div></section>`;
  const notes = [
    p.withdrawn_at ? "<p>Molbot no longer lists this post. Publishing it again keeps it on the site until molbot lists it again.</p>" : "",
  ].join("");
  const lost = mine ? `<section><h2>Your unsaved text</h2><p>Copy what you need from here.</p><p><strong>${esc(mine.title)}</strong> (address: ${esc(mine.slug)})</p><pre>${esc(mine.body)}</pre></section>` : "";
  return page(`<h1>${esc(p[COLS.title])}</h1>
    ${message ? `<p class="msg" role="alert"><strong>${esc(message)}</strong></p>` : ""}${notes}
    <p><span class="chip ${p[COLS.status] === "published" ? "published" : ""}">${esc(p[COLS.status])}</span> · <a href="${BASE}/${esc(id)}/failures">Import failures</a></p>
    <form method="post" action="${BASE}/${esc(id)}/save">${hidden}
      <label for="title">Title</label><input id="title" name="title" value="${esc(mine ? mine.title : p[COLS.title])}" maxlength="200" required>
      <label for="slug">Address (slug)</label><input id="slug" name="slug" value="${esc(mine ? mine.slug : p[COLS.slug])}" maxlength="100" required>
      <label for="body">Text (Markdown)</label><textarea id="body" name="body" rows="24" required>${esc(mine ? mine.body : p[COLS.body])}</textarea>
      <button type="submit">Save</button>
      ${p[COLS.status] === "published" ? "" : `<button type="submit" formaction="${BASE}/${esc(id)}/publish">Save and publish</button>`}</form>
    ${p[COLS.status] === "published" ? `<div>${form("unpublish", "Unpublish")}</div><p>Unpublish takes the stored version down; it does not save edits typed above.</p>` : ""}
    ${preview}${compare}${lost}`, status);
}

async function write(request, env, id, action, now, site) {
  let f;
  try { f = await request.formData(); } catch { return page("<h1>Bad request</h1>", 400); }
  const text = k => (typeof f.get(k) === "string" ? f.get(k) : "");
  const version = Number(text("version"));
  const post = await getPost(env, id, site);
  if (!post) return missing();
  const back = () => new Response(null, { status: 303, headers: { Location: `${BASE}/${id}`, ...HEADERS } });
  const stale = (r, mine) => editorView(env, id, site, { message: r.message, mine, status: r.status, formVersion: version });

  if (action === "unpublish") {
    await setPublished(env.DB, { id, published: false }, now);
    return back();
  }
  if (!Number.isInteger(version) || version < 1) return page("<h1>Bad request</h1>", 400);

  if (action === "save" || action === "publish") {
    const mine = { title: text("title"), slug: text("slug"), body: text("body") };
    const v = validateBotPostSave(mine, { slug: post[COLS.slug] }, { reserved: RESERVED });
    if (!v.ok) return editorView(env, id, site, { message: v.errors.join(" "), mine, status: 400, formVersion: version });
    const r = await saveBotPost(env.DB, { id, version, title: mine.title.trim(), body: mine.body, slug: mine.slug, publish: action === "publish" }, now);
    return r.ok ? back() : stale(r, mine);
  }
  let r;
  if (action === "keep-mine") r = await keepMine(env.DB, { id, version }, now);
  else r = await useMolbotVersion(env.DB, env.MEDIA, { id, version }, now, (what, data) => console.error("[botblog]", what, data));
  return r.ok ? back() : stale(r, null);
}
