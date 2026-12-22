# Bot blog: owner deploy steps

Owner-only steps to take the bot blog live (design: `docs/bot-blog.md`). Run them in this order. Nothing here is run by an agent.

## Does `deploy.sh` apply the D1 migrations?

**Yes.** `deploy.sh` runs `wrangler d1 migrations apply <database> --remote` from `workers/articles` before `wrangler deploy`, so migration
`0004_bot_blog.sql` (and `0005`) go out with `bash deploy.sh`. Step 5 is therefore **not needed**.

## Schedule

- The cron trigger (every 6 hours, `17 */6 * * *` UTC) is declared in `workers/articles/wrangler.toml`; `bash deploy.sh` registers it through `wrangler deploy`.
- The first import runs within about 6 hours of the deploy. Drafts then appear in `/admin`. **Nothing is public until you publish it.**

## Steps

1. **Confirm the R2 bucket is private** (before the first deploy that serves images). In the Cloudflare dashboard open R2, then the media
   bucket, then **Settings**. Under *Public access*, the *R2.dev subdomain* must say **Disabled** (no `r2.dev` URL), and *Custom Domains*
   must list **none**. Bot images are served only through the Worker.
2. **Create the read-only Wasabi access key.** In the Wasabi console create a policy that allows read-only access (list and get) limited to the
   site's feed prefix, attach it to a dedicated user, and create an access key for that user. Keep the key out of the repository.
3. **Add the secrets and variables in Cloudflare** on the articles Worker (dashboard: Workers, the articles Worker, Settings, Variables and
   Secrets; or `wrangler secret put <NAME>` from `workers/articles`). The Worker reads these names (`ENV_NAMES` in `src/botblog/feed.js`, and
   `docs/bot-blog.md` section 9). If any is missing or empty, ingest does nothing.
   - Secrets: `MOLBOT_S3_ACCESS_KEY_ID`, `MOLBOT_S3_SECRET_ACCESS_KEY`
   - Variables: `MOLBOT_S3_ENDPOINT`, `MOLBOT_S3_REGION`, `MOLBOT_S3_BUCKET`

   Admin sign-in (`ADMIN_USER`, `ADMIN_PASSWORD`, `ADMIN_SESSION_SECRET`) is already set for the existing `/admin`. Other bindings
   (`DB`, `MEDIA`, `SITE_KV`) come from `wrangler.toml`.
   The repository check covers the molbot feed side only: no value for any `MOLBOT_S3_*` name, Wasabi hostname or key may be tracked. The site's
   own media bucket binding (`MEDIA`) in `wrangler.toml` is pre-existing and by design.
4. **Merge the PR.** Owner only.
5. **D1 migration: skip.** `deploy.sh` applies it (see above). Do not run a separate remote migration unless `deploy.sh` is changed.
6. **Deploy** from `main`:

   ```
   bash deploy.sh
   ```
7. **Check with curl.** Check the status **and** the content-type; Pages answers unknown paths with `200 text/html`, so a 200 alone proves nothing.

   ```
   curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' https://<site-host>/blog
   curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' https://<site-host>/blog/<known-bad-slug>
   curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' https://<site-host>/blog/<draft-slug>
   curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' https://<vizneo-host>/blog
   curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' https://<site-host>/writing
   curl -sS -o /dev/null -w '%{http_code} %{content_type}\n' https://<vizneo-host>/writing
   ```

   | Request | Expected status | Expected content-type |
   |---|---|---|
   | `/blog` index | 200 | `text/html` (says so if nothing is published yet) |
   | `/blog/<known-bad-slug>` (never existed) | 404 | `text/html` (the blog's own 404 page) |
   | `/blog/<draft-slug>` (a draft or unpublished post) | 404 | `text/html` |
   | `<vizneo-host>/blog` | unchanged from before; per `docs/bot-blog.md` section 1 the blog is served on the main site host only, so any other host gets the same 404 as an unknown path | same as an unknown path on that host |
   | `/writing` | 200 (unchanged) | `text/html` |
   | `<vizneo-host>/writing` | 200 (unchanged) | `text/html` |

   Compare the vizneo result with an unknown path on the same host (`/<nothing-here>`): they must be identical.
8. **Publish the first post.** Wait for the first import (up to about 6 hours), sign in to `/admin`, open the draft, review it, and press
   Publish. Then re-run the `/blog` and `/blog/<slug>` checks: `/blog/<slug>` should now be 200 `text/html`.
