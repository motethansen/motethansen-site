# Bot blog test run

## Local test run

Date: 2026-12-22. Machine: local fleet machine. Local tests only; nothing was deployed.

### `node --test tests/`

Exit code 0.

```
ℹ tests 375
ℹ suites 0
ℹ pass 375
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
```

### `python3 -m pytest scripts/test_botblog_validate.py scripts/test_s2_mh_038_validator.py scripts/test_substack_sync.py`

Exit code 0.

```
platform darwin -- Python 3.9.6, pytest-8.4.2, pluggy-1.6.0
collected 23 items
scripts/test_botblog_validate.py ........                                [ 34%]
scripts/test_s2_mh_038_validator.py .........                            [ 73%]
scripts/test_substack_sync.py ......                                     [100%]
============================== 23 passed in 8.18s ==============================
```

Failures: none.

## No deploy calls

Searched `scripts/` and `tests/` for `wrangler deploy`, `secret put`, `migrations apply --remote`, `--remote` and `deploy.sh`.

- `tests/botblog-validate.test.mjs:89`: the text `wrangler deploy --dry-run` appears in a skip message. The test only reports that a dry run is unusable. It is not a deploy, and it has no `--remote`.
- `secret put`, `migrations apply --remote`, `--remote`, `deploy.sh`: none found.
