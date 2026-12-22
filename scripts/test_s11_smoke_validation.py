"""Independent acceptance tests for S-11 (MH-038): scripts/smoke_botblog.py.
Black box: runs the script as a subprocess against local stub servers; only loopback is contacted."""
import subprocess
import sys
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / "scripts" / "smoke_botblog.py"
HTML = "text/html; charset=utf-8"


def serve(routes, log):
    """routes: path -> (status, content-type); a path ending in '*' is a prefix match; default 404 html."""
    class H(BaseHTTPRequestHandler):
        def _do(self):
            log.append((self.command, self.path, dict(self.headers)))
            hit = routes.get(self.path)
            if hit is None:
                for k, v in routes.items():
                    if k.endswith("*") and self.path.startswith(k[:-1]):
                        hit = v
                        break
            status, ctype = hit or (404, HTML)
            body = b"<html><h1>Bot blog</h1></html>"
            self.send_response(status)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(body)
        do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = do_PATCH = _do

        def log_message(self, *a):
            pass
    srv = HTTPServer(("127.0.0.1", 0), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, f"http://127.0.0.1:{srv.server_port}"


def run(site_routes, viz_routes):
    slog, vlog = [], []
    s, surl = serve(site_routes, slog)
    v, vurl = serve(viz_routes, vlog)
    try:
        p = subprocess.run([sys.executable, "-I", str(SCRIPT), surl, "--vizneo-url", vurl],
                           capture_output=True, text=True, timeout=60)
    finally:
        s.shutdown(); v.shutdown()
    return p, slog, vlog


GOOD_SITE = {"/blog": (200, HTML)}
GOOD_VIZ = {"/blog": (404, HTML), "/writing": (200, HTML), "/writing/": (200, HTML)}


def test_all_good_exits_zero_and_hits_expected_paths():
    p, slog, vlog = run(GOOD_SITE, GOOD_VIZ)
    assert p.returncode == 0, p.stdout + p.stderr
    assert any(pth.rstrip("/").startswith("/blog") and pth.rstrip("/") == "/blog" for _, pth, _ in slog)
    assert any(pth.startswith("/blog/") and pth != "/blog/" for _, pth, _ in slog), "a 404 slug is requested"
    vp = {pth.rstrip("/") for _, pth, _ in vlog}
    assert "/blog" in vp and "/writing" in vp


def test_read_only_get_only_no_credentials():
    p, slog, vlog = run(GOOD_SITE, GOOD_VIZ)
    assert p.returncode == 0
    for m, pth, h in slog + vlog:
        assert m == "GET", (m, pth)
        low = {k.lower() for k in h}
        assert not low & {"authorization", "cookie", "x-api-key"}, h


def test_blog_wrong_status_fails():
    p, *_ = run({"/blog": (500, HTML)}, GOOD_VIZ)
    assert p.returncode != 0


def test_blog_wrong_content_type_fails():
    p, *_ = run({"/blog": (200, "application/json")}, GOOD_VIZ)
    assert p.returncode != 0


def test_404_slug_returning_200_html_fails():
    # Pages answers unknown paths with 200 text/html; that must be flagged
    p, *_ = run({"/blog": (200, HTML), "/blog/*": (200, HTML)}, GOOD_VIZ)
    assert p.returncode != 0


def test_404_slug_wrong_content_type_fails():
    p, *_ = run({"/blog": (200, HTML), "/blog/*": (404, "application/json")}, GOOD_VIZ)
    assert p.returncode != 0


def test_vizneo_blog_mismatch_fails():
    p, *_ = run(GOOD_SITE, {**GOOD_VIZ, "/blog": (200, HTML)})
    assert p.returncode != 0


def test_vizneo_writing_mismatch_fails():
    p, *_ = run(GOOD_SITE, {**GOOD_VIZ, "/writing": (404, HTML), "/writing/": (404, HTML)})
    assert p.returncode != 0


def test_unreachable_site_fails():
    v, vurl = serve(GOOD_VIZ, [])
    try:
        p = subprocess.run([sys.executable, "-I", str(SCRIPT), "http://127.0.0.1:9", "--vizneo-url", vurl],
                           capture_output=True, text=True, timeout=60)
    finally:
        v.shutdown()
    assert p.returncode != 0


def test_deploy_notes_reference_script_not_manual_checklist():
    doc = (ROOT / "docs" / "bot-blog-deploy.md").read_text()
    assert "smoke_botblog" in doc
    assert "<base-url>" in doc or "base" in doc
