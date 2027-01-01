# MH-068: no sideways scroll on the home page

## Before the fix (2027-01-01)

Command, in a headless Chrome (`CHROME_PATH` can point at one):

```bash
S5_REQUIRE_BROWSER=1 node --test tests/home-layout.test.mjs
```

Result: the new test fails and the project grid test passes. `public/` is unchanged.

| Width | Page scroll width | Outside the window |
|---|---|---|
| 320px | 551px | publication entry with the long DOI: its body, title, journal and DOI link |
| 360px | 551px | the same publication entry |
| 641px | 661px | contact links `linkedin.com/in/motethansen` and `@motethansen@mastodon.sg` |
| 800px | 820px | the same two contact links |
| 880px | 900px | the same two contact links |
| 881px | 901px | the same two contact links |
| 960px | 980px | the same two contact links |
| 1000px | 1020px | the same two contact links |
| 1280px | no sideways scroll | nothing; all three contact links are on one line |

With the ORCID request rejected (320px), the fallback message appears, fits the window and there is no sideways scroll.

Publications in the test are invented and answered by a stub; no request goes to ORCID.

Without a browser: both tests in the file are skipped with a message naming `CHROME_PATH`; with `S5_REQUIRE_BROWSER=1` both fail.
(Checked by making the browser lookup return nothing in a temporary copy.)

## After the fix

Recorded 2027-01-01 with the same command: both tests pass (7 of 7 including subtests).

| Width | Before: page scroll width | After |
|---|---|---|
| 320, 360px | 551px | no sideways scroll |
| 641px | 661px | no sideways scroll |
| 800px | 820px | no sideways scroll |
| 880, 881px | 900, 901px | no sideways scroll |
| 960, 1000px | 980, 1020px | no sideways scroll |
| 1280px | no sideways scroll | no sideways scroll; each contact link on one line |

The project grid still shows one column at 360, 800 and 880px and three at 881 and 1280px.

The change is in `public/style.css` only; the HTML and the snapshot hash are unchanged.

### One difference from the suggested rule

The two `min-width: 0; overflow-wrap: anywhere` rules alone failed the test: all three contact links took two
lines at 1280px. The label (100px), the gap (32px) and the link (about 193 to 233px) do not fit side by side in
the fixed 320px contact column; before the fix the links ran past the column's edge. The added
`#contact .contact-list li { flex-wrap: wrap; ... }` puts each link on its own line under its label.

**Visible change:** above 640px, including wide desktop windows, the contact links now sit under their labels
instead of beside them.

### Screenshots

Full page: `home-320.jpg`, `home-800.jpg`, `home-881.jpg`, `home-1280.jpg`. Publications at 320px:
`home-320-publications.jpg`. The publications are invented. "Could not load posts" appears because the
capture blocks the site's article list.

### Full CI

`S5_REQUIRE_BROWSER=1 bash scripts/ci.sh`, exit code 0:

```
ci: node pass (files=63 pass=654 fail=0 skipped=1)
ci: python pass (pass=23 fail=0 skipped=0)
ci: overall pass (pass=677 fail=0 skipped=1)
```
