# Bot blog test run

## Local test run

Date: 2026-12-22. Machine: a development machine. Local tests only; nothing was deployed.

### `node --test tests/`

Exit code 0 (full suite, after the S-8 review fixes: redirect and size-cap tests added, dead publish test removed).

```
ℹ tests 387
ℹ suites 0
ℹ pass 387
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

### `python -m pytest -q scripts` (throwaway virtualenv with pytest and jsonschema)

Exit code 0.

```
.......................                                                  [100%]
23 passed
```

Failures: none.

## Wrangler calls in tests and scripts

`tests/s-8-mh-038-acceptance.test.mjs` scans every `.mjs`, `.js`, `.py` and `.sh` file under `tests/` and `scripts/`, in string form and in
argument-array form (for example `["deploy", ...]`), for `wrangler deploy`, `wrangler secret`, `wrangler d1 migrations apply ... --remote`,
any `--remote`, `deploy.sh` and `pages deploy`. Comment-only lines are ignored. A negative test shows the scan catches an array-form
`["deploy"]`, a `["secret", ...]` call and a `--remote` migration in fixture strings.

The scan has one allowlist entry, matched narrowly (file and exact call): `tests/botblog-validate.test.mjs` runs
`wrangler deploy --config <tmp> --dry-run --outdir <tmp>` to bundle the validator for the no-eval check, and names that command in its skip
message. This is a local dry run: it uploads nothing, needs no login and has no `--remote`. It is not a deploy. A companion test checks that the
call keeps `--dry-run` and that the file has no `--remote`. The same call in any other file, or without `--dry-run`, fails the scan.

Other files that call wrangler use local-only commands:

- `tests/s-3-mh-038-acceptance.test.mjs` and `tests/botblog/ingest.d1-local.test.mjs` run `wrangler d1 migrations apply ... --local` against a temporary directory.
- `tests/botblog/ingest.d1-local.test.mjs` also starts wrangler's local platform proxy.

`wrangler secret`, `--remote`, `deploy.sh` and `pages deploy`: none found.

## Secrets scan scope

The S-8 secrets check covers the molbot feed side only: the Wasabi bucket, endpoint and keys read from the five `MOLBOT_S3_*` binding names.
`tests/botblog/no-secrets.test.mjs` fails if `wrangler.toml`, `.dev.vars` or any tracked file sets a non-empty value for a `MOLBOT_S3_*` name,
contains a Wasabi hostname, an AKIA/ASIA key id, or a 40-character secret assigned to a secret-like name. The S-8 test checks that this scan still
covers all five names. The site's own R2 media bucket binding (`MEDIA`) in `workers/articles/wrangler.toml` is pre-existing and by design; it is
not part of this check.
