import test from "node:test";
import assert from "node:assert/strict";
import { PAGE_SIZE, parsePageParam, computePager, pageHref, decidePageAction, renderPagerHtml } from "../src/lib/pager.js";

const esc = s => String(s).replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
const html = (total, page) => renderPagerHtml({ pager: computePager({ total, page }), basePath: "/blog", escapeHtml: esc });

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

test("0 posts: one legal empty page, no links", () => {
  const p = computePager({ total: 0, page: 1 });
  assert.equal(p.totalPages, 0);
  assert.equal(p.inRange, true);
  assert.equal(p.hasOlder, false);
  assert.equal(p.hasNewer, false);
  assert.equal(html(0, 1), "");
  assert.deepEqual(decidePageAction({ rawPage: "2", total: 0 }), { action: "not-found" });
  assert.equal(computePager({ total: 0, page: 2 }).inRange, false);
});

test("1 post: one page", () => {
  const p = computePager({ total: 1, page: 1 });
  assert.equal(p.totalPages, 1);
  assert.equal(p.offset, 0);
  assert.equal(p.limit, 10);
  assert.equal(p.hasOlder, false);
  assert.equal(html(1, 1), "");
});

test("exactly 10 posts: one page, no Older", () => {
  const p = computePager({ total: 10, page: 1 });
  assert.equal(p.totalPages, 1);
  assert.equal(p.hasOlder, false);
  assert.equal(html(10, 1), "");
  assert.deepEqual(decidePageAction({ rawPage: "2", total: 10 }), { action: "not-found" });
});

test("11 posts: page 2 has 1 post; Older only on page 1, Newer only on page 2", () => {
  const p1 = computePager({ total: 11, page: 1 });
  const p2 = computePager({ total: 11, page: 2 });
  assert.equal(p1.totalPages, 2);
  assert.equal(p2.offset, 10);
  assert.equal(Math.min(p2.limit, 11 - p2.offset), 1);
  assert.equal(p1.hasOlder, true);
  assert.equal(p1.hasNewer, false);
  assert.equal(p2.hasOlder, false);
  assert.equal(p2.hasNewer, true);
  assert.equal(p1.olderPage, 2);
  assert.equal(p2.newerPage, 1);
  const h1 = html(11, 1), h2 = html(11, 2);
  assert.match(h1, /rel="next"/);
  assert.doesNotMatch(h1, /rel="prev"/);
  assert.match(h2, /rel="prev"/);
  assert.doesNotMatch(h2, /rel="next"/);
});

test("20 and 21 posts", () => {
  assert.equal(computePager({ total: 20, page: 1 }).totalPages, 2);
  assert.equal(computePager({ total: 20, page: 2 }).hasOlder, false);
  assert.equal(computePager({ total: 21, page: 1 }).totalPages, 3);
  const mid = computePager({ total: 21, page: 2 });
  assert.equal(mid.hasOlder, true);
  assert.equal(mid.hasNewer, true);
  assert.equal(mid.olderPage, 3);
  assert.equal(mid.newerPage, 1);
  assert.equal(computePager({ total: 21, page: 3 }).offset, 20);
  assert.match(html(21, 2), /rel="next".*rel="prev"/);
});

test("page 1 redirects to the base path", () => {
  assert.deepEqual(decidePageAction({ rawPage: "1", total: 25 }), { action: "redirect-first" });
  assert.deepEqual(decidePageAction({ rawPage: "1", total: 0 }), { action: "redirect-first" });
});

test("page 0, negative, non-numeric and out-of-range are not-found", () => {
  for (const raw of ["0", "-1", "abc", "1.5", "02", "", "4"]) {
    assert.deepEqual(decidePageAction({ rawPage: raw, total: 21 }), { action: "not-found" }, raw);
  }
});

test("valid page renders", () => {
  const d = decidePageAction({ rawPage: "3", total: 21 });
  assert.equal(d.action, "render");
  assert.equal(d.pager.page, 3);
  assert.equal(d.pager.inRange, true);
});

test("hrefs", () => {
  assert.equal(pageHref("/blog", 1), "/blog");
  assert.equal(pageHref("/blog", 2), "/blog/page/2");
  const h = html(21, 2);
  assert.match(h, /<nav class="pager" aria-label="Pagination">/);
  assert.match(h, /<a rel="next" href="\/blog\/page\/3">Older<\/a>/);
  assert.match(h, /<a rel="prev" href="\/blog">Newer<\/a>/);
  assert.match(html(21, 3), /<a rel="prev" href="\/blog\/page\/2">Newer<\/a>/);
});

test("renderPagerHtml escapes the base path", () => {
  const h = renderPagerHtml({ pager: computePager({ total: 11, page: 1 }), basePath: '/a"b', escapeHtml: esc });
  assert.match(h, /href="\/a&quot;b\/page\/2"/);
});
