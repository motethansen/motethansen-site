// Offset paging for GET /api/admin/articles?page=N, newest first.

export const PAGE_SIZE = 100;

// `value` is URLSearchParams.get('page'). Anything but a plain positive whole number
// whose page and offset are both safe integers means page 1.
export function parsePage(value) {
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return 1;
  const page = Number(value);
  if (page < 1 || !Number.isSafeInteger(page) || !Number.isSafeInteger((page - 1) * PAGE_SIZE)) return 1;
  return page;
}

// One row more than a page is fetched, to tell whether another page follows.
export function pageWindow(page) {
  return { limit: PAGE_SIZE + 1, offset: (page - 1) * PAGE_SIZE };
}

export function splitPage(rows) {
  return { articles: rows.slice(0, PAGE_SIZE), hasMore: rows.length > PAGE_SIZE };
}
