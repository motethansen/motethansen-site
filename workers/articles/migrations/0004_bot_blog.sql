-- Bot blog (docs/bot-blog.md section 4). Adds three tables beside `articles`, which is not touched.
-- Times are INTEGER epoch values in the same unit as `articles`.
--
-- Redirects have no table of their own: /blog/<x> 301s to the published post whose src_slug is x. src_slug is not
-- unique, because molbot may give a slug to a new id.
-- A source slug equal to a live slug is NOT prevented by this schema; the application code enforces the rules:
-- a post's own slug always wins over a redirect, and an owner-chosen slug equal to the src_slug of another post
-- that has been published is refused with 409.

-- One row per molbot post: src_* is molbot's snapshot (written by ingest only), the rest of the text is the owner's.
CREATE TABLE IF NOT EXISTS bot_posts (
  molbot_id          TEXT PRIMARY KEY,
  src_schema_version INTEGER NOT NULL,
  src_slug           TEXT NOT NULL,
  src_title          TEXT NOT NULL,
  src_summary        TEXT NOT NULL,
  src_excerpt        TEXT NOT NULL,
  src_body_md        TEXT NOT NULL,
  src_citations      TEXT NOT NULL,            -- JSON array
  src_ai_label       TEXT NOT NULL,
  src_disclaimer     TEXT NOT NULL,
  src_author_label   TEXT NOT NULL,
  src_image_path     TEXT,
  src_image_alt      TEXT,
  src_word_count     INTEGER NOT NULL,
  src_approved_at    TEXT,                     -- NULL for a draft that has no approved_at
  slug               TEXT NOT NULL UNIQUE,
  title              TEXT NOT NULL,
  summary            TEXT NOT NULL,
  excerpt            TEXT NOT NULL,
  body_md            TEXT NOT NULL,
  citations          TEXT NOT NULL,            -- JSON array
  image_alt          TEXT,
  status             TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished')),
  owner_edited_at    INTEGER,
  source_hash        TEXT NOT NULL,
  version            INTEGER NOT NULL DEFAULT 1, -- owner writes are conditional on it
  has_newer_source   INTEGER NOT NULL DEFAULT 0,
  missing_runs       INTEGER NOT NULL DEFAULT 0,
  withdrawn_at       INTEGER,
  first_published_at INTEGER,
  published_at       INTEGER,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  last_checked_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_posts_published ON bot_posts (first_published_at DESC, molbot_id DESC) WHERE status = 'published';
CREATE INDEX IF NOT EXISTS bot_posts_created ON bot_posts (created_at DESC, molbot_id DESC);
CREATE INDEX IF NOT EXISTS bot_posts_src_slug ON bot_posts (src_slug);

-- R2 keys only, no image bytes. The CHECKs keep both keys under bot-images/, out of reach of the /media route.
CREATE TABLE IF NOT EXISTS bot_images (
  molbot_id        TEXT PRIMARY KEY REFERENCES bot_posts (molbot_id),
  src_path         TEXT NOT NULL,
  src_key          TEXT CHECK (src_key GLOB 'bot-images/*'), -- molbot's latest image; NULL when skipped or removed
  src_bytes        INTEGER NOT NULL,
  src_sha256       TEXT,
  key              TEXT CHECK (key GLOB 'bot-images/*'),     -- the image the post shows
  content_type     TEXT NOT NULL DEFAULT 'image/png',
  status           TEXT NOT NULL CHECK (status IN ('draft', 'published', 'unpublished')), -- follows the post
  has_newer_source INTEGER NOT NULL DEFAULT 0,
  skip_reason      TEXT,
  created_at       INTEGER NOT NULL,
  updated_at       INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS bot_images_key ON bot_images (key);

-- Index slugs whose post failed to fetch or validate; a successful read deletes the record.
CREATE TABLE IF NOT EXISTS bot_failures (
  src_slug        TEXT PRIMARY KEY,
  fail_count      INTEGER NOT NULL,
  last_checked_at INTEGER NOT NULL
);
