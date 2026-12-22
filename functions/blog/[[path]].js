/**
 * /blog and everything under it (list pages, /blog/page/<n>, /blog/<slug>, /blog/_img/...) comes from the articles service.
 * docs/bot-blog.md: nothing under /blog is static, so unlike /writing this function never falls through to the static site.
 *
 * Redirects (301s for /blog/page/1, upper-case slugs, moved slugs) are passed to the visitor, not followed here.
 * An unknown address must answer 404. Falling through to the static site would not: Pages serves the home page with a 200
 * for any path it does not know, which search engines would index as a duplicate.
 */
const NOT_FOUND = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Not found — Michael Motet Hansen</title><link rel="stylesheet" href="/style.css"></head>
<body><main class="section"><div class="container"><h1 class="section__title">Not found.</h1>
<p><a href="/blog">Back to the bot blog</a></p></div></main></body></html>`;

export async function onRequest(context) {
  const { request, env } = context;
  // redirect: "manual" so a Worker redirect reaches the visitor as a redirect whatever the runtime default is.
  const res = await env.ARTICLES.fetch(new Request(request, { redirect: "manual" }));
  if (res.status !== 404) return res;
  return new Response(request.method === "HEAD" ? null : NOT_FOUND, {
    status: 404,
    headers: {
      "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store",
      "Content-Security-Policy": "default-src 'none'; img-src 'self'; style-src 'self' 'unsafe-inline'; frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
      "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer",
    },
  });
}
