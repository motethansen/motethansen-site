#!/usr/bin/env bash
# Run every check for this repository on your own machine.
#
# Usage:    bash scripts/ci.sh
#
# Dependencies (this script installs nothing):
#   Node 22.13 or later
#   npm install -g wrangler
#   (cd workers/articles && npm install)
#   python3 -m pip install pytest jsonschema
#   Optional: Chromium or Chrome, for the /admin browser tests
#
# Ends with one "ci:" result line per suite and one overall line.
# Exit status is 0 only if both suites ran and passed.
# No "set -e": a failure must not stop the second suite or the summary.

unset CDPATH
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd) || exit 1
cd "$root" || exit 1

unset CLOUDFLARE_API_TOKEN CLOUDFLARE_API_KEY CLOUDFLARE_EMAIL CLOUDFLARE_ACCOUNT_ID
export WRANGLER_SEND_METRICS=false
export PATH="$root/workers/articles/node_modules/.bin:$PATH"

# --- tools ------------------------------------------------------------------

node_missing=""
python_missing=""

# missing <name> <hint>
missing() {
  echo "Missing tool: $1 (install: $2)"
}
need_node() {
  missing "$1" "$2"
  node_missing="${node_missing:+$node_missing, }$1"
}

if ! command -v node >/dev/null 2>&1; then
  need_node "node" "Node 22.13 or later"
elif ! node -e "require('node:sqlite')" >/dev/null 2>&1; then
  need_node "node:sqlite" "Node 22.13 or later"
fi
if ! wrangler --version >/dev/null 2>&1; then
  need_node "wrangler" "npm install -g wrangler"
fi
if [ ! -e workers/articles/node_modules/markdown-it ]; then
  need_node "markdown-it" "(cd workers/articles && npm install)"
fi
if ! command -v python3 >/dev/null 2>&1; then
  # Both suites need python3: some Node tests spawn it.
  need_node "python3" "install Python 3"
  python_missing="python3"
fi
if ! python3 -c 'import pytest' >/dev/null 2>&1; then
  missing "pytest" "python3 -m pip install pytest"
  python_missing="${python_missing:+$python_missing, }pytest"
fi
# Some tests importorskip it, so without it they would be skipped and still pass.
if ! python3 -c 'import jsonschema' >/dev/null 2>&1; then
  missing "jsonschema" "python3 -m pip install jsonschema"
  python_missing="${python_missing:+$python_missing, }jsonschema"
fi

# Optional, never a missing tool. Same search order as
# tests/s-5-mh-040b-independent.test.mjs; keep the two in step.
have_browser() {
  [ -n "$CHROME_PATH" ] && [ -e "$CHROME_PATH" ] && return 0
  local cache bin
  for cache in "$HOME/Library/Caches/ms-playwright" "$HOME/.cache/ms-playwright"; do
    for bin in "$cache"/chromium_headless_shell-*/*/chrome-headless-shell \
      "$cache"/chromium-*/*/"Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing" \
      "$cache"/chromium-*/*/chrome; do
      [ -e "$bin" ] && return 0
    done
  done
  for bin in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" \
    /usr/bin/chromium /usr/bin/google-chrome; do
    [ -e "$bin" ] && return 0
  done
  return 1
}
if have_browser; then
  echo "browser: found"
else
  echo "browser: not found (admin UI tests are skipped; set CHROME_PATH or install Chromium)"
fi

log=$(mktemp "${TMPDIR:-/tmp}/ci-log.XXXXXX") || exit 1
ran=$(mktemp "${TMPDIR:-/tmp}/ci-ran.XXXXXX") || exit 1
trap 'rm -f "$log" "$ran"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

total_pass=0
total_fail=0
total_skipped=0
skips=""

# --- Node suite -------------------------------------------------------------

# Last "# <name> <number>" summary line in the TAP log, or nothing.
tap_count() {
  sed -n "s/^# $1 \([0-9][0-9]*\).*/\1/p" "$log" | tail -n 1
}

if [ -n "$node_missing" ]; then
  node_ok=0
  node_line="ci: node fail (pass=0 fail=0 skipped=0; not run: missing $node_missing)"
else
  files=()
  while IFS= read -r file; do
    files[${#files[@]}]=$file
  done < <(find tests -name node_modules -prune -o -type f -name '*.test.mjs' -print | LC_ALL=C sort)

  if [ "${#files[@]}" -eq 0 ]; then
    node_ok=0
    node_line="ci: node fail (files=0 pass=0 fail=0 skipped=0)"
    echo "No Node test files found under tests/."
  else
    echo "== Node tests (${#files[@]} files)"
    # Node 22 reads file arguments as glob patterns and silently drops one that
    # matches nothing. "?" matches any one character, the literal one included.
    patterns=()
    for file in "${files[@]}"; do
      patterns[${#patterns[@]}]=$(printf '%s\n' "$file" | sed 's/[][*?{}()\\]/?/g')
    done

    # Each test file runs in its own process; this preload records which started.
    record="data:text/javascript,import{appendFileSync}from'node:fs';import{relative}from'node:path';"
    record+="if(process.argv[1])appendFileSync(process.env.CI_RAN_LOG,relative(process.cwd(),process.argv[1])+'\\n')"

    CI_RAN_LOG="$ran" node --import "$record" --test --test-reporter=tap "${patterns[@]}" 2>&1 | tee "$log"
    status=${PIPESTATUS[0]}

    not_run=0
    for file in "${files[@]}"; do
      if ! grep -Fxq -- "$file" "$ran"; then
        echo "Not run by Node: $file"
        not_run=$(( not_run + 1 ))
      fi
    done

    pass=$(tap_count pass)
    fail=$(tap_count fail)
    cancelled=$(tap_count cancelled)
    skipped=$(tap_count skipped)
    pass=${pass:-0}
    fail=$(( ${fail:-0} + ${cancelled:-0} ))
    skipped=${skipped:-0}
    skips=$(grep '# SKIP' "$log")

    if [ "$status" -eq 0 ] && [ "$not_run" -eq 0 ]; then node_ok=1; result=pass; else node_ok=0; result=fail; fi
    node_line="ci: node $result (files=${#files[@]} pass=$pass fail=$fail skipped=$skipped"
    if [ "$not_run" -ne 0 ]; then node_line="$node_line; not run: $not_run files"; fi
    node_line="$node_line)"
    total_pass=$(( total_pass + pass ))
    total_fail=$(( total_fail + fail ))
    total_skipped=$(( total_skipped + skipped ))
  fi
fi

# --- Python suite -----------------------------------------------------------

# Number before <word> in the pytest summary line held in $summary.
py_count() {
  n=$(printf '%s\n' "$summary" | sed -n "s/.*[^0-9]\([0-9][0-9]*\) $1.*/\1/p")
  echo "${n:-0}"
}

if [ -n "$python_missing" ]; then
  python_ok=0
  python_line="ci: python fail (pass=0 fail=0 skipped=0; not run: missing $python_missing)"
else
  echo "== Python tests"
  PYTHONDONTWRITEBYTECODE=1 PY_COLORS=0 python3 -m pytest scripts -rs -p no:cacheprovider 2>&1 | tee "$log"
  status=${PIPESTATUS[0]}

  # The leading space lets py_count match a number at the start of the line.
  summary=" $(grep -E '(passed|failed|skipped|errors?|no tests ran|deselected|xfailed|xpassed|warnings?).* in [0-9.]+s' "$log" | tail -n 1)"
  pass=$(py_count passed)
  fail=$(( $(py_count failed) + $(py_count error) ))
  skipped=$(py_count skipped)

  if [ "$status" -eq 0 ]; then python_ok=1; result=pass; else python_ok=0; result=fail; fi
  python_line="ci: python $result (pass=$pass fail=$fail skipped=$skipped)"
  total_pass=$(( total_pass + pass ))
  total_fail=$(( total_fail + fail ))
  total_skipped=$(( total_skipped + skipped ))
fi

# --- summary ----------------------------------------------------------------

echo
if [ -n "$node_missing" ]; then
  echo "Skipped Node tests: unknown, the Node suite did not run."
elif [ -n "$skips" ]; then
  echo "Skipped Node tests:"
  printf '%s\n' "$skips" | sed 's/^/  /'
else
  echo "Skipped Node tests: none"
fi

if [ "$node_ok" -eq 1 ] && [ "$python_ok" -eq 1 ]; then
  overall=pass
  code=0
else
  overall=fail
  code=1
fi
echo "$node_line"
echo "$python_line"
echo "ci: overall $overall (pass=$total_pass fail=$total_fail skipped=$total_skipped)"
exit "$code"
