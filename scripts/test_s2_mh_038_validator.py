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


def js_ok():
    out = subprocess.run(["node", "--input-type=module", "-e", JS, *map(str, POSTS)],
                         check=True, capture_output=True, text=True, timeout=60).stdout
    return json.loads(out)


def test_fixtures_exist():
    assert POSTS


@pytest.mark.parametrize("path", POSTS, ids=lambda p: p.name)
def test_agrees_with_jsonschema(path):
    v = jsonschema.Draft202012Validator(schema(), format_checker=jsonschema.FormatChecker())
    py = v.is_valid(json.loads(path.read_text()))
    assert js_ok()[str(path)] == py


def test_samples_valid_in_schema():
    v = jsonschema.Draft202012Validator(schema())
    assert v.is_valid(json.loads((FEED / "posts" / "central-bank-tour-example.json").read_text()))
