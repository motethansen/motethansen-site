// The repository is public. No tracked file may hold an IPv4 address or the name of one of
// our machines, and nothing under .wrangler may be tracked.
// Failures name the file and line only, never the matched text.
// Names and allowed addresses are assembled from fragments so this file does not flag itself.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const NAMES = [["mac", "mini"], ["mac", "book"], ["think", "pad"], ["wd", "ubuntu"]];
// Only a letter or digit on either side hides a name; "_" does not, so config keys are caught.
const ALTERNATIVES = NAMES.map((parts) => parts.join("[-_ ]?")).join("|");
const NAME = new RegExp(`(?<![A-Za-z0-9])(?:${ALTERNATIVES})(?![A-Za-z0-9])`, "i");
// Not part of a longer digit or dotted run (browser builds, five-part versions).
const IPV4 = /(?<!\d)(?<!\d\.)\d{1,3}(?:\.\d{1,3}){3}(?!\d|\.\d)/g;

const ip = (...octets) => octets.join(".");
const LOOPBACK = ip(127, 0, 0, 1);
const LINK_LOCAL_METADATA = ip(169, 254, 169, 254);
const DUMMY_CLIENT = ip(1, 2, 3, 4);

// Allowed addresses, by file and exact value.
const ALLOWED_ADDRESSES = [
  { file: "tests/admin.test.mjs", values: [DUMMY_CLIENT], reason: "made-up client address for the sign-in throttle" },
  { file: "tests/turnstile.test.mjs", values: [DUMMY_CLIENT], reason: "made-up client address sent to the fake verifier" },
  { file: "tests/articles.test.mjs", values: [ip(9, 9, 9, 9), ip(8, 8, 8, 8)], reason: "made-up client addresses for the throttle" },
  { file: "tests/articles.test.mjs", values: [LINK_LOCAL_METADATA], reason: "hostile URL the image import must refuse" },
  { file: "tests/s-11-mh-038-smoke-acceptance.test.mjs", values: [LOOPBACK], reason: "loopback test server" },
  { file: "tests/smoke-botblog.test.mjs", values: [LOOPBACK], reason: "loopback test server" },
];

// These tests hold detectors: regex literals that list names as alternatives. Only such a
// literal is ignored; a name anywhere else in the same file still fails.
const DETECTOR = /\/(?:\\.|[^/\\\n])*\|(?:\\.|[^/\\\n])*\/i/g;
const ALLOWED_DETECTORS = [
  { file: "tests/mh-038-bot-blog.test.mjs", reason: "public-doc leak detector" },
  { file: "tests/s-1-bot-blog-validation.test.mjs", reason: "public-doc leak detector" },
  { file: "tests/s-1-mh-038-acceptance.test.mjs", reason: "public-doc leak detector" },
  { file: "tests/s-1-mh-038-design-note.test.mjs", reason: "public-doc leak detector" },
];

const tracked = () =>
  execFileSync("git", ["ls-files", "-z"], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\0")
    .filter(Boolean);

function read(file) {
  const full = path.join(ROOT, file);
  try {
    return fs.lstatSync(full).isSymbolicLink() ? fs.readlinkSync(full) : fs.readFileSync(full, "latin1");
  } catch (error) {
    if (error.code === "ENOENT") return ""; // deleted, deletion not yet staged
    throw error;
  }
}

// "file:line" for every line the check matches; line 0 means the file's own path.
function offences(matches) {
  const found = [];
  for (const file of tracked()) {
    [file, ...read(file).split("\n")].forEach((line, number) => {
      if (matches(file, line)) found.push(`${file}:${number}`);
    });
  }
  return found;
}

const report = (what, found) => `${what} in:\n  ${found.join("\n  ")}`;

test("no tracked file holds an IPv4 address", () => {
  const found = offences((file, line) =>
    (line.match(IPV4) ?? []).some(
      (address) =>
        address.split(".").every((octet) => Number(octet) <= 255) &&
        !ALLOWED_ADDRESSES.some((entry) => entry.file === file && entry.values.includes(address)),
    ),
  );
  assert.ok(found.length === 0, report("IPv4 address", found));
});

test("the name pattern catches underscore-joined names but not letters inside a word", () => {
  for (const parts of NAMES) {
    for (const name of [parts.join(""), parts.join("-"), parts.join("_").toUpperCase()]) {
      assert.ok(NAME.test(`HOST_${name}`), "name preceded by HOST_");
      assert.ok(NAME.test(`${name}_host`), "name followed by _host");
      assert.ok(!NAME.test(`un${name}ish`), "letters inside a longer word");
    }
  }
});

test("no tracked file holds a machine name", () => {
  const found = offences((file, line) =>
    NAME.test(ALLOWED_DETECTORS.some((entry) => entry.file === file) ? line.replace(DETECTOR, "") : line),
  );
  assert.ok(found.length === 0, report("machine name", found));
});

test("no .wrangler file is tracked", () => {
  const found = tracked().filter((file) => file.split("/").includes(".wrangler"));
  assert.ok(found.length === 0, `${found.length} tracked file(s) under .wrangler; run git rm --cached on them`);
});
