# Deploying motethansen.com

Owner-only steps. Agents do not apply Cloudflare changes, merge or deploy. There are no GitHub Actions in this repo (see `CLAUDE.md`).
Bot-blog specifics (secrets, schedule, first import) are in `docs/bot-blog-deploy.md`.

## What is deployed, and how

| Part | Cloudflare object | Today | Optional automatic deploy |
|---|---|---|---|
| Public site, `functions/` | Pages project `motethansen-site` (Direct Upload) | `bash deploy.sh` (`wrangler pages deploy public`) | a **new** Git-connected Pages project (section B) |
| Articles and bot blog | Worker `motethansen-articles` (D1, R2, KV, cron) | `bash deploy.sh` (`wrangler deploy`) | Workers Builds on the existing Worker (section A) |
| D1 schema | database `motethansen-articles` | `bash deploy.sh` (`wrangler d1 migrations apply ... --remote`) | **never automatic** (rule below) |

`bash deploy.sh` always works and stays the fallback. Run it from a clean `main`, with `MOTETHANSEN_CF_ACCOUNT_ID` set to the
Cloudflare account id for this site (the script stops at once without it).

## The rule that keeps automatic deploys safe: migrations first

Automatic deploys ship code within minutes of a merge. They do **not** apply D1 migrations. Code that reads a new column fails until the
migration has run. So, for any PR that adds a file to `workers/articles/migrations/`:

1. Keep the migration **additive** (new nullable columns or new tables; no DROP, no rename, no NOT NULL without a default).
2. Apply it **before** merging, from `workers/articles`:
   `wrangler d1 migrations apply motethansen-articles --remote`
3. Then merge. The new code finds the columns it needs. Old code keeps working because the change was additive.
4. Check after the deploy: `python3 scripts/smoke_botblog.py https://motethansen.com` and `https://motethansen.com/api/health`.

A PR without a migration can simply be merged.

## A. Worker: connect `motethansen-articles` to Git (do this first)

Dashboard: Workers & Pages, `motethansen-articles`, Settings, Builds, Connect.

1. Repository `motethansen/motethansen-site`, production branch `main`.
2. Root directory `workers/articles`.
3. Build command `npm ci` (or empty). Deploy command `npx wrangler deploy`.
4. Turn off builds for non-production branches, so a PR never deploys.

`keep_vars = true` in `workers/articles/wrangler.toml` keeps the variables set in the dashboard (`MOLBOT_S3_*`); secrets are not touched by a deploy.
Bindings, the cron trigger and the assets directory come from `wrangler.toml`.

## B. Pages site: a new Git-connected project

A Direct Upload Pages project cannot be switched to Git, so create a second project and move the domain.

1. Create a Pages project from Git: repo `motethansen/motethansen-site`, production branch `main`, framework None, build command empty,
   output directory `public`, root `/`. Use a different name, for example `motethansen-site-git`.
2. The root `wrangler.toml` carries the KV and `ARTICLES` service bindings. Compare Settings, Variables and secrets of the old project with the
   new one and add whatever is missing (values are not in this repo).
3. Test on the new project's `*.pages.dev` address: `/`, `/blog`, `/api/health`, `/admin`.
4. Move `motethansen.com` and `www.motethansen.com`: remove them from the old project, add them to the new one. Expect a short gap, so pick a
   quiet time. Rollback: add the domains back to the old project.
5. After a few days without problems, retire the old Direct Upload project and update the table above.

## After either section is done

- Merge a small docs PR and confirm the deployment appears in the dashboard and `scripts/smoke_botblog.py` passes.
- Keep `deploy.sh` for a manual deploy or a rollback.
- Roll back a bad deploy in the dashboard (Deployments, redeploy the previous one) or by reverting the PR and merging the revert. A migration is
  never rolled back automatically, which is another reason to keep them additive.
