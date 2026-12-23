# Bot blog: owner deploy steps

Owner-only steps to take the bot blog live (design: `docs/bot-blog.md`). Run them in this order. Nothing here is run by an agent.

## Does `deploy.sh` apply the D1 migrations?

**Yes.** `deploy.sh` runs `wrangler d1 migrations apply <database> --remote` from `workers/articles` before `wrangler deploy`, so migration
`0004_bot_blog.sql` (and `0005`) go out with `bash deploy.sh`. Step 5 is therefore **not needed**.

## Schedule

- The cron triggers (every 6 hours, UTC: `17 */6 * * *` for motethansen.com and `47 */6 * * *` for vizneo.com) are declared in `workers/articles/wrangler.toml`; `bash deploy.sh` registers it through `wrangler deploy`.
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
7. **Smoke check.** Run the smoke script against the deployed site:

   ```
   python3 scripts/smoke_botblog.py <base-url>
   python3 scripts/smoke_botblog.py <base-url> --vizneo-url <vizneo-url>
   ```

   It covers `/blog`, a 404 slug, vizneo `/blog` and `/writing`. The script is read-only (GET requests only) and needs no secrets. It asserts
   both the status and the content-type of each response, because Pages answers unknown paths with `200 text/html`. It does not follow
   redirects. It exits non-zero on any mismatch.
8. **Publish the first post.** Wait for the first import (up to about 6 hours), sign in to `/admin`, open the draft, review it, and press
   Publish. Then re-run the `/blog` and `/blog/<slug>` checks: `/blog/<slug>` should now be 200 `text/html`.

## vizneo.com (VZ-026): extra owner steps

Do these in order, after the steps above have been done for motethansen.com once (the secrets, variables and R2 checks are shared).

1. **Make sure molbot publishes a feed for vizneo.com** under its own prefix, `molbot/exports/sites/vizneo.com/` (`index.json`, `posts/`, `images/`),
   with posts that carry no `site` field or `"site": "vizneo.com"`. Until it exists the 47-minute run logs "listing not complete" and changes nothing.
2. **Widen the read-only object-store key** (or make a second one) so it can also read that prefix and nothing else. If you make a second key, the Worker
   needs a code change to use it: the Worker reads one set of `MOLBOT_S3_*` names today.
3. **Merge, then deploy in this order:** the articles service first (`bash deploy.sh`; it applies migration `0007_bot_posts_site.sql`, an added column and
   an index, no row changes, and registers the second cron), then the vizneo.com site (VZ-026 in the vizneowebsite repo, which forwards `/blog`).
   - The two deploys are minutes apart on purpose: until the second one the new Blog link on vizneo.com's `/writing` pages leads to a plain 404.
   - `deploy.sh` applies the migration first and stops if it fails (`set -e`). Never deploy the Worker alone to a database without migration 0007:
     every blog query on both sites reads `site`.
   - **Do not roll the articles Worker back to a version from before this change once vizneo.com has posts.** The old code does not look at `site`:
     it would show vizneo.com's published posts on motethansen.com, and its importer would treat them as missing from motethansen.com's feed and
     unpublish them after three runs. If a rollback is ever needed, unpublish the vizneo posts in `/admin` first (or disable the vizneo cron).
4. **Smoke check:** `python3 scripts/smoke_botblog.py <base-url> --vizneo-url <vizneo-url>` now expects vizneo.com's `/blog` to be
   200 HTML with the words "Written by AI", and an unknown `/blog/<slug>` to be 404.
5. **Tell molbot** its publish check must follow redirects and look for `Written by AI` on the vizneo blog address of the post (`<vizneo-url>/blog/<slug>`) (section 12).
6. **Publish the first post** from the vizneo site's `/admin/` (Bot posts), the same way as step 8 below.
