#!/usr/bin/env python3
"""Post-deploy smoke checks for the bot blog (read-only).

Usage:
    smoke_botblog.py BASE_URL [--vizneo-url VIZNEO_BASE_URL]

BASE_URL is the motethansen site base URL. VIZNEO_BASE_URL defaults to
https://vizneo.com. Only GET requests are sent, redirects are not followed
(a 3xx is reported as the final response), and no credentials are used.

Exit status: 0 if every check passes, 1 if any check fails, 2 on bad usage.
"""
import argparse
import sys
import urllib.error
import urllib.request

# Expected status per check. Change one to e.g. 301 if the deploy note says so.
EXPECT_BLOG_STATUS = 200
EXPECT_BLOG_MISSING_STATUS = 404
EXPECT_VIZNEO_WRITING_STATUS = 200

TIMEOUT = 10
DEFAULT_VIZNEO_URL = "https://vizneo.com"
HEADING_TEXT = "Bot blog"
# Python's default User-Agent gets 403 from Cloudflare, so send a browser-like one.
USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_opener = urllib.request.build_opener(NoRedirect)


def fetch(url, want_body=False):
    """GET url. Returns (status, content_type, body, error)."""
    req = urllib.request.Request(url, method="GET", headers={"User-Agent": USER_AGENT})
    try:
        resp = _opener.open(req, timeout=TIMEOUT)
    except urllib.error.HTTPError as e:
        resp = e
    except Exception as e:  # network errors, bad URLs
        return None, "", "", f"{type(e).__name__}: {e}"
    try:
        status = resp.status if hasattr(resp, "status") else resp.code
        ctype = resp.headers.get("Content-Type", "") or ""
        body = ""
        if want_body:
            body = resp.read().decode("utf-8", errors="replace")
        return status, ctype, body, None
    except Exception as e:
        return None, "", "", f"{type(e).__name__}: {e}"
    finally:
        resp.close()


def media_ok(ctype, expected):
    """Exact media type match: ignore only ';' parameters such as charset."""
    return ctype.split(";", 1)[0].strip().lower() == expected


def report(ok, name, url, status, ctype, note=""):
    line = f"{'PASS' if ok else 'FAIL'} {name} {url} status={status} content-type={ctype}"
    if note:
        line += f" ({note})"
    print(line)
    return ok


def simple_check(name, url, expect_status, expect_type, body_text=None):
    status, ctype, body, err = fetch(url, want_body=body_text is not None)
    if err:
        return report(False, name, url, "error", "", err)
    if status != expect_status:
        return report(False, name, url, status, ctype, f"expected status {expect_status}")
    if not media_ok(ctype, expect_type):
        return report(False, name, url, status, ctype, f"expected content-type {expect_type}")
    if body_text is not None and body_text not in body:
        return report(False, name, url, status, ctype, f"body missing {body_text!r}")
    return report(True, name, url, status, ctype)


def vizneo_blog_check(vizneo):
    name = "vizneo-blog-not-served"
    ref_url = vizneo + "/this-path-does-not-exist-smoke"
    url = vizneo + "/blog"
    rs, rc, _, rerr = fetch(ref_url)
    if rerr:
        return report(False, name, ref_url, "error", "", f"reference request failed: {rerr}")
    status, ctype, _, err = fetch(url)
    if err:
        return report(False, name, url, "error", "", err)
    same = status == rs and ctype.strip().lower() == rc.strip().lower()
    return report(same, name, url, status, ctype,
                  "" if same else f"differs from unknown path: status={rs} content-type={rc}")


def main(argv=None):
    p = argparse.ArgumentParser(description="Read-only bot blog smoke checks.")
    p.add_argument("base_url")
    p.add_argument("--vizneo-url", default=DEFAULT_VIZNEO_URL)
    args = p.parse_args(argv)
    base = args.base_url.rstrip("/")
    vizneo = args.vizneo_url.rstrip("/")
    for u in (base, vizneo):
        if not u.startswith(("http://", "https://")):
            p.error(f"URL must start with http:// or https://: {u}")

    results = [
        simple_check("blog-index", base + "/blog", EXPECT_BLOG_STATUS, "text/html", HEADING_TEXT),
        simple_check("blog-unknown-slug", base + "/blog/this-slug-does-not-exist-smoke",
                     EXPECT_BLOG_MISSING_STATUS, "text/html"),
        vizneo_blog_check(vizneo),
        simple_check("vizneo-writing", vizneo + "/writing", EXPECT_VIZNEO_WRITING_STATUS, "text/html"),
    ]
    failed = results.count(False)
    print(f"SUMMARY {len(results) - failed}/{len(results)} passed" + ("" if not failed else f", {failed} failed"))
    return 0 if not failed else 1


if __name__ == "__main__":
    sys.exit(main())
