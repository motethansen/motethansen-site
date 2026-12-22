import test from "node:test";
import assert from "node:assert/strict";
import { PAGE_SIZE, parsePageParam, computePager, pageHref, decidePageAction, renderPagerHtml } from "../src/lib/pager.js";

const esc = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const html = (page, rows) => renderPagerHtml({ pager: computePager({ page, rows }), basePath: "/blog", escapeHtml: esc });

test("PAGE_SIZE is 10", () => assert.equal(PAGE_SIZE, 10));

test("parsePageParam accepts plain positive decimals", () => {
  assert.equal(parsePageParam("1"), 1);
  assert.equal(parsePageParam("2"), 2);
  assert.equal(parsePageParam("10"), 10);
});

test("parsePageParam rejects everything else", () => {
  for (const bad of ["", "0", "-1", "1.5", "2abc", " 2", "2 ", "02", "1e3", "+1", "abc", "99999999999999999999", null, undefined, 3]) {
    assert.equal(parsePageParam(bad), null, JSON.stringify(bad));
  }
});

// rows = what the query (LIMIT 11 at offset (page-1)*10) returned for that page.
test("computePager asks for pageSize + 1 rows and never for a total", () => {
  const p = computePager({ page: 3, rows: 11 });
  assert.equal(p.offset, 20);
  assert.equal(p.fetchLimit, 11);
  assert.equal("totalPages" in p, false);
});

test("0 rows on page 1: legal empty state, no links", () => {
  const p = computePager({ page: 1, rows: 0 });
  assert.equal(p.empty, true);
  assert.equal(p.hasOlder, false);
  assert.equal(p.hasNewer, false);
  assert.equal(html(1, 0), "");
});

test("10 rows: no Older (the 11th row is what says there is more)", () => {
  assert.equal(computePager({ page: 1, rows: 10 }).hasOlder, false);
  assert.equal(html(1, 10), "");
  assert.equal(computePager({ page: 1, rows: 11 }).hasOlder, true);
});

test("11 posts: page 1 fetches 11 rows (Older), page 2 fetches 1 (Newer only)", () => {
  const p1 = computePager({ page: 1, rows: 11 });
  const p2 = computePager({ page: 2, rows: 1 });
  assert.equal(p2.offset, 10);
  assert.equal(p1.hasOlder, true);
  assert.equal(p1.hasNewer, false);
  assert.equal(p2.hasOlder, false);
  assert.equal(p2.hasNewer, true);
  assert.equal(p1.olderPage, 2);
  assert.equal(p2.newerPage, 1);
  const h1 = html(1, 11), h2 = html(2, 1);
  assert.match(h1, /rel="next"/);
  assert.doesNotMatch(h1, /rel="prev"/);
  assert.match(h2, /rel="prev"/);
  assert.doesNotMatch(h2, /rel="next"/);
});

test("21 posts: page 2 fetches 11 rows and has both links, page 3 only Newer", () => {
  const mid = computePager({ page: 2, rows: 11 });
  assert.equal(mid.hasOlder, true);
  assert.equal(mid.hasNewer, true);
  assert.equal(mid.olderPage, 3);
  assert.equal(mid.newerPage, 1);
  assert.equal(computePager({ page: 3, rows: 1 }).offset, 20);
  assert.equal(computePager({ page: 3, rows: 1 }).hasOlder, false);
  assert.match(html(2, 11), /rel="next".*rel="prev"/);
});

test("page 1 redirects to the base path", () => {
  assert.deepEqual(decidePageAction({ rawPage: "1" }), { action: "redirect-first" });
});

test("page 0, negative, non-numeric and leading zero are not-found", () => {
  for (const raw of ["0", "-1", "abc", "1.5", "02", ""]) {
    assert.deepEqual(decidePageAction({ rawPage: raw }), { action: "not-found" }, raw);
  }
});

test("a valid page number is queried (range is decided by the rows, not here)", () => {
  assert.deepEqual(decidePageAction({ rawPage: "3" }), { action: "query", page: 3 });
  assert.deepEqual(decidePageAction({ rawPage: "99" }), { action: "query", page: 99 });
});

test("hrefs", () => {
  assert.equal(pageHref("/blog", 1), "/blog");
  assert.equal(pageHref("/blog", 2), "/blog/page/2");
  const h = html(2, 11);
  assert.match(h, /<nav class="pager" aria-label="Pagination">/);
  assert.match(h, /<a rel="next" href="\/blog\/page\/3">Older<\/a>/);
  assert.match(h, /<a rel="prev" href="\/blog">Newer<\/a>/);
  assert.match(html(3, 1), /<a rel="prev" href="\/blog\/page\/2">Newer<\/a>/);
});

test("renderPagerHtml escapes the base path", () => {
  const h = renderPagerHtml({ pager: computePager({ page: 1, rows: 11 }), basePath: '/a"b', escapeHtml: esc });
  assert.match(h, /href="\/a&quot;b\/page\/2"/);
});
