// Helper for scripts/test_botblog_validate.py: prints {"<file>": {ok, codes}} for every JSON file in a directory.
// Usage: node tests/botblog-validate-cli.mjs <dir>
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { validateDraft } from "../src/botblog/validate.js";

const dir = process.argv[2];
const out = {};
for (const f of readdirSync(dir).filter(n => n.endsWith(".json")).sort()) {
  const r = validateDraft(JSON.parse(readFileSync(join(dir, f), "utf8")));
  out[f] = { ok: r.ok, codes: r.errors.map(e => e.code) };
}
console.log(JSON.stringify(out));
