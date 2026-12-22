-- Bot blog (docs/bot-blog.md sections 4, 5 and 8): a post that fails validation is recorded with its reason and retried only when its
-- content changes. Additive only: two nullable columns, no drops. bot_failures has no rows in production, so there is no backfill.
-- source_hash: hash of the failing source content; NULL for a transient failure (fetch or image error), which is always retried.
-- last_error: validator error codes and short messages, at most 500 characters, never post text.
ALTER TABLE bot_failures ADD COLUMN source_hash TEXT;
ALTER TABLE bot_failures ADD COLUMN last_error TEXT;
