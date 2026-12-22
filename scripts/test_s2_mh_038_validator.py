"""S-2 / MH-038 AC5 (independent): Python jsonschema vs the JS validateDraft, fixture by fixture."""
import copy
import json
import pathlib
import subprocess

import pytest

jsonschema = pytest.importorskip("jsonschema")

ROOT = pathlib.Path(__file__).resolve().parent.parent
FEED = ROOT / "tests" / "fixtures" / "site-feed"
POSTS = sorted((FEED / "posts").glob("*.json"))

JS = (
    "import {validateDraft} from %r; import fs from 'node:fs';"
    "const o={};for(const f of process.argv.slice(1)){o[f]=validateDraft(JSON.parse(fs.readFileSync(f,'utf8'))).ok}"
    "console.log(JSON.stringify(o))" % (ROOT / "src" / "botblog" / "validate.js").as_uri()
)


def schema():
    s = copy.deepcopy(json.loads((FEED / "post.v1.json").read_text()))
    s["required"].remove("approved_at")
    return s


def drop_unknown(doc):
    """docs/bot-blog.md section 3, rule 2 (MH-043): unknown top-level and nested fields are accepted and dropped before validation."""
    if not isinstance(doc, dict):
        return doc
    props = json.loads((FEED / "post.v1.json").read_text())["properties"]
    out = {k: v for k, v in doc.items() if k in props}
    cit = props["citations"]["items"]["properties"]
    if isinstance(out.get("citations"), list):
        out["citations"] = [{k: v for k, v in c.items() if k in cit} if isinstance(c, dict) else c for c in out["citations"]]
    img = props["image"].get("properties") or next(
        (o["properties"] for o in props["image"].get("oneOf", props["image"].get("anyOf", [])) if "properties" in o), None)
    if isinstance(out.get("image"), dict) and img:
        out["image"] = {k: v for k, v in out["image"].items() if k in img}
    return out


def js_ok():
    out = subprocess.run(["node", "--input-type=module", "-e", JS, *map(str, POSTS)],
                         check=True, capture_output=True, text=True, timeout=60).stdout
    return json.loads(out)


def test_fixtures_exist():
    assert POSTS


@pytest.mark.parametrize("path", POSTS, ids=lambda p: p.name)
def test_agrees_with_jsonschema(path):
    v = jsonschema.Draft202012Validator(schema(), format_checker=jsonschema.FormatChecker())
    py = v.is_valid(drop_unknown(json.loads(path.read_text())))
    assert js_ok()[str(path)] == py


def test_samples_valid_in_schema():
    v = jsonschema.Draft202012Validator(schema())
    assert v.is_valid(json.loads((FEED / "posts" / "central-bank-tour-example.json").read_text()))
