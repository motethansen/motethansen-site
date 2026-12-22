# Site feed fixtures

Sample data for the bot blog (MH-038). See `docs/bot-blog.md` for the design; it is authoritative.

## Schema

| | |
|---|---|
| File | `post.v1.json` |
| Version | `post.v1` (`schema_version` = 1) |
| sha256 | `0eb68370e33dc2fc3a44bdc3d07e450ee25ff8f9cd3474fe47a0cc3e481496b1` |
| Source in molbot | `docs/schemas/post.v1.json` |

The file is a byte-for-byte copy. Do not edit or reformat it. It references no other schema. Check it with:

```bash
sha256sum tests/fixtures/site-feed/post.v1.json
```

### Relaxation for drafts

`approved_at` is optional for drafts. An `approved_at` that is present must still satisfy the schema. No other required field is relaxed.
(`docs/bot-blog.md` section 3 also lists how the site's validation treats unknown fields, and where it is stricter than the schema.)

## Samples

Copied from molbot `docs/examples/site-feed/` at commit `440ccf710d0b01e532cfafcb2dced02c6d7bacdf`.

| File | Source in molbot | Changes |
|---|---|---|
| `posts/central-bank-tour-example.json` | `docs/examples/site-feed/posts/central-bank-tour-example.json` | None |
| `images/central-bank-tour-example.png` | `docs/examples/site-feed/images/central-bank-tour-example.png` | Metadata removed |

`index.json` is not copied.

## Replaced values

No values in the post were replaced: it contains no bucket names, endpoints, private hostnames or personal data. Its citation URLs are public
web pages.

From the image, the `eXIf`, `iTXt` (XMP), `gAMA` and `cHRM` chunks were removed. The compressed pixel data is unchanged, and the image is still
a 1200x630 PNG. The post JSON holds no hash or size of the image, so nothing else needed updating.

## Synthetic fixtures

The `posts/synthetic-*.json` files are **synthetic, not from molbot**. They were written for the validator tests and hold no real names, secrets or private details.

| File | Expected |
|---|---|
| `synthetic-valid-draft.json` | valid (draft, no `approved_at`) |
| `synthetic-valid-approved.json` | valid (with `approved_at`) |
| `synthetic-invalid-missing-title.json` | invalid (no `title`) |
| `synthetic-invalid-title-not-string.json` | invalid (`title` is a number) |
| `synthetic-invalid-oversize-title.json` | invalid (`title` has 201 characters, limit 200) |
