// Dependency-free pager helper (no Node built-ins, safe in a Worker). Pages are numbered from 1, newest first:
// "Older" goes to a higher page number, "Newer" to a lower one. Page 1 lives at basePath itself (e.g. /blog).

export const PAGE_SIZE = 10;

const MAX_PAGE_DIGITS = 9;

// Plain decimal digits only, no leading zero, no sign/space/exponent/fraction. Returns an integer >= 1 or null.
export function parsePageParam(raw) {
  if (typeof raw !== "string") return null;
  if (!/^[1-9][0-9]*$/.test(raw)) return null;
  if (raw.length > MAX_PAGE_DIGITS) return null;
  return Number(raw);
}

export function computePager({ total, page, pageSize = PAGE_SIZE }) {
  const totalPages = total > 0 ? Math.ceil(total / pageSize) : 0;
  const inRange = total > 0 ? page >= 1 && page <= totalPages : page === 1;
  const hasOlder = page < totalPages;
  const hasNewer = page > 1;
  return {
    page,
    pageSize,
    totalPages,
    offset: (page - 1) * pageSize,
    limit: pageSize,
    hasOlder,
    hasNewer,
    olderPage: hasOlder ? page + 1 : null,
    newerPage: hasNewer ? page - 1 : null,
    inRange,
  };
}

export function pageHref(basePath, n) {
  return n === 1 ? basePath : `${basePath}/page/${n}`;
}

export function decidePageAction({ rawPage, total }) {
  const page = parsePageParam(rawPage);
  if (page === null) return { action: "not-found" };
  if (page === 1) return { action: "redirect-first" };
  const pager = computePager({ total, page });
  if (!pager.inRange) return { action: "not-found" };
  return { action: "render", pager };
}

export function renderPagerHtml({ pager, basePath, escapeHtml }) {
  const esc = typeof escapeHtml === "function" ? escapeHtml : s => String(s);
  const links = [];
  if (pager.hasOlder) links.push(`<a rel="next" href="${esc(pageHref(basePath, pager.olderPage))}">Older</a>`);
  if (pager.hasNewer) links.push(`<a rel="prev" href="${esc(pageHref(basePath, pager.newerPage))}">Newer</a>`);
  if (!links.length) return "";
  return `<nav class="pager" aria-label="Pagination">${links.join(" ")}</nav>`;
}
