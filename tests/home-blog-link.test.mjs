import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const html = readFileSync(new URL("../public/index.html", import.meta.url), "utf8");
const region = (open, close) => {
  const start = html.indexOf(open);
  const end = html.indexOf(close, start);
  assert.ok(start >= 0 && end > start, `${open} region found`);
  return html.slice(start, end);
};
const blogAnchors = chunk => [...chunk.matchAll(/<a\b[^>]*href="\/blog"[^>]*>[\s\S]*?<\/a>/g)].map(m => m[0]);

for (const [name, open, close] of [["nav", "<nav", "</nav>"], ["footer", "<footer", "</footer>"]]) {
  test(`home page ${name} has exactly one /blog link`, () => {
    const links = blogAnchors(region(open, close));
    assert.equal(links.length, 1);
    assert.match(links[0], /^<a href="\/blog">Blog<\/a>$/);
    assert.doesNotMatch(links[0], /target\s*=/);
  });
}

test("existing nav anchors are still present", () => {
  const nav = region("<nav", "</nav>");
  for (const id of ["projects", "refteam", "research", "writing"]) assert.ok(nav.includes(`href="#${id}"`), id);
});
