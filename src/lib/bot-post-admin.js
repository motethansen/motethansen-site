// Owner actions on bot posts (docs/bot-blog.md sections 4, 5, 7, 8, 10). Dependency-free; D1 and R2 are injected.
// Every write except unpublish is conditional on `version` in the statement itself; a stale version is a 409 and writes nothing.

// The table and column names in one place. The real schema is workers/articles/migrations/0004_bot_blog.sql.
export const COLS = {
  posts: "bot_posts",
  images: "bot_images",
  failures: "bot_failures",
  id: "molbot_id",
  slug: "slug",
  srcSlug: "src_slug",
  title: "title",
  body: "body_md",
  summary: "summary",
  excerpt: "excerpt",
  citations: "citations",
  imageAlt: "image_alt",
  srcTitle: "src_title",
  srcSummary: "src_summary",
  srcExcerpt: "src_excerpt",
  srcBody: "src_body_md",
  srcCitations: "src_citations",
  srcImagePath: "src_image_path",
  srcImageAlt: "src_image_alt",
  version: "version",
  status: "status",
  newer: "has_newer_source",
  editedAt: "owner_edited_at",
  createdAt: "created_at",
  updatedAt: "updated_at",
  firstPublishedAt: "first_published_at",
  publishedAt: "published_at",
  imageKey: "key", // bot_images.key: the image the post shows
  srcImageKey: "src_key", // bot_images.src_key: molbot's latest image
};
const C = COLS;

// Must be aligned with the bot-post slug rule in docs/bot-blog.md (section 4, "Titles and slugs": 3 to 100 characters).
export const BOT_SLUG_RULE = { min: 3, max: 100, pattern: /^[a-z0-9]+(?:-[a-z0-9]+)*$/ };
export const BOT_TITLE_MAX = 200;
export const BOT_IMAGE_PREFIX = "bot-images/";
export const ADMIN_PAGE_SIZE = 20;

export const STALE_MESSAGE = "This post changed since you opened it. Reload to see the current version.";
const stale = () => ({ ok: false, status: 409, message: STALE_MESSAGE });
const conflict = message => ({ ok: false, status: 409, message });

export function validateBotSlug(slug, { reserved = [] } = {}) {
  const s = String(slug ?? "");
  const { min, max, pattern } = BOT_SLUG_RULE;
  if (s.length < min || s.length > max || !pattern.test(s)) {
    return { ok: false, errors: [`The address (slug) must be ${min}-${max} characters: lowercase letters, numbers and single dashes.`] };
  }
  if (reserved.includes(s)) return { ok: false, errors: [`"${s}" is reserved; choose another address.`] };
  return { ok: true };
}

// Not the article validator. An unchanged slug is not checked, so a stored short or reserved slug still saves.
export function validateBotPostSave({ title, body, slug } = {}, current = {}, { reserved = [] } = {}) {
  const errors = [];
  const t = String(title ?? "").trim();
  if (!t) errors.push("A title is required.");
  else if (t.length > BOT_TITLE_MAX) errors.push(`The title is limited to ${BOT_TITLE_MAX} characters.`);
  if (!String(body ?? "").trim()) errors.push("The body is required.");
  if (slug !== undefined && slug !== null && slug !== current.slug) {
    const v = validateBotSlug(slug, { reserved });
    if (!v.ok) errors.push(...v.errors);
  }
  return errors.length ? { ok: false, errors } : { ok: true };
}

const isConstraint = e => /UNIQUE|constraint/i.test(String(e && e.message));

// One D1 batch (a transaction) when the client has it; the statements are ordered so a stale version changes nothing.
async function runAll(db, stmts) {
  if (stmts.length === 1) return [await stmts[0].run()];
  if (typeof db.batch === "function") return db.batch(stmts);
  const out = [];
  for (const s of stmts) out.push(await s.run());
  return out;
}

// The image row is written first, guarded by the post's version, because the post statement bumps it.
const imageGuard = `${C.id} = ? AND EXISTS (SELECT 1 FROM ${C.posts} WHERE ${C.id} = ? AND ${C.version} = ?)`;

// With `publish: true` the save and the status change are one conditional write: the post UPDATE (and the image status
// UPDATE before it) carry `version = ?`, so a stale version saves nothing and publishes nothing. The version goes up once.
// has_newer_source is left as it is.
export async function saveBotPost(db, { id, version, title, body, slug, publish = false }, now) {
  const row = await db.prepare(`SELECT ${C.slug} AS slug FROM ${C.posts} WHERE ${C.id} = ?`).bind(id).first();
  const newSlug = slug === undefined || slug === null ? row?.slug : slug;
  if (row && newSlug !== row.slug) {
    const taken = await db.prepare(`SELECT 1 AS x FROM ${C.posts} WHERE ${C.slug} = ? AND ${C.id} <> ?`).bind(newSlug, id).first();
    if (taken) return conflict("This address is already used by another post.");
    // would take over the redirect of another post that has been published
    const redirect = await db.prepare(
      `SELECT 1 AS x FROM ${C.posts} WHERE ${C.srcSlug} = ? AND ${C.id} <> ? AND ${C.firstPublishedAt} IS NOT NULL`).bind(newSlug, id).first();
    if (redirect) return conflict("This address is the source address of another published post. Choose another.");
  }
  const pubSql = publish ? `, ${C.status} = 'published', ${C.firstPublishedAt} = COALESCE(${C.firstPublishedAt}, ?), ${C.publishedAt} = ?` : "";
  const sql = `UPDATE ${C.posts} SET
      ${C.editedAt} = CASE WHEN ${C.title} <> ? OR ${C.body} <> ? OR ${C.slug} <> ? THEN ? ELSE ${C.editedAt} END,
      ${C.title} = ?, ${C.body} = ?, ${C.slug} = ?${pubSql},
      ${C.version} = ${C.version} + 1, ${C.updatedAt} = ?
    WHERE ${C.id} = ? AND ${C.version} = ?`;
  const args = [title, body, newSlug, now, title, body, newSlug, ...(publish ? [now, now] : []), now, id, version];
  let res;
  try {
    if (publish) {
      const rs = await runAll(db, [
        db.prepare(`UPDATE ${C.images} SET ${C.status} = 'published', ${C.updatedAt} = ? WHERE ${imageGuard}`).bind(now, id, id, version),
        db.prepare(sql).bind(...args),
      ]);
      res = rs[1];
    } else {
      res = await db.prepare(sql).bind(...args).run();
    }
  } catch (e) {
    if (isConstraint(e)) return conflict("This address is already used by another post.");
    throw e;
  }
  if (res.meta.changes === 0) return stale();
  return { ok: true, version: version + 1 };
}

// Publishing leaves the owner fields and has_newer_source alone: it publishes the stored version. Unpublish is not
// version-checked, so a takedown is never refused.
export async function setPublished(db, { id, version, published }, now) {
  const imgStatus = published ? "published" : "unpublished";
  if (!published) {
    const stmts = [
      db.prepare(`UPDATE ${C.images} SET ${C.status} = 'unpublished', ${C.updatedAt} = ? WHERE ${C.id} = ? AND EXISTS
        (SELECT 1 FROM ${C.posts} WHERE ${C.id} = ? AND ${C.status} = 'published')`).bind(now, id, id),
      db.prepare(`UPDATE ${C.posts} SET ${C.status} = 'unpublished', ${C.version} = ${C.version} + 1, ${C.updatedAt} = ?
        WHERE ${C.id} = ? AND ${C.status} = 'published'`).bind(now, id),
    ];
    const rs = await runAll(db, stmts);
    return { ok: true, changed: rs[1].meta.changes > 0 };
  }
  const stmts = [
    db.prepare(`UPDATE ${C.images} SET ${C.status} = ?, ${C.updatedAt} = ? WHERE ${imageGuard}`).bind(imgStatus, now, id, id, version),
    db.prepare(`UPDATE ${C.posts} SET ${C.status} = 'published', ${C.firstPublishedAt} = COALESCE(${C.firstPublishedAt}, ?),
      ${C.publishedAt} = ?, ${C.version} = ${C.version} + 1, ${C.updatedAt} = ? WHERE ${C.id} = ? AND ${C.version} = ?`)
      .bind(now, now, now, id, version),
  ];
  const rs = await runAll(db, stmts);
  if (rs[1].meta.changes === 0) return stale();
  return { ok: true, version: version + 1 };
}

// Clears the newer flag on both tables; changes no text and no image.
export async function keepMine(db, { id, version }, now) {
  const stmts = [
    db.prepare(`UPDATE ${C.images} SET ${C.newer} = 0, ${C.updatedAt} = ? WHERE ${imageGuard}`).bind(now, id, id, version),
    db.prepare(`UPDATE ${C.posts} SET ${C.newer} = 0, ${C.version} = ${C.version} + 1, ${C.updatedAt} = ? WHERE ${C.id} = ? AND ${C.version} = ?`)
      .bind(now, id, version),
  ];
  const rs = await runAll(db, stmts);
  if (rs[1].meta.changes === 0) return stale();
  return { ok: true, version: version + 1 };
}

// Copies the snapshot to the owner fields (section 4) and its image (section 8), in one batch; keeps address, status
// and owner_edited_at. The old object is deleted only after the write applied.
export async function useMolbotVersion(db, bucket, { id, version }, now, log = () => {}) {
  const post = await db.prepare(`SELECT ${C.srcImagePath} AS src_image_path, ${C.srcImageAlt} AS src_image_alt, ${C.version} AS version
    FROM ${C.posts} WHERE ${C.id} = ?`).bind(id).first();
  if (!post || post.version !== version) return stale();
  const img = await db.prepare(`SELECT ${C.imageKey} AS key, ${C.srcImageKey} AS src_key FROM ${C.images} WHERE ${C.id} = ?`).bind(id).first();
  const oldKey = img ? img.key : null;

  let newKey = oldKey; // the image outcome: removed, new stored image, or skipped (served image stays)
  let altSql = "";
  if (post.src_image_path === null || post.src_image_path === undefined) { newKey = null; altSql = `, ${C.imageAlt} = NULL`; }
  else if (img && img.src_key) { newKey = img.src_key; altSql = `, ${C.imageAlt} = ${C.srcImageAlt}`; }

  const stmts = [];
  if (img) {
    stmts.push(db.prepare(`UPDATE ${C.images} SET ${C.imageKey} = ?, ${C.newer} = 0, ${C.updatedAt} = ? WHERE ${imageGuard}`)
      .bind(newKey, now, id, id, version));
  }
  stmts.push(db.prepare(`UPDATE ${C.posts} SET ${C.title} = ${C.srcTitle}, ${C.summary} = ${C.srcSummary}, ${C.excerpt} = ${C.srcExcerpt},
      ${C.body} = ${C.srcBody}, ${C.citations} = ${C.srcCitations}${altSql}, ${C.newer} = 0,
      ${C.version} = ${C.version} + 1, ${C.updatedAt} = ? WHERE ${C.id} = ? AND ${C.version} = ?`).bind(now, id, version));
  const rs = await runAll(db, stmts);
  if (rs[rs.length - 1].meta.changes === 0) return stale(); // R2 untouched

  if (oldKey && oldKey !== newKey && oldKey.startsWith(BOT_IMAGE_PREFIX) && oldKey !== img.src_key) {
    try {
      await bucket.delete(oldKey);
    } catch (e) {
      log("r2-delete-failed", { key: oldKey, id }); // orphan left: no route serves it
    }
  }
  return { ok: true, version: version + 1 };
}

// Admin list: 20 per page, newest first, one extra row says whether an older page exists (no COUNT, section 10).
export async function listBotPosts(db, { page = 1, pageSize = ADMIN_PAGE_SIZE } = {}) {
  const p = Math.max(1, Math.floor(Number(page)) || 1);
  const size = Math.max(1, Math.floor(Number(pageSize)) || ADMIN_PAGE_SIZE);
  const { results } = await db.prepare(`SELECT p.${C.id} AS id, p.${C.slug} AS slug, p.${C.title} AS title, p.${C.status} AS status,
      p.${C.newer} AS has_newer_source, (p.withdrawn_at IS NOT NULL) AS withdrawn,
      COALESCE((SELECT f.fail_count FROM ${C.failures} f WHERE f.${C.srcSlug} = p.${C.srcSlug}), 0) AS fail_count
    FROM ${C.posts} p ORDER BY p.${C.createdAt} DESC, p.${C.id} DESC LIMIT ? OFFSET ?`).bind(size + 1, (p - 1) * size).all();
  return { rows: results.slice(0, size), page: p, pageSize: size, hasOlder: results.length > size, hasNewer: p > 1 };
}
