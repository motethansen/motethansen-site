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

To be recorded by the task that changes the CSS.
