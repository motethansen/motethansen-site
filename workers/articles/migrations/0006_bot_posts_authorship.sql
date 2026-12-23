-- Bot blog, post.v2 (docs/bot-blog.md section 3): who wrote a post and, optionally, a line saying molbot edited it.
-- Additive only: three nullable columns, no drops, no backfill. NULL means a post.v1 bot post (shown as before).
--   src_authorship_kind: 'bot' or 'owner'.   src_author_name: the owner's name for an owner post.
--   src_editor_label:    optional short text such as 'Edited by molbot, an AI editor'; shown on owner posts only.
ALTER TABLE bot_posts ADD COLUMN src_authorship_kind TEXT;
ALTER TABLE bot_posts ADD COLUMN src_author_name TEXT;
ALTER TABLE bot_posts ADD COLUMN src_editor_label TEXT;
