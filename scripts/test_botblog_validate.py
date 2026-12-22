"""AC5: the JS draft validator and the pinned post.v1 JSON Schema must agree on every fixture."""
import copy
import json
import pathlib
import subprocess

import pytest

jsonschema = pytest.importorskip("jsonschema", reason="Python package jsonschema is not installed in this interpreter")

ROOT = pathlib.Path(__file__).resolve().parent.parent
FEED = ROOT / "tests" / "fixtures" / "site-feed"
POSTS = FEED / "posts"
CLI = ROOT / "tests" / "botblog-validate-cli.mjs"


def draft_schema():
    schema = json.loads((FEED / "post.v1.json").read_text(encoding="utf-8"))
    schema = copy.deepcopy(schema)
    schema["required"] = [k for k in schema["required"] if k != "approved_at"]  # documented draft relaxation
    return schema


def js_results():
    out = subprocess.run(["node", str(CLI), str(POSTS)], check=True, capture_output=True, text=True, timeout=60).stdout
    return json.loads(out)


def drop_unknown(doc):
    """docs/bot-blog.md section 3, rule 2 (MH-043): unknown fields are accepted and dropped before validation."""
    if not isinstance(doc, dict):
        return doc
    schema = json.loads((FEED / "post.v1.json").read_text(encoding="utf-8"))
    props = schema["properties"]
    out = {k: v for k, v in doc.items() if k in props}
    cit = props["citations"]["items"]["properties"]
    if isinstance(out.get("citations"), list):
        out["citations"] = [{k: v for k, v in c.items() if k in cit} if isinstance(c, dict) else c for c in out["citations"]]
    img = props["image"].get("properties") or next((o["properties"] for o in props["image"].get("oneOf", props["image"].get("anyOf", [])) if "properties" in o), None)
    if isinstance(out.get("image"), dict) and img:
        out["image"] = {k: v for k, v in out["image"].items() if k in img}
    return out


FIXTURES = sorted(p.name for p in POSTS.glob("*.json"))


def test_fixtures_present():
    assert any(n.startswith("synthetic-invalid") for n in FIXTURES)
    assert any(n.startswith("synthetic-valid") for n in FIXTURES)


@pytest.mark.parametrize("name", FIXTURES)
def test_js_and_schema_agree(name):
    validator = jsonschema.Draft202012Validator(draft_schema())
    doc = json.loads((POSTS / name).read_text(encoding="utf-8"))
    schema_ok = validator.is_valid(drop_unknown(doc))
    js = js_results()[name]
    assert js["ok"] == schema_ok, f"{name}: js={js} schema errors={[e.message for e in validator.iter_errors(doc)]}"
    if name.startswith("synthetic-invalid"):
        assert not schema_ok and js["codes"]
    if name.startswith("synthetic-valid") or name == "central-bank-tour-example.json":
        assert schema_ok and js["codes"] == []
