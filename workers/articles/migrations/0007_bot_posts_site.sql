-- Bot blog on a second site (vizneo.com). Additive only: one new column and one new index; no table is rebuilt and no row is changed.
--   site: which site the post belongs to ('motethansen' or 'vizneo'). Every row that exists today is a motethansen.com post, so the
--         default keeps them exactly where they are, and the code that is deployed before this migration is applied keeps working.
-- Apply it BEFORE the code that reads `site` is deployed (deploy.sh does). The code that was deployed before it keeps working: it never names
-- `site`, so its inserts take the default. It is not safe to go back to that code once vizneo.com rows exist (it reads every row).
-- bot_posts.slug stays UNIQUE across both sites (it cannot be changed without rebuilding the table): a new post whose slug another id holds
-- is refused and recorded as slug_taken, whichever site holds it.
-- bot_failures is not changed: a failure record for a non-default site is keyed 'vizneo/<slug>' (a slug has no '/'), so it cannot meet a
-- motethansen.com record. The public list reads (site, first_published_at) for published posts.
ALTER TABLE bot_posts ADD COLUMN site TEXT NOT NULL DEFAULT 'motethansen';
CREATE INDEX IF NOT EXISTS bot_posts_site_published ON bot_posts (site, first_published_at DESC, molbot_id DESC) WHERE status = 'published';
