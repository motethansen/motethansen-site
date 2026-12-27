# Bot blog: design

Status: implemented (stories S-1 to S-8). Deployment steps: `docs/bot-blog-deploy.md`.

## 1. Purpose and scope

A blog of posts drafted by molbot (an AI bot), reviewed and published by the site owner, on **motethansen.com and vizneo.com** (section 14: vizneo.com was added by VZ-026; everything below applies to both unless it says otherwise).

Deploying: see `docs/bot-blog-deploy.md` (owner steps, in order).

The format is **one weekly digest post**, so expect about 52 new posts a year: 100 after about two years, 1000 after about nineteen. The design is
still required to work at 1000 or more (section 11), for example if the frequency rises or older posts are loaded.

The articles Worker serves both motethansen.com and vizneo.com and tells them apart by request host. Bot-post pages, lists and images are
served only for the hosts named in `BLOG_HOSTS` (`index.js`); any other host gets a 404. The check must name the host explicitly: the existing
`siteOf` helper falls back to `motethansen` for every host it does not recognise.

Pages are `/blog` and `/blog/<slug>` (lists: section 10), with a real 404 for unknown slugs.

Pages serves the home page with 200 for unknown paths, so a new Pages function, `functions/blog/[[path]].js`, forwards `/blog` and everything
under it to the Worker and returns its own 404 page, as `functions/writing/[[path]].js` does. It must pass the Worker's redirects (section 4) to
the visitor unfollowed (check this at implementation). `/admin` and `/api/admin/*` are already forwarded; the bot-post admin endpoints are also
motethansen.com only.

Reused from the Worker: `renderMarkdown`, the page shell and `esc`, the admin session and same-origin checks, the article title and slug rules
(`validateArticle`), the PNG signature check in `media.js` and the `MEDIA` R2 binding.

## 2. Feed key layout

Derived from molbot's `docs/examples/site-feed` and `docs/publishing-contract.md`. `<bucket>` is a concept, not a real name.
Prefix: `<bucket>/molbot/exports/sites/motethansen.com/`

| Object | Key under the prefix | Content |
|---|---|---|
| Listing | `index.json` | `post-index.v1`: every post that must be on the site, newest first |
| Post | `posts/<slug>.json` | `post.v1` |
| Image | the post's `image.path` (`images/<name>.png`) | PNG, 1200x630, at most 300 KB per the feed contract |

Each `index.json` entry has `slug`, `title` and `approved_at`; `approved_at` is optional for drafts (section 3). It carries no `id`, hash or size.

### Worked example: one post

Key: `molbot/exports/sites/motethansen.com/posts/example-post.json` (shortened, illustrative values)

```json
{
  "schema_version": 1,
  "id": "example-1",
  "slug": "example-post",
  "title": "An example post",
  "summary": "One or two sentences, at most 300 characters.",
  "excerpt": "The opening paragraph.",
  "body_markdown": "The full text, with numbered references [1].",
  "citations": [{ "n": 1, "url": "https://example.com/source", "title": "Source title" }],
  "ai_label": "Written by AI",
  "disclaimer": "Context, not investment advice.",
  "author_label": "Mo, molbot's AI writer",
  "image": { "path": "images/example-post.png", "alt": "What the picture shows" },
  "word_count": 800,
  "approved_at": "2026-01-01T00:00:00Z"
}
```

### Worked example: one image

Key: `molbot/exports/sites/motethansen.com/images/example-post.png`

Shape: a PNG file, 1200x630. Its only metadata is the post's `image.path` and `image.alt` (1 to 125 characters). Width, height, size and
content type are not in the JSON, so ingest checks the PNG signature and the size itself. `image` may be `null`.

## 3. Contract

| Contract | Used for | Version field | sha256 of molbot's schema file |
|---|---|---|---|
| `post.v1` | Each post | `schema_version` = 1 | `0eb68370e33dc2fc3a44bdc3d07e450ee25ff8f9cd3474fe47a0cc3e481496b1` (`docs/schemas/post.v1.json`) |
| `post.v2` | Each post | `schema_version` = 2 | molbot's `docs/post-contract.md` (post.v1 plus `authorship`; see "post.v2" below) |
| `post-index.v1` | `index.json` | `schema_version` = 1 | `55227ccb06fb0f80580bb5feb84f46c68eafe25c5d199ad4d0114f60fa43b8ef` (`docs/schemas/post-index.v1.json`) |

### post.v2 (author and editor)

The importer accepts `schema_version` 1 and 2 (any other value is `INVALID_CONST`). A v2 post is a v1 post plus an `authorship` object:

| Field | Rule |
|---|---|
| `authorship.kind` | `"bot"` or `"owner"` (required) |
| `authorship.name` | non-empty string, at most 80 characters (required) |
| `authorship.editor_label` | **optional**, a string of 1 to 120 characters, or null. Meant for owner posts that molbot edited, for example "Edited by molbot, an AI editor". |
| `ai_label` | required for `bot`; for `owner` it must be absent or null (`BAD_AUTHORSHIP` otherwise) |

A missing or malformed `authorship` on a v2 post fails the post (`BAD_AUTHORSHIP`). v1 posts are unchanged, and an `authorship` object on a v1 post is an
unknown field and is dropped. The three values are stored in `src_authorship_kind`, `src_author_name` and `src_editor_label` (migration 0006, NULL for v1
posts). They are only added to the source hash for v2 posts, so existing v1 hashes do not change.

Rendering rule, on the post page (every field escaped):

- `kind` bot (or any v1 post): the "Written by AI" chip and "molbot, an AI writer" (section 7), as before. Exception: on motethansen.com post pages, a post signed by Molly, Tilda or Chef Nova shows that character's roster label as plain text in place of "molbot, an AI writer" (the rule is in section 15).
- `kind` owner: the post's `author_label` (for example "Written by Test Owner") and **no AI chip**; when `editor_label` is present, a second quiet chip with it.
  The disclaimer shown is the post's own `disclaimer`, not the bot wording.

The site's validation differs from the pinned schemas in the ways below and no others. The contracts themselves are not changed.

Looser than the schemas (two relaxations):

1. **`approved_at` is optional for drafts**, both in each post (`post.v1`) and in each `index.json` entry (`post-index.v1`). An `approved_at` that
   is present must still satisfy the schema. This is the only relaxation of a required field.
2. **Unknown fields are accepted and dropped**, as rule 6 of the publishing contract requires. Both pinned schemas set `additionalProperties: false`,
   so the validator does not apply it, at any level: the post, each citation, `image`, the listing and each entry. A dropped field is not
   stored and does not count as a change.

Stricter than the schemas (each makes a failed post, except that a bad date in the listing fails the listing):

3. A post file over **256 KiB**, measured on the bytes actually downloaded (reading stops at the cap; the error is `too_large`). `index.json` has no limit in the note: it is capped at **2 MiB**, also on downloaded bytes (`MAX_INDEX_BYTES` in `src/botblog/feed.js`).
4. A `body_markdown` over 200,000 characters (the existing article limit). The schema sets no maximum, and a row holds two copies of the body.
5. A post whose `slug` differs from the index slug it was read under.
6. `format: date-time` is checked (by default the schema dialect treats `format` as a note only).

A post that fails validation is skipped with a warning. It does not count as withdrawn. The image file is checked separately (section 8); a bad
image does not fail the post.

- All feed text is untrusted: render Markdown with raw HTML off, allow only HTTPS links, escape everything else.

## 4. Data model

Three new D1 tables, added by a new migration. They are separate from `articles`, so `/writing`, its RSS and its JSON cannot pick up bot posts.
The migration only adds; it changes no existing table. Times are `INTEGER` epoch values in the same unit as `articles`.

### `bot_posts`

| Group | Column | Type |
|---|---|---|
| (a) Source snapshot | `molbot_id` | TEXT PRIMARY KEY |
| (a) | `src_schema_version` | INTEGER NOT NULL |
| (a) | `src_slug` | TEXT NOT NULL |
| (a) | `src_title`, `src_summary`, `src_excerpt`, `src_body_md` | TEXT NOT NULL |
| (a) | `src_citations` | TEXT NOT NULL (JSON array) |
| (a) | `src_ai_label`, `src_disclaimer`, `src_author_label` | TEXT NOT NULL (`src_ai_label` is '' for a v2 owner post) |
| (a) | `src_authorship_kind`, `src_author_name`, `src_editor_label` | TEXT NULL (post.v2 only; NULL for v1) |
| (a) | `src_image_path`, `src_image_alt` | TEXT NULL |
| (a) | `src_word_count` | INTEGER NOT NULL |
| (a) | `src_approved_at` | TEXT NULL (NULL for a draft that has no `approved_at`) |
| (b) Owner-editable | `slug` | TEXT NOT NULL UNIQUE |
| (b) | `title`, `summary`, `excerpt`, `body_md` | TEXT NOT NULL |
| (b) | `citations` | TEXT NOT NULL (JSON array) |
| (b) | `image_alt` | TEXT NULL |
| (c) Bookkeeping | `status` | TEXT NOT NULL DEFAULT 'draft', CHECK IN ('draft','published','unpublished') |
| (c) | `owner_edited_at` | INTEGER NULL |
| (c) | `source_hash` | TEXT NOT NULL (sha256 of the post's known fields and the image outcome, section 5) |
| (c) | `version` | INTEGER NOT NULL DEFAULT 1 (stale-write check, below) |
| (c) | `has_newer_source` | INTEGER NOT NULL DEFAULT 0 |
| (c) | `missing_runs` | INTEGER NOT NULL DEFAULT 0 |
| (c) | `withdrawn_at`, `first_published_at`, `published_at` | INTEGER NULL |
| (c) | `created_at`, `updated_at`, `last_checked_at` | INTEGER NOT NULL |

"Source snapshot" columns are written by ingest only and never edited by the owner.

### `bot_images`

| Group | Column | Type |
|---|---|---|
| Key | `molbot_id` | TEXT PRIMARY KEY, references `bot_posts` |
| (a) Source snapshot | `src_path` | TEXT NOT NULL |
| (a) | `src_key` | TEXT NULL (R2 key of molbot's latest image; NULL when skipped or removed) |
| (a) | `src_bytes` | INTEGER NOT NULL |
| (a) | `src_sha256` | TEXT NULL |
| (b) Owner-editable (served) | `key` | TEXT NULL (R2 key of the image the post shows) |
| (b) | `content_type` | TEXT NOT NULL DEFAULT 'image/png' |
| (c) Bookkeeping | `status` | TEXT NOT NULL, CHECK IN ('draft','published','unpublished'), follows the post |
| (c) | `has_newer_source` | INTEGER NOT NULL DEFAULT 0 |
| (c) | `skip_reason` | TEXT NULL |
| (c) | `created_at`, `updated_at` | INTEGER NOT NULL |

The snapshot key and the served key are separate so that a new image from molbot cannot change a published page; only the owner copies
`src_key` to `key` ("Use molbot's version", below). The image bytes are in R2 (section 8). Whether a post is edited or published is read from its
`bot_posts` row, not from this table.

### `bot_failures`

| Column | Type |
|---|---|
| `src_slug` | TEXT PRIMARY KEY |
| `fail_count` | INTEGER NOT NULL (failed attempts since the last success) |
| `last_checked_at` | INTEGER NOT NULL (time of the latest failed attempt, or of the latest run that skipped it unchanged) |
| `source_hash` | TEXT, nullable (added by migration 0005): hash of the failing source content, computed like a post's; NULL for a transient failure |
| `last_error` | TEXT, nullable (added by migration 0005): validator error codes and short messages, at most 500 characters, never post text |

One record per index slug whose post failed to fetch or validate, whether or not a `bot_posts` row holds that slug. A successful read of the
slug deletes it. It orders the queue (section 9), shows the owner what is failing and why, and stops an unchanged invalid post from being
tried again (section 5).

### Indexes

| Index | Used by |
|---|---|
| `bot_posts (first_published_at DESC, molbot_id DESC) WHERE status = 'published'` | Public list pages (section 10) |
| `bot_posts (created_at DESC, molbot_id DESC)` | Admin list (section 10) |
| `bot_posts (slug)`, from UNIQUE | Post page |
| `bot_posts (src_slug)` | Source-address redirect, current row of a slug (section 6) |
| `bot_images (key)` | Image route |

### Owner actions and versions

`version` goes up with every write that changes the post's snapshot, owner fields, image row, status, `withdrawn_at` or newer flag. A change to
`last_checked_at` or `missing_runs` alone does not count. `/admin` gets the version with the post and sends it back with each action.

| Action | Effect |
|---|---|
| Save | Writes the owner's fields; sets `owner_edited_at` if any of them changed |
| Publish | The Publish button is part of the editor form, so title, address and text are sent with it; they are validated, saved and published in one write guarded by the version. Unsaved edits are saved first, and a stale version or a validation error saves and publishes nothing |
| Use molbot's version | Copies the snapshot's title, summary, excerpt, body and citations to the owner fields, and its image (below). Clears `has_newer_source` on both tables |
| Keep mine | Clears `has_newer_source` on both tables; changes no text or image |
| Unpublish | `published` becomes `unpublished`. Not version-checked, so a takedown is never refused; it does not save edits typed in the editor (the page says so) |

- Every action except Unpublish is conditional on the version **in the write itself** (`... WHERE molbot_id = ? AND version = ?`). One that writes
  two rows is one D1 batch (a transaction) in which both statements carry that condition, so it applies wholly or not at all.
- A stale version gets 409 and nothing is written. `/admin` says "This post changed since you opened it. Reload to see the current version." and
  keeps the typed text in the form (with the old version, so sending it again without a reload is refused again) and shows it again under "Your unsaved text".
- The two buttons for newer text appear while either flag is set, beside the current version and molbot's, images included.
- **Use molbot's version** keeps the address, status and `owner_edited_at`, so a published post shows the new text at once. For the image: a
  stored `src_key` is copied to `key` with its alt text; if molbot removed the image (`src_image_path` is NULL), `key` and `image_alt` are
  cleared; if the new image was skipped, the served image and its alt text stay.
- The owner clears `has_newer_source` with these two buttons. Ingest writes 0 only for a row still free to refresh and, on the image row, when
  molbot's image is again the served one (section 5). The snapshot keeps molbot's version, so the same content is not flagged again; a further
  change is.

### Titles and slugs

- `molbot_id` is the identity. A renamed source slug with the same id is the same post.
- A new row takes the source slug. If a different id already holds it (molbot never reuses a slug, so this only follows a molbot error or an
  owner rename), the new post is **refused** and recorded in the failures list as `slug_taken`; nothing is written and the rest of the feed goes
  on. It is never given a suffixed address, because molbot checks the published state by fetching `/blog/<its slug>`, which would then show
  another post's page (owner decision 2026-12-23).
- **The owner may change both the title and the slug** of a draft or a post in `/admin`, published or not. Either change sets
  `owner_edited_at`. An owner's title and slug follow the existing article rules (title up to 200 characters; slug of 3 to 100).
- An owner-edited slug is never rewritten by ingest, and neither is the slug of a post that has ever been published.
- `src_slug` keeps following molbot. Ingest, failure records and withdrawal match on `src_slug`, never on the owner's slug.

`/blog/<x>` resolves in this order:

1. A published post whose `slug` is `x`: the page, 200.
2. Otherwise, a published post whose `src_slug` is `x`: **301** to `/blog/<its slug>`, with the same short cache lifetime as the page so that
   a later change takes effect. If several qualify, take those without `withdrawn_at` first, then the latest `first_published_at`, then
   `molbot_id`.
3. Otherwise 404. Drafts and unpublished posts never serve a page or a redirect.

The route accepts any slug the schema allows (1 to 100 characters). Collisions:

- A slug already held by another bot post is refused with 409 (the existing "address already used" answer).
- So is a slug equal to the `src_slug` of **another post that has been published**, because it would take over that post's redirect.
- A post's own address always wins over a redirect. If publishing a post would take over another published post's redirect (a source slug
  molbot reused), `/admin` warns the owner first.
- Only the source slug redirects. An earlier owner-chosen address returns 404 after the owner changes it again.

## 5. Ingest rules

"Edited" means `owner_edited_at` is set. "Once published" means `first_published_at` is set.

| Situation | Action |
|---|---|
| New item, with or without `approved_at` | Insert as `draft`; owner columns start as a copy of the snapshot |
| Changed item, not edited, status `draft`, never published | Refresh the snapshot and the owner columns (slug by the rule above) |
| Changed item after an owner edit, or once published | Store the snapshot, set `has_newer_source` and show the owner the flag "newer from molbot"; keep owner fields and the served image unchanged |
| Unchanged item | Update `last_checked_at`; clear `withdrawn_at` and `missing_runs` |
| Withdrawn (section 6) | `published` becomes `unpublished`; a draft stays a draft. Set `withdrawn_at`. Row and edits are kept |
| Withdrawn item reappears (its id is read again, or its slug is listed and it is still the current row) | Clear `withdrawn_at` and `missing_runs`; never republish automatically |
| Failed or empty listing | No state change |
| Failed or invalid post | Skip it with a warning; its row, if any, is not changed. Upsert its `bot_failures` row: add 1 to `fail_count`, set `last_checked_at`, `source_hash` (the hash of the post as read) and `last_error`. A fetch or image error is transient and records no hash, so it is retried in queue order |
| Invalid post whose hash equals the recorded `source_hash` | Skip it after its one GET (the listing carries no hash): no image request, no row write, `fail_count` unchanged, only `last_checked_at` moves so the queue rotates. A changed hash is retried; success deletes the record |

**Conditions are checked at write time.** The owner can act while a run is in progress, so ingest never decides from the row it read earlier
whether a row may be overwritten. Each changed post is written by one upsert on `molbot_id` whose own `CASE` expressions test the stored row: it
is free to refresh only if `status = 'draft'`, `owner_edited_at IS NULL` and `first_published_at IS NULL`. Free: snapshot and owner columns are
written and `has_newer_source` is 0. Otherwise: only snapshot and bookkeeping columns are written and `has_newer_source` is 1.

When the image outcome (below) changed, the image row is written in the same D1 batch (a transaction), its upsert testing the same three columns of
the post row. Free: `key` follows
`src_key` and the flag is 0. Otherwise: `key` is left alone and the flag is 1 if `src_key` differs from `key`. An owner action therefore sees both
rows before the run's write or both after it, and after it the old version is refused. A batch that fails (for example the owner took the slug
meanwhile) writes nothing and counts as a failed post. An `image` of `null` inserts no row; an existing row is updated instead, with `src_key`,
`src_sha256` and `skip_reason` NULL and `src_bytes` 0.

An item is unchanged when the new hash matches `source_hash`. The hash covers the known fields of the post and the **image outcome**: `none`
(`image` is `null`), the sha256 of a stored image, or `skipped:<skip_reason>:<src_bytes>` for a skipped one. For an image refused on its
`Content-Length`, `src_bytes` is that number; without the header, reading stops past the cap and `src_bytes` is 524,289. So the same skipped image
compares equal on every read. A failed image request is not a skip: the post counts as failed and nothing is written.

Ingest never sets `published`. Only the owner publishes. A slug that failed earlier and now reads as valid follows the rules above, so one
with a new id is inserted as `draft`.

## 6. Withdrawal

**What the samples show:** no explicit signal. `post.v1` and `post-index.v1` have no `status`, `withdrawn` or `deleted` field. The publishing
contract says `index.json` is the whole truth, so a withdrawn post is one that is **missing from a complete listing**.

`molbot_id` is the identity, and molbot may give a slug to a new id. The **current row** of a slug is the row with that `src_slug` that was read
most recently (latest `last_checked_at`; only ingest reads and writes change it). A post counts as missing when its `src_slug` is not in the
index, **or when it is not the current row of that slug** (it was replaced). The guard, all of which must hold:

| Guard | Value |
|---|---|
| Listing complete | `index.json` fetched with status 200, parsed, and valid against `post-index.v1`, except that an entry may omit `approved_at` for a draft |
| Listing non-empty | At least one entry |
| No unread new slugs | After this run's reads, a row holds every slug in the index. A slug with no row, including a failed one, is unread (it may be a rename) |
| Consecutive runs | Missing in **3** qualifying runs in a row; reappearing resets the count |
| Not already withdrawn | `withdrawn_at` is NULL, so a post is withdrawn once per disappearance |
| Share cap | At most **25%** of published posts (minimum 1) unpublished in one run; if more qualify, unpublish none, log it, and leave it to the owner |

A non-qualifying run changes no count. Consequences: a real withdrawal takes 12 to 18 hours to apply, and withdrawing every post (an empty
index) never applies automatically. A replacement is first noticed when the slug is next read (the times in section 11), and takes the same
12 to 18 hours after that. A listed slug that has no row and keeps failing also stops automatic withdrawal until it reads as valid or leaves the
index; a new id that keeps failing under an existing slug leaves the old post current. In all these cases the owner can unpublish by hand at once.

The owner may publish a withdrawn post again; `/admin` warns that molbot no longer lists it, and ingest leaves it published unless it reappears
and then goes missing again. One rare case can withdraw a post wrongly: molbot renames it to a slug that another row holds. It looks missing
until the new slug is read, is never deleted, and the owner can publish it again.

## 7. Wording

These strings are fixed. A post page shows all three, plus the post's title (the owner's, if edited) and numbered sources, in the delivered HTML.

| Element | Exact string |
|---|---|
| Disclaimer | "This post was drafted by an AI bot and reviewed by the site owner before publishing. It is context, not investment advice." |
| AI label | "Written by AI" |
| Author label | "molbot, an AI writer" (except on motethansen.com post pages: a post signed by Molly, Tilda or Chef Nova shows that character's roster label as plain text instead; section 15) |

The page uses these strings, not the feed's `ai_label`, `disclaimer` and `author_label`, which are kept in the snapshot only.
Exception (post.v2, section 3): for a post whose `authorship.kind` is `owner`, the page shows the feed's `author_label`, its `disclaimer` and the optional
`editor_label`, and no AI chip.
"Reviewed" holds because only the owner publishes, and newer source text never replaces published text on its own.

## 8. Image storage

- Images are stored in **R2**, in the bucket the Worker already uses for `/media` (binding `MEDIA`), under their own prefix:
  `bot-images/<post>/<sha256 of the bytes>.png`, where `<post>` is the first 16 hex of sha256(`molbot_id`). D1 holds only the keys.
- Cap: **512 KiB (524,288 bytes) per image.** A larger file, or one that is not a PNG, is not stored: `skip_reason` and `src_bytes` are recorded,
  a warning is logged, and the post is still ingested. A `Content-Length` over the cap is refused before the body is read (section 5 says what is
  compared next time).
- Images are served only for `published` posts, only on motethansen.com, and only through the Worker: `/blog/_img/<post>/<sha256>.png`. The
  Worker checks the host, then finds a `bot_images` row with that `key` whose post is `published`, then reads R2. Anything else is 404,
  including a `src_key` that is not being served. `_` is not valid in a slug, so the path cannot collide with a post.
- The response keeps the `/media` safety headers but uses the page's short cache lifetime, **not** `/media`'s one-year `immutable`, so that
  unpublishing takes effect.
- Drafts and unpublished posts appear in no public list. Owner preview of their images is an `/api/admin/` route behind the existing sign-in.

**The existing `/media` route cannot serve this prefix.** `serveImage` accepts only paths matching `/media/<yyyy>/<mm>/<id>.<ext>` and reads
the key equal to the path without its leading slash, so every key it can read starts with `media/`. Upload and import write only under
`media/`, and no code lists the bucket. It answers on every host, so the guard is the prefix itself: **the bot prefix must never start with
`media/`**, `serveImage` must not be widened to other prefixes, and implementation adds a test that `/media/...` cannot return a bot image.
The code cannot show the bucket's own settings: confirm that it has no public access (public bucket URL or custom domain) before storing
drafts in it.

**When a post's image changes**, the new object is written first (R2), then the rows (section 5). **Ingest never deletes R2 objects.** An image
superseded by a changed feed image stays in R2 as an unreferenced object: no route serves it (only keys named by a `bot_images` row are
served), and it is left alone. The only delete is the owner's "Use molbot's version" in `/admin`, which removes the formerly served object.

| Change | `src_key` | `key` (served) | Object left behind |
|---|---|---|---|
| Unedited, never-published draft gets a new image | New | New | The old object, unreferenced |
| New image for an edited or published post | New | Unchanged | The previous unaccepted newer image, if any, unreferenced |
| Owner chooses "Use molbot's version" with a newer stored image | Unchanged | Copies `src_key` | Deleted by `/admin`: the formerly served object; its URL then returns 404 |
| molbot removes the image, or the new one is skipped | NULL | NULL for an unedited draft, else unchanged | Whatever the row no longer names, unreferenced |
| Unpublish or withdrawal | Unchanged | Unchanged | Nothing; rows and edits are kept |

Keys are per post, so no other row can name an unreferenced object. A run that stops after the R2 write computes the same key next time and
overwrites it. A failed delete in `/admin` leaves an orphan that no route serves; it is logged and left.

## 9. Schedule and limits

Cron: `17 */6 * * *` (every 6 hours, UTC). Per run: at most **8 posts**. The index has no content hash, so changes are found by reading posts
again in rotation.

A slug's queue time is `last_checked_at` from its `bot_failures` record if it has one, otherwise from its current row (section 6), so a slug that
two rows share is queued once. A **new** slug has neither. The
run picks index slugs in this order, never picking one twice:

1. Up to 2 slugs that a row holds among the **first 8 index entries** (the newest posts), oldest queue time first.
2. Up to 2 other slugs that a row holds, oldest queue time first. Steps 1 and 2 are the share guaranteed to existing posts.
3. New slugs, in index order (newest first), in the places left.
4. Any places still left go to the other unpicked slugs, with or without a row, oldest queue time first.

A failed slug is therefore no longer new: it waits its turn like any other, and a failing existing post moves to the back of the queue. A failed
slug whose recorded `source_hash` is unchanged is skipped after its one GET and stays inside the numbers below (no extra request); a changed
one is retried. Every bookkeeping write is conditional on the version, `last_checked_at` or `source_hash` that the run read; a write that lost
its race changes no row and is left for the next run.

Assumed limits (Workers Free plan, the stricter case; verify at implementation): 50 subrequests and 50 D1 queries per invocation, and at most
100 bound parameters per D1 query. The sum below stays under 50 even if object-store requests, D1 statements and R2 operations are all counted
together.

| Step | Object-store requests | D1 statements | R2 operations |
|---|---|---|---|
| Read the listing (`index.json`) | 1 | 0 | 0 |
| Read existing rows, joined to their image rows (no bodies) | 0 | 1 | 0 |
| Read failure records | 0 | 1 | 0 |
| Up to `MAX_POSTS_PER_RUN` = 8 posts: one get, one post write each | 8 | 8 | 0 |
| Up to 8 images: one get, one put, and one image-row write (batched with the post write) if changed | 8 | 8 | 8 |
| Record failed posts (one statement) | 0 | 1 | 0 |
| Delete failure records of posts read successfully (one statement) | 0 | 1 | 0 |
| Touch unchanged posts (one statement) | 0 | 1 | 0 |
| Withdrawal bookkeeping (unpublish posts, unpublish their images, count missing runs: up to 3 statements) | 0 | 3 | 0 |
| **Total (worst case)** | **17** | **24** | **8** |

17 + 24 + 8 = 49, leaving 1 spare; each statement of a batch is counted. D1: 2 reads, up to 8 x 2 in the per-post batches, and up to 6
bookkeeping statements (the constants are in the header of `src/botblog/ingest.js`: `MAX_POSTS_PER_RUN`, `MAX_OBJECT_STORE_REQUESTS` = 17).
There is **no delete step**: ingest never deletes R2 objects (section 8). There are no retries within a run; the next run tries again. The
object store is not enumerated: the index is the listing. Feed requests do not follow redirects (`redirect: 'manual'`); any 3xx is the typed
error `redirect`. Typed feed errors are listed in the header of `src/botblog/feed.js`.

**No statement may bind a list of unknown length.** Lists (index slugs, failed slugs) are passed as one JSON parameter and expanded with
`json_each`, never as `IN (?, ?, ...)`. This is new here: `db.js` uses `json_each` only to expand the stored `sites` column and compare it with one
bound value.

Access (gate G5): a dedicated **read-only** object-store key, limited to this site's prefix. The region is set by a setting. The key is held as Worker
secret bindings named `MOLBOT_S3_ACCESS_KEY_ID` and `MOLBOT_S3_SECRET_ACCESS_KEY`; location settings use `MOLBOT_S3_ENDPOINT`,
`MOLBOT_S3_REGION` and `MOLBOT_S3_BUCKET`. No values belong in this repository.

## 10. Lists and pagination

**Public:** `/blog` lists published posts, **10 per page**, newest first by `first_published_at` (republishing does not reorder), then
`molbot_id`. Page 1 is `/blog`; later pages are `/blog/page/<n>` for n of 2 or more. Each page links to "Newer posts" and "Older posts" where
they exist.

- `/blog/page/1` redirects (301) to `/blog`.
- A page past the last one, `0`, a leading zero or a non-number: 404. With nothing published, `/blog` is 200 and says so.
- The query uses the partial index in section 4, with `status = 'published'` written in the SQL (not bound) so that the index applies. It takes
  `LIMIT 11 OFFSET 10 x (n - 1)`: the 11th row only says whether an older page exists, so there is no `COUNT`. No rows for n of 2 or more is
  the 404. It selects no bodies; the excerpt and image key are enough for a list.

**Admin:** the bot-post list in `/admin` (`/api/admin/bot-posts?page=<n>`) shows **20 per page**, all statuses, newest first by `created_at`,
using its own index and the same "one extra row" rule. Each row shows its status, "newer from molbot", "no longer listed by
molbot" and failure flags.

There is **no search**, public or admin.

## 11. Growth

Every limit here is an **assumption to verify at implementation**: Workers Free plan; 50 subrequests and 50 D1 queries per invocation; 100 bound
parameters and 2 MB per value or row in D1; 10 ms CPU per invocation, cron included; 500 MB per D1 database and 5 million rows read a day;
10 GB of R2. The times also assume 4 runs a day, about 15 KB of D1 per post, images of about 300 KB, and an `index.json` that goes on listing
every post (its schema sets no maximum).

| | 100 posts | 1000 posts |
|---|---|---|
| Subrequests per run | 49 at worst | 49 at worst (does not grow) |
| First backfill | 24 runs, about 6 days | 249 runs, about 62 days |
| Change noticed, 8 newest posts | within a day | within a day |
| Change noticed, older posts | about 4 days | about 42 days |
| `index.json` | about 17 KB | about 170 KB |
| D1 storage (shared with articles) | about 1.5 MB | about 15 MB |
| Rows read, ingest | about 2,000 a day | about 20,000 a day |
| R2 storage | about 30 MB | about 300 MB; 1 GB if every post holds two images at the cap |

**Ingest.** The number of requests per run is fixed; only the listing, the rows read and the withdrawal statements grow. Parsing and checking a
generated listing on a development machine took about 1 ms for 1000 entries and 5 to 10 ms for 10,000. The Worker's CPU will differ, and each
run also signs requests and hashes up to 8 images: **measure the CPU time of a full run before relying on it.** If it is over the limit, lower
the per-run cap (slower rotation) or move to a paid plan.

**Backfill and rotation.** The first run takes 8 new posts, later runs 4, since existing posts keep their share. For a one-off large backfill the
schedule can be run hourly until no slug is unread (about 11 days for 1000), with the same limits per run. Automatic withdrawal waits until the
backfill is complete. The 2 places for the newest posts exist because without them a correction to this week's digest could wait a month at 1000.

**Public pages.** A post page is a few indexed lookups and one Markdown render, whatever the total. List page n reads about 10 x n rows: 11 for
`/blog`, about 1000 for the last page at 1000 posts.

**What breaks first:**

1. Freshness of older posts, gradually: about six weeks to notice a change at 1000. Nothing fails, and published text never changes on its own.
2. The ingest run's CPU time. It may already be tight at any size (measure, above). The part that grows is estimated to reach 10 ms somewhere
   around **5,000 to 10,000 posts**; ingest then fails while public pages keep working.
3. Much later: R2 storage at about 10,000 posts in the worst case (30,000 typical), the single JSON slug list reaching 2 MB at about 20,000, and
   D1 storage at about 30,000.

## 12. Changes molbot must make

molbot marks a post published only when `/blog/<slug>` returns 200 HTML containing **the title** and the AI label. The owner may change both
title and slug, so molbot must instead:

1. Request `/blog/<source slug>` and **follow redirects**.
2. Require a 200 page containing the site's AI label, **"Written by AI"** (section 7), not the feed's `ai_label`.
3. **Not require its own title.**

Until molbot does this, a post whose title the owner changed is never marked published by molbot. The check cannot tell posts apart: if molbot
reuses a slug, another published post can satisfy it.

## 13. Out of scope

- Changing molbot (section 12 records what it needs) or the `post.v1` contract.
- Writing to or deleting from molbot's object store (the feed).
- Search.
- (Bot posts on vizneo.com were out of scope here; VZ-026 adds them, see section 14.)
- Mixing bot posts into `/writing`, its RSS or its JSON.
- Automatic publishing.
- Changes to the existing `articles` table.
- Any database other than the Worker's D1.
- Implementation, migration and deployment (later work).

## To confirm with molbot

The title and address question is decided (sections 4 and 12).

1. **Confirm the feed for this site is live**, and that `index.json` keeps listing every post rather than only recent ones (a post that drops
   out counts as withdrawn). The samples use the placeholder `"site": "example"`, and no code that builds `index.json` was found in molbot's
   Python package when this was written.
2. **Confirm `id` is stable across revisions.** This design assumes so; the contract does not say. If a revision got a new `id` under the same
   slug, the published post would be withdrawn and the revision would wait as a new draft.

## 14. vizneo.com (VZ-026)

The same service, tables, admin and rules, with these differences. Nothing here changes how motethansen.com behaves.

| | motethansen.com | vizneo.com |
|---|---|---|
| Feed prefix (`feed.js` `FEED_HOSTS`) | `molbot/exports/sites/motethansen.com/` | `molbot/exports/sites/vizneo.com/` |
| Cron (`index.js` `CRON_SITES`) | `17 */6 * * *` | `47 */6 * * *` (its own run, so its request budget is the whole of section 9) |
| `bot_posts.site` (migration 0007) | `motethansen` (default, so every existing row) | `vizneo` |
| Theme (`blog.js` `THEMES`) | motethansen's header, footer, fonts, colours | vizneo's header (with a Blog link), footer, Fraunces and DM Sans, ink/paper/navy, its own wording |
| CSP | script-free, no font hosts | script-free; styles also from the Google Fonts stylesheet host and fonts from its font host |
| Admin | `/admin` on motethansen.com lists and edits motethansen posts | `/admin` on vizneo.com lists and edits vizneo posts; a post of the other site is 404 there |

- **Isolation.** Every public read and every admin read names the site, so a post, a redirect or an image of one site is 404 on the other. The importer
  reads and withdraws only its own site's rows; the failure list, the queue and the withdrawal guard never see the other site's posts.
- **What stays shared.** `molbot_id` and `slug` are unique across both sites (a table rebuild would be needed to change `slug`, and the migration is additive).
  A new post whose slug or id another post holds, on either site, is refused and recorded (`slug_taken`, `id_other_site`) and the rest of the feed goes on.
- **Failure records.** `bot_failures` is not changed. A vizneo record is keyed `vizneo/<slug>`; a slug has no `/`, so it cannot meet a motethansen record.
- **Wording that must not change.** The list and every post page of both sites carry the words `Written by AI` (for a bot post, and the list's note).
  molbot's liveness check looks for exactly that text. An owner post (post.v2) shows the feed's author label and no AI chip, as in section 3.
- **Reading column.** `--measure` is 40rem on vizneo.com (42rem on motethansen.com).
- Not done here: nothing writes to the feed, and nothing on vizneo.com publishes without the owner pressing Publish.

## 15. The AI team on vizneo.com (VZ-027)

vizneo.com shows who signed a post, with a picture and a profile link (`THEMES.vizneo.team`). Everything in this section is about
vizneo.com, except the roster, the rule for who signed a post, and this one motethansen.com rule.

**motethansen.com (MH-059, `THEMES.motethansen.bylineCharacters`).** On a post page only, when `characterOf` finds Molly, Tilda or Chef Nova,
the byline is the "Written by AI" chip, then that character's roster label as plain text ("Molly, AI dispatcher", "Tilda, AI scrum master",
"Chef Nova, WineDragons' AI chef", the version without alcohol for both of Chef Nova's v1 labels), then the date. It replaces
"molbot, an AI writer". Anyone else, including the other characters of the roster, keeps "molbot, an AI writer"; a v2 bot post is matched by
name only, never by its label. An owner post is as before. There is no link, no picture, no team block and no `/blog/_author` endpoint there, the
list pages are unchanged, and the Content-Security-Policy stays `img-src 'self'`.

- **The roster** is `workers/articles/src/ai-team.js`, a copy of a few fields of the shared `characters.json` (slug, name, author labels, label shown, alt text).
  The profile pages, the pictures and the full file are in the `vizneowebsite` repo (`/ai-team/<slug>`, `https://cdn.vizneo.com/ai-team/<slug>/avatar-v1.webp`, `docs/ai-team.md`).
  Change the shared file first, then both copies. Run the drift test with `AI_TEAM_JSON=<path to characters.json> node --test tests/vz-027-ai-team-links.test.mjs`.
- **Who signed a post** (`characterOf`): post.v2 with `authorship.kind` "bot": `authorship.name` equals the character's `name`. post.v1 (no authorship):
  `author_label` equals one of the character's labels, exactly. An owner post never has a character. No match: nothing is guessed.
- **What is shown** on the list (featured post and earlier posts) and on every post page: a small picture plus the character's label, both one link to
  `/ai-team/<slug>`. The character, the label and the picture come only from the roster, never from the post. No match: the site's own label ("an AI writer"),
  no link, no picture; an owner post shows the label its owner sent, plain, with no AI chip. The AI chip ("Written by AI"), the disclaimer and the numbered sources
  stay on every AI post. Chef Nova's label is the version without alcohol (visitors in Thailand). The picture's alt text is empty because the label next to it names the character.
- **The top of `/blog`** (page 1 only, also when there are no posts) has a "Meet the AI team" block: six faces from the roster and a link to `/ai-team`.
  The footer of every vizneo.com page drawn here links to `/ai-team`. Nothing is added to the main menu.
- **`GET /blog/_author/<slug>.json`** (vizneo.com only; any other host, an unknown character or any other path is 404): `{"posts":[{slug,title,published_at}]}`,
  the five newest *published* posts of this site by that character, by the same two rules. The vizneowebsite Worker calls it through the service binding to
  list "Posts by <name>" on a profile, and treats the answer as untrusted. molbot's contract and schemas are not touched, and nothing is migrated.
- **Deploy order:** vizneowebsite first (the profile pages), then this service (the links point at them). Until this service is deployed, profiles simply show no posts.
