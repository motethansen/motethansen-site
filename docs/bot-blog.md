# Bot blog: design

Status: design only. Nothing described here is implemented yet.

## 1. Purpose and scope

A blog of posts drafted by molbot (an AI bot), reviewed and published by the site owner, on **motethansen.com only**.

The articles Worker serves both motethansen.com and vizneo.com and tells them apart by request host. Bot-post pages, lists and images are
served only when the host is motethansen.com; any other host gets a 404. The check must name the host explicitly: the existing `siteOf`
helper falls back to `motethansen` for every host it does not recognise.

Pages are `/blog` and `/blog/<slug>`, with a real 404 for unknown slugs.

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
| `post-index.v1` | `index.json` | `schema_version` = 1 | `55227ccb06fb0f80580bb5feb84f46c68eafe25c5d199ad4d0114f60fa43b8ef` (`docs/schemas/post-index.v1.json`) |

**The single relaxation: `approved_at` is optional for drafts.** It applies in two places: each post (`post.v1`) and each `index.json` entry
(`post-index.v1`). An `approved_at` that is present must still satisfy the schema. Nothing else is relaxed, and the contracts themselves are
not changed.

- A post that fails validation is skipped with a warning. It does not count as withdrawn.
- Unknown fields are ignored. This is rule 6 of the publishing contract, not a second relaxation.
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
| (a) | `src_ai_label`, `src_disclaimer`, `src_author_label` | TEXT NOT NULL |
| (a) | `src_image_path`, `src_image_alt` | TEXT NULL |
| (a) | `src_word_count` | INTEGER NOT NULL |
| (a) | `src_approved_at` | TEXT NULL (NULL for a draft that has no `approved_at`) |
| (b) Owner-editable | `slug` | TEXT NOT NULL UNIQUE |
| (b) | `title`, `summary`, `excerpt`, `body_md` | TEXT NOT NULL |
| (b) | `citations` | TEXT NOT NULL (JSON array) |
| (b) | `image_alt` | TEXT NULL |
| (c) Bookkeeping | `status` | TEXT NOT NULL DEFAULT 'draft', CHECK IN ('draft','published','unpublished') |
| (c) | `owner_edited_at` | INTEGER NULL |
| (c) | `source_hash` | TEXT NOT NULL (sha256 of the post JSON and image bytes) |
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
| (a) | `src_data` | BLOB NULL (NULL when skipped) |
| (a) | `src_bytes` | INTEGER NOT NULL |
| (a) | `src_sha256` | TEXT NULL |
| (b) Owner-editable (served) | `data` | BLOB NULL |
| (b) | `content_type` | TEXT NOT NULL DEFAULT 'image/png' |
| (c) Bookkeeping | `status` | TEXT NOT NULL, CHECK IN ('draft','published','unpublished'), follows the post |
| (c) | `owner_edited_at` | INTEGER NULL |
| (c) | `source_hash` | TEXT NULL |
| (c) | `has_newer_source` | INTEGER NOT NULL DEFAULT 0 |
| (c) | `skip_reason` | TEXT NULL |
| (c) | `created_at`, `updated_at` | INTEGER NOT NULL |

The snapshot and the served copy are separate so that a new image from molbot cannot change a published page.

### `bot_failures`

| Column | Type |
|---|---|
| `src_slug` | TEXT PRIMARY KEY |
| `fail_count` | INTEGER NOT NULL (failed attempts since the last success) |
| `last_checked_at` | INTEGER NOT NULL (time of the latest failed attempt) |

One record per index slug whose post failed to fetch or validate, whether or not a `bot_posts` row holds that slug. A successful read of the
slug deletes it. It is used only to order the queue (section 9) and to show the owner what is failing.

### Slugs

- `molbot_id` is the identity. A renamed source slug with the same id is the same post.
- A new row takes the source slug. If another id already holds it, the slug is `<slug>-<first 6 hex of sha256(id)>`, with the base cut to fit
  100 characters.
- An owner-edited slug is never rewritten by ingest, and neither is the slug of a post that has ever been published.

## 5. Ingest rules

"Edited" means `owner_edited_at` is set. "Once published" means `first_published_at` is set.

| Situation | Action |
|---|---|
| New item, with or without `approved_at` | Insert as `draft`; owner columns start as a copy of the snapshot |
| Changed item, not edited, status `draft`, never published | Refresh the snapshot and the owner columns (slug by the rule above) |
| Changed item after an owner edit, or once published | Store the snapshot, set `has_newer_source` and show the owner the flag "newer from molbot"; keep owner fields and the served image unchanged |
| Unchanged item | Update `last_checked_at` only |
| Withdrawn (section 6) | `published` becomes `unpublished`; a draft stays a draft. Set `withdrawn_at`. Row and edits are kept |
| Withdrawn item reappears | Clear `withdrawn_at` and `missing_runs`; never republish automatically |
| Failed or empty listing | No state change |
| Failed or invalid post | Skip it with a warning; its row, if any, is not changed. Add 1 to `fail_count` and set `last_checked_at` in `bot_failures` |

Ingest never sets `published`. Only the owner publishes. A slug that failed earlier and now reads as valid follows the rules above, so one
with a new id is inserted as `draft`.

## 6. Withdrawal

**What the samples show:** no explicit signal. `post.v1` and `post-index.v1` have no `status`, `withdrawn` or `deleted` field. The publishing
contract says `index.json` is the whole truth, so a withdrawn post is one that is **missing from a complete listing**.

A post counts as missing when its `src_slug` is not in the index. The guard, all of which must hold:

| Guard | Value |
|---|---|
| Listing complete | `index.json` fetched with status 200, parsed, and valid against `post-index.v1`, except that an entry may omit `approved_at` for a draft |
| Listing non-empty | At least one entry |
| No unread new slugs | After this run's reads, a row holds every slug in the index. A slug with no row, including a failed one, is unread (it may be a rename) |
| Consecutive runs | Missing in **3** qualifying runs in a row; reappearing resets the count |
| Share cap | At most **25%** of published posts (minimum 1) unpublished in one run; if more qualify, unpublish none, log it, and leave it to the owner |

A non-qualifying run changes no count. Consequences: a real withdrawal takes 12 to 18 hours to apply, and withdrawing every post (an empty
index) never applies automatically. A listed slug that has no row and keeps failing also stops automatic withdrawal until it reads as valid
or leaves the index. In all these cases the owner can unpublish by hand at once.

## 7. Wording

These strings are fixed. A post page shows all three, plus the title and numbered sources, in the delivered HTML.

| Element | Exact string |
|---|---|
| Disclaimer | "This post was drafted by an AI bot and reviewed by the site owner before publishing. It is context, not investment advice." |
| AI label | "Written by AI" |
| Author label | "molbot, an AI writer" |

The page uses these strings, not the feed's `ai_label`, `disclaimer` and `author_label`, which are kept in the snapshot only.
"Reviewed" holds because only the owner publishes, and newer source text never replaces published text on its own.

## 8. Image storage

- Images are stored as D1 BLOBs.
- Cap: **512 KiB (524,288 bytes) per image.** A larger file, or one that is not a PNG, is not stored: `skip_reason` and `src_bytes` are recorded,
  a warning is logged, and the post is still ingested.
- Images are served only for `published` posts, and only on motethansen.com. Drafts and unpublished posts return 404 to the public and appear
  in no public list. Owner preview sits behind the existing admin sign-in.

## 9. Schedule and limits

Cron: `17 */6 * * *` (every 6 hours, UTC). Per run: at most **8 posts**. The index has no content hash, so changes are found by reading posts
again in rotation.

A slug's queue time is `last_checked_at` from its `bot_failures` record if it has one, otherwise from its row. A **new** slug has neither. The
run picks index slugs in this order:

1. Up to 4 slugs that a row holds, oldest queue time first. This share is guaranteed to existing posts.
2. New slugs, in the places left.
3. Any places still left go to the other unpicked slugs, with or without a row, oldest queue time first.

A failed slug is therefore no longer new: it waits its turn like any other, and a failing existing post moves to the back of the queue.

Assumed limit (Workers Free plan, the stricter case; check it when implementing): 50 external subrequests and 50 D1 queries per invocation.
The sum below stays under 50 even with both counted together.

| Step | Object-store requests | D1 statements |
|---|---|---|
| Read the listing (`index.json`) | 1 | 0 |
| Read existing rows | 0 | 1 |
| Read failure records | 0 | 1 |
| Up to 8 posts, one get each | 8 | 8 |
| Up to 8 images, one get each | 8 | 8 |
| Delete failure records of posts read successfully (one statement) | 0 | 1 |
| Withdrawal bookkeeping | 0 | 3 |
| **Total (worst case)** | **17** | **22** |

A failed post uses its one statement for the failure record instead of a row write. 17 + 22 = 39, leaving 11 spare. There are no retries
within a run; the next run tries again. The bucket is not enumerated: the index is the listing.

Access (gate G5): a dedicated **read-only** object-store key, limited to this site's prefix, in region `ap-southeast-1`. It is held as Worker
secret bindings named `MOLBOT_S3_ACCESS_KEY_ID` and `MOLBOT_S3_SECRET_ACCESS_KEY`; location settings use `MOLBOT_S3_ENDPOINT`,
`MOLBOT_S3_REGION` and `MOLBOT_S3_BUCKET`. No values belong in this repository.

## 10. Out of scope

- Any change to molbot or to the `post.v1` contract.
- Writing to or deleting from the object store.
- Bot posts on vizneo.com.
- Mixing bot posts into `/writing`, its RSS or its JSON.
- Automatic publishing.
- Changes to the existing `articles` table.
- Any database other than the Worker's D1.
- Implementation, migration and deployment (later work).

## Open questions for the owner

1. **molbot's publish check.** molbot marks a post published only when `/blog/<slug>` returns 200 HTML containing the title and the AI label.
   An owner-edited title or slug, a slug suffix, or a different feed `ai_label` would fail that check. What should molbot see then?
2. **Is the feed for this site live?** The samples use the placeholder `"site": "example"`, and no code that builds `index.json` was found in
   molbot's Python package when this was written.
3. **Is `id` stable across revisions?** This design assumes so; the contract does not say.
