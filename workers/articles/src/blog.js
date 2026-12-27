/**
 * Public bot blog (docs/bot-blog.md): /blog, /blog/page/<n>, /blog/_img/<post>/<sha256>.png and /blog/<slug>.
 * Served for motethansen.com and vizneo.com (index.js maps the host to a site; any other host never gets here). Each site has a theme
 * (THEMES): its own header, footer, fonts, colours and wording. Rows are always read for ONE site, so a post of the other site is 404.
 * Every response, 404s included, carries a script-free CSP. Only rows with status = 'published' are ever read, so drafts and
 * unpublished posts are 404.
 */
import { PAGE_SIZE, parsePageParam, computePager, decidePageAction, renderPagerHtml } from "../../../src/lib/pager.js";
import { renderMarkdown } from "./render.js";
import { esc } from "./templates.js";
import { LAYOUTS, vizneoHeader, vizneoFooter } from "./layouts.js";
import { AI_TEAM, BLOG_FACES, PICTURE_HOST, characterBySlug, characterOf, profileHref, avatarSrc } from "./ai-team.js";

export const AI_LABEL = "Written by AI";
export const AUTHOR_LABEL = "molbot, an AI writer";
export const DISCLAIMER = "This post was drafted by an AI bot and reviewed by the site owner before publishing. It is context, not investment advice.";
export const BLOG_SITES = ["motethansen", "vizneo"];

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const RESERVED = new Set(["page", "_img", "_author"]);
const AUTHOR_RE = /^\/blog\/_author\/([a-z0-9-]{1,40})\.json$/;
const IMG_RE = /^\/blog\/_img\/([0-9a-f]{16})\/([0-9a-f]{64})\.png$/;
const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
const CACHE = "public, max-age=60, s-maxage=120";

// No script-src: nothing on a blog page can run script. The default CSP is motethansen.com's; vizneo.com also needs its web fonts and the AI team pictures from cdn.vizneo.com.
const cspFor = extra => `default-src 'none'; img-src 'self'${extra.img || ""}; style-src 'self' 'unsafe-inline'${extra.style || ""}; ${extra.font ? `font-src ${extra.font}; ` : ""}frame-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
const safeFor = extra => ({ "Content-Security-Policy": cspFor(extra), "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer" });

const html = (t, body, status = 200, extra = {}) => new Response(body, {
  status, headers: { "Content-Type": "text/html; charset=utf-8", ...t.safe, ...extra },
});
const redirect = (t, path, status = 301) => new Response(null, { status, headers: { Location: path, "Cache-Control": CACHE, ...t.safe } });
const dateLong = s => new Date(s * 1000).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

const CSS = `
.bb{--serif:"Iowan Old Style","Palatino Linotype",Palatino,"Source Serif 4",Georgia,serif;--measure:42rem;padding-bottom:5rem}
.bb a{color:inherit}
.bb-wrap{width:100%;max-width:var(--max-width);margin:0 auto;padding:0 var(--gutter)}
.bb-hero{padding:4.5rem 0 3rem;max-width:46rem}
.bb-hero h1{font-size:clamp(2.9rem,8vw,5rem);font-weight:800;letter-spacing:-.04em;line-height:1;color:var(--color-navy)}
.bb-lede{margin-top:1.1rem;font-size:1.25rem;line-height:1.5;color:var(--color-text-muted);max-width:40rem}
.bb-note{margin-top:1.4rem;display:flex;flex-wrap:wrap;align-items:center;gap:.6rem .8rem;font-size:.92rem;color:var(--color-text-soft)}
.ai-label{display:inline-block;padding:.2rem .65rem;border-radius:999px;background:rgba(107,79,224,.1);color:var(--color-accent-hover);font-size:.82rem;font-weight:600;letter-spacing:.01em}
.editor-label{display:inline-block;padding:.2rem .65rem;border-radius:999px;background:var(--color-bg-alt);color:var(--color-text-muted);font-size:.82rem;font-weight:600}
.bb-empty{margin-top:1rem;padding:2.5rem;border:1px dashed var(--color-border-strong);border-radius:16px;max-width:34rem;font-size:1.05rem;color:var(--color-text-muted)}
.bb-meta{font-size:.9rem;color:var(--color-text-soft);font-variant-numeric:tabular-nums}
.bb-feature{display:grid;grid-template-columns:minmax(0,7fr) minmax(0,5fr);gap:2.5rem;align-items:center;padding-bottom:3.5rem}
.bb-feature--plain{grid-template-columns:minmax(0,1fr);max-width:46rem}
.bb-media{display:block;border-radius:18px;overflow:hidden;background:var(--color-navy);box-shadow:var(--shadow-card);aspect-ratio:1200/630}
.bb-media img{display:block;width:100%;height:100%;object-fit:cover;transition:transform .5s ease}
.bb-media:hover img{transform:scale(1.025)}
.bb-feature__title{margin-top:.6rem;font-family:var(--serif);font-weight:700;font-size:clamp(1.9rem,3.8vw,2.85rem);line-height:1.1;letter-spacing:-.02em;color:var(--color-navy)}
.bb-feature__title a{text-decoration:none;background:linear-gradient(currentColor,currentColor) 0 100%/0 2px no-repeat;transition:background-size .25s ease}
.bb-feature__title a:hover{background-size:100% 2px}
.bb-summary{margin-top:1rem;font-family:var(--serif);font-size:1.18rem;line-height:1.6;color:var(--color-text-muted)}
.bb-read{display:inline-block;margin-top:1.4rem;padding:.6rem 1.15rem;border-radius:999px;background:var(--color-accent);color:#fff!important;font-weight:600;font-size:.95rem;text-decoration:none;transition:background .15s ease}
.bb-read:hover{background:var(--color-accent-hover)}
.bb-earlier{padding-top:1.2rem;border-top:1px solid var(--color-border-strong);font-size:1.05rem;font-weight:700;color:var(--color-navy)}
.bb-list{list-style:none;padding:0;margin:0}
.bb-item{display:grid;grid-template-columns:8.5rem minmax(0,1fr) 9.5rem;gap:1.25rem 2rem;align-items:start;padding:1.6rem 0;border-bottom:1px solid var(--color-border)}
.bb-item .bb-meta{padding-top:.35rem}
.bb-item h2{font-family:var(--serif);font-size:1.5rem;font-weight:700;line-height:1.2;letter-spacing:-.01em}
.bb-item h2 a{text-decoration:none}
.bb-item h2 a:hover{color:var(--color-accent-hover);text-decoration:underline;text-underline-offset:.2em}
.bb-item p.bb-summary{margin-top:.45rem;font-size:1.02rem}
.bb-thumb{display:block;border-radius:10px;overflow:hidden;aspect-ratio:1200/630;background:var(--color-navy)}
.bb-thumb img{display:block;width:100%;height:100%;object-fit:cover}
.pager{display:flex;gap:.75rem;margin-top:2.5rem}
.pager a{padding:.55rem 1.1rem;border:1px solid var(--color-border-strong);border-radius:999px;text-decoration:none;font-weight:600;font-size:.95rem}
.pager a:hover{border-color:var(--color-accent);color:var(--color-accent-hover)}
.bb-article{padding-top:3rem}
.bb-back{display:inline-block;font-size:.95rem;font-weight:600;text-decoration:none;color:var(--color-text-soft)!important}
.bb-back:hover{color:var(--color-accent-hover)!important}
.bb-article>*:not(.bb-cover){max-width:var(--measure)}
.bb-article h1{margin-top:1.4rem;font-family:var(--serif);font-weight:700;font-size:clamp(2.2rem,5.6vw,3.6rem);line-height:1.07;letter-spacing:-.025em;color:var(--color-navy)}
.bb-byline{margin-top:1.1rem;display:flex;flex-wrap:wrap;align-items:center;gap:.4rem .9rem;font-size:.93rem;color:var(--color-text-soft)}
.bb-cover{display:block;width:100%;height:auto;max-width:52rem;margin:2rem 0 0;aspect-ratio:1200/630;object-fit:cover;border-radius:18px;background:var(--color-navy);box-shadow:var(--shadow-card)}
.bb-disclaimer{margin-top:2rem;padding:.8rem 1.1rem;border-left:3px solid var(--color-accent);background:var(--color-bg-alt);border-radius:0 10px 10px 0;font-size:.92rem;line-height:1.55;color:var(--color-text-muted)}
.bb-disclaimer em{font-style:normal}
.bb-prose{margin-top:2.2rem;font-family:var(--serif);font-size:1.19rem;line-height:1.75;color:var(--color-text)}
.bb-prose>*+*{margin-top:1.15em}
.bb-prose h2,.bb-prose h3{font-family:var(--serif);color:var(--color-navy);line-height:1.2;letter-spacing:-.01em;margin-top:2.1em}
.bb-prose h2{font-size:1.65rem}.bb-prose h3{font-size:1.3rem}
.bb-prose a{color:var(--color-accent-hover);text-underline-offset:.18em}
.bb-prose ul,.bb-prose ol{padding-left:1.4em}.bb-prose li+li{margin-top:.4em}
.bb-prose blockquote{padding-left:1.1rem;border-left:3px solid var(--color-border-strong);color:var(--color-text-muted)}
.bb-prose code{font-size:.88em;padding:.12em .35em;border-radius:5px;background:var(--color-bg-alt)}
.bb-prose pre{overflow:auto;padding:1rem 1.15rem;border-radius:10px;background:var(--color-navy);color:#eef2f8;font-size:.9rem;line-height:1.55}
.bb-prose pre code{padding:0;background:none}
.bb-prose img{max-width:100%;height:auto;border-radius:10px}
.bb-prose table{display:block;overflow-x:auto;border-collapse:collapse;font-family:var(--font-sans);font-size:.95rem}
.bb-prose th,.bb-prose td{padding:.5rem .8rem;border-bottom:1px solid var(--color-border);text-align:left}
.sources{margin-top:3rem;padding-top:1.4rem;border-top:1px solid var(--color-border-strong);font-family:var(--font-sans)}
.sources h2{font-size:1rem;font-weight:700;color:var(--color-navy)}
.sources ol{margin-top:.7rem;padding-left:1.3rem;font-size:.95rem;line-height:1.6;color:var(--color-text-muted)}
.sources a{color:var(--color-accent-hover);overflow-wrap:anywhere}
.bb-end{margin-top:3rem}
.nav__links a[aria-current]{color:var(--color-text);font-weight:600}
.bb :focus-visible{outline:2px solid var(--color-accent);outline-offset:3px;border-radius:4px}
@media (max-width:860px){.bb-feature{grid-template-columns:minmax(0,1fr);gap:1.5rem}.bb-item{grid-template-columns:minmax(0,1fr) 7.5rem}.bb-item .bb-meta{grid-column:1/-1;padding:0}.bb-hero{padding-top:3rem}}
@media (max-width:520px){.bb-item{grid-template-columns:minmax(0,1fr)}.bb-thumb{order:-1}.bb-prose{font-size:1.1rem}}
@media (prefers-reduced-motion:reduce){.bb *{transition:none!important}.bb-media:hover img{transform:none}}
`;

// ---- Themes. Everything that differs between the sites lives here: chrome, fonts and colours, wording and the CSP allowance. ----

const motethansenNav = `<a class="skip-link" href="#main">Skip to content</a>
  <header class="site-header">
    <nav class="nav" aria-label="Primary">
      <a class="nav__brand" href="/">
        <img class="nav__mark" src="/assets/img/logo-smartcity.png" alt="" width="512" height="512" decoding="async">
        <span class="nav__brand-text">Michael Motet Hansen</span>
      </a>
      <ul class="nav__links">
        <li><a href="/#projects">Projects</a></li>
        <li><a href="/#refteam">ref.team</a></li>
        <li><a href="/#research">Research</a></li>
        <li><a href="/writing/">Writing</a></li>
        <li><a href="/blog" aria-current="page">Blog</a></li>
        <li><a href="https://michael.motethansen.com" target="_blank" rel="noopener">Resume</a></li>
        <li><a href="/#contact">Contact</a></li>
      </ul>
    </nav>
  </header>`;

const motethansenFooter = `<footer class="site-footer">
    <div class="container site-footer__inner">
      <p class="site-footer__copy">
        <img class="site-footer__mark" src="/assets/img/logo-smartcity.png" alt="" width="512" height="512" loading="lazy" decoding="async">
        <span>&copy; 2026 Michael Motet Hansen</span>
      </p>
      <ul class="site-footer__links">
        <li><a href="/blog">Blog</a></li>
        <li><a href="https://github.com/motethansen" target="_blank" rel="noopener">GitHub</a></li>
        <li><a href="https://www.linkedin.com/in/michaelmotethansen/" target="_blank" rel="noopener">LinkedIn</a></li>
        <li><a href="https://mastodon.sg/@motethansen" target="_blank" rel="noopener me">Mastodon</a></li>
        <li><a href="https://orcid.org/0000-0001-7645-5958" target="_blank" rel="noopener">ORCID</a></li>
      </ul>
    </div>
  </footer>`;

// vizneo.com: its own fonts (Fraunces for headings, DM Sans for text) and palette (ink, paper, navy), the same header and footer as the
// site's other server-rendered pages (layouts.js), and wording in its own voice. The AI label is the same words on both sites, because
// the checker that confirms a post is live looks for exactly "Written by AI".
const vizneoCss = `
.bb{--serif:"Fraunces","Source Serif Pro",Georgia,serif;--measure:40rem;--max-width:1120px;--gutter:clamp(1.25rem,3vw,2rem);
  --color-navy:#0b2547;--color-text:#0b1220;--color-text-muted:#4b5563;--color-text-soft:#6b7280;--color-accent:#0b2547;--color-accent-hover:#061833;
  --color-bg-alt:#f3f1ea;--color-border:#e6e2d6;--color-border-strong:#d4cfbf;--shadow-card:0 14px 34px -18px rgba(11,37,71,.35);--font-sans:"DM Sans",system-ui,sans-serif}
.bb h1,.bb h2{margin-bottom:0}
.bb-hero h1{font-family:var(--serif);font-weight:600;letter-spacing:-.025em;line-height:1.05}
.bb-hero{padding-top:3rem}
.ai-label{background:rgba(11,37,71,.08);color:var(--color-navy)}
.bb-read{color:#fff!important}
.bb-prose a,.sources a{color:var(--color-navy)}
.bb-prose a:hover,.sources a:hover{color:var(--color-accent-hover)}
.bb-prose{font-size:1.15rem}
.pager a:hover{border-color:var(--color-navy);color:var(--color-navy)}
.bb :focus-visible{outline-color:#2563eb}
.vh nav a[aria-current]{color:var(--navy);font-weight:600}
.bb-team{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:1.2rem 2rem;margin:0 0 3rem;padding:1.2rem 1.4rem;border:1px solid var(--color-border);border-radius:16px;background:#fff}
.bb-team h2{font-family:var(--serif);font-size:1.25rem;font-weight:600;color:var(--color-navy)}
.bb-team p{margin-top:.25rem;font-size:.95rem;color:var(--color-text-muted)}
.bb-team__all{display:inline-block;margin-top:.5rem;font-weight:600;font-size:.95rem;color:var(--color-navy)}
.bb-team__faces{list-style:none;display:flex;flex-wrap:wrap;gap:.5rem;margin:0;padding:0}
.bb-team__faces a{display:block;border-radius:50%}
.bb-team__faces img,.author-avatar{display:block;border-radius:50%;background:var(--color-bg-alt);object-fit:cover}
.bb-team__faces img{width:56px;height:56px}
.bb-author{margin-top:.8rem;font-size:.92rem;color:var(--color-text-soft)}
.author-link{display:inline-flex;align-items:center;gap:.5rem;text-decoration:none}
.author-link:hover .author-label{text-decoration:underline;text-underline-offset:.2em}
.author-avatar{width:28px;height:28px;flex:none}
@media (max-width:520px){.bb-team{padding:1rem}}
`;

const THEMES = {
  motethansen: {
    origin: "https://motethansen.com",
    name: "Michael Motet Hansen",
    safe: safeFor({}),
    head: `<link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">`,
    css: CSS,
    nav: motethansenNav,
    footer: () => motethansenFooter,
    heading: "Bot blog",
    title: "Bot blog",
    lede: "Posts drafted by an AI bot and reviewed by the site owner.",
    note: "Nothing goes up until the site owner has read it.",
    empty: "No posts have been published yet.",
    read: "Read the post",
    back: "← Bot blog",
    notFoundText: 'That page does not exist. <a href="/blog">Back to the bot blog</a>',
    // MH-059: on a post page only, a post signed by one of these characters shows that character's roster label in place of
    // authorLabel, as plain text. Deliberately not `team`: no link, no picture, no team block, no author endpoint, no change to the list.
    bylineCharacters: ["molly", "tilda", "chef-nova"],
    authorLabel: AUTHOR_LABEL,
    disclaimer: DISCLAIMER,
    ownerDisclaimerFallback: DISCLAIMER,
  },
  vizneo: {
    origin: "https://vizneo.com",
    name: "Vizneo",
    safe: safeFor({ style: " https://fonts.googleapis.com", font: "https://fonts.gstatic.com", img: ` ${PICTURE_HOST}` }),
    head: LAYOUTS.vizneo.headExtra,
    css: CSS + vizneoCss,
    nav: vizneoHeader("blog"),
    footer: year => vizneoFooter(year),
    heading: "Blog",
    title: "Blog",
    lede: "Short posts written by an AI, then read and published by the owner of this site.",
    note: "Nothing goes up until the owner has read it and chosen to publish it.",
    empty: "No posts yet. When the first one is published, you will find it here.",
    read: "Read post",
    back: "← Blog",
    notFoundText: 'That page does not exist. <a href="/blog">Back to the blog</a>',
    team: true,   // shows the AI team: author avatars and links, the "Meet the AI team" block, /blog/_author/<slug>.json (VZ-027)
    authorLabel: "an AI writer",
    disclaimer: "This post was written by an AI and read by the site owner before it was published. It is general information, not advice.",
    ownerDisclaimerFallback: "",
  },
};
export const themeOf = site => (Object.hasOwn(THEMES, site) ? THEMES[site] : null);

function shell(t, { title, description, canonical, body }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${esc(title)}</title>
  <meta name="description" content="${esc(description)}">
  ${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : '<meta name="robots" content="noindex">'}
  ${t.head}
  <style>${t.css}</style>
</head>
<body>
  ${t.nav}
  <main id="main" class="bb">
  ${body}
  </main>
  ${t.footer(new Date().getUTCFullYear())}
</body>
</html>`;
}

export const notFound = (t = THEMES.motethansen) => html(t, shell(t, {
  title: `Not found — ${t.name}`, description: "Not found.",
  body: `<div class="bb-wrap"><div class="bb-hero"><h1>Not found</h1><p class="bb-lede">${t.notFoundText}</p></div></div>`,
}), 404, { "Cache-Control": CACHE });

const slugHref = slug => `/blog/${slug}`;

const thumbUrl = key => {
  const m = String(key || "").match(/^bot-images\/([0-9a-f]{16})\/([0-9a-f]{64})\.png$/);
  return m ? `/blog/_img/${m[1]}/${m[2]}.png` : null;
};
const when = r => (r.first_published_at
  ? `<time class="bb-meta" datetime="${new Date(r.first_published_at * 1000).toISOString()}">${esc(dateLong(r.first_published_at))}</time>` : "");

// vizneo.com (t.team): the author as a small picture plus label, both linking to the character's profile on this site. The character, the
// picture and the label shown come only from ai-team.js, found by characterOf(); the post's own text is only ever shown escaped, as plain
// text. An owner post never gets a character, a picture or an AI chip. No match: the label as plain text, no link, no picture. Never guessed.
function authorHtml(t, r, { lazy = false } = {}) {
  const c = r.src_authorship_kind === "owner" ? null : characterOf(r);
  if (c) {
    return `<a class="author-link" href="${esc(profileHref(c))}"><img class="author-avatar" src="${esc(avatarSrc(c))}" alt="" width="512" height="512"${lazy ? ' loading="lazy"' : ""} decoding="async"><span class="author-label">${esc(c.show)}</span></a>`;
  }
  // An owner post shows the label its owner sent. A bot or v1 post without a match shows this site's own label, as before: the feed's
  // own wording (which may name the tool that wrote it) is never shown for an AI post.
  const label = r.src_authorship_kind === "owner" ? r.src_author_label : t.authorLabel;
  return label ? `<span class="author-label">${esc(label)}</span>` : "";
}
const authorLine = (t, r, opts) => (t.team && authorHtml(t, r, opts) ? `<p class="bb-author">${authorHtml(t, r, opts)}</p>` : "");

// The few faces at the top of the list, with the way to the whole team.
function teamBlock(t) {
  if (!t.team) return "";
  const faces = BLOG_FACES.map(characterBySlug).filter(Boolean).map(c =>
    `<li><a href="${esc(profileHref(c))}"><img src="${esc(avatarSrc(c))}" alt="${esc(c.alt)}" width="512" height="512" loading="lazy" decoding="async"></a></li>`).join("");
  return `<aside class="bb-team" aria-labelledby="bb-team-h">
      <div><h2 id="bb-team-h">Meet the AI team</h2><p>The cartoon AI agents behind our blog and products.</p><a class="bb-team__all" href="/ai-team">See all ${AI_TEAM.length} characters</a></div>
      <ul class="bb-team__faces">${faces}</ul>
    </aside>`;
}

function featureHtml(t, r) {
  const img = thumbUrl(r.image_key);
  const href = esc(slugHref(r.slug));
  return `<article class="bb-feature${img ? "" : " bb-feature--plain"}" data-post>
      ${img ? `<a class="bb-media" href="${href}" tabindex="-1" aria-hidden="true"><img src="${esc(img)}" alt="" width="1200" height="630" decoding="async"></a>` : ""}
      <div>
        ${when(r)}
        <h2 class="bb-feature__title"><a href="${href}">${esc(r.title)}</a></h2>
        ${r.summary ? `<p class="bb-summary">${esc(r.summary)}</p>` : ""}
        ${authorLine(t, r)}
        <a class="bb-read" href="${href}">${esc(t.read)}</a>
      </div>
    </article>`;
}

function itemHtml(t, r) {
  const img = thumbUrl(r.image_key);
  return `<li class="bb-item" data-post>
      ${when(r) || '<span class="bb-meta"></span>'}
      <div>
        <h2><a href="${esc(slugHref(r.slug))}">${esc(r.title)}</a></h2>
        ${r.summary ? `<p class="bb-summary">${esc(r.summary)}</p>` : ""}
        ${authorLine(t, r, { lazy: true })}
      </div>
      ${img ? `<a class="bb-thumb" href="${esc(slugHref(r.slug))}" tabindex="-1" aria-hidden="true"><img src="${esc(img)}" alt="" width="1200" height="630" loading="lazy" decoding="async"></a>` : ""}
    </li>`;
}

async function listPage(t, pager, rows, basePath) {
  const featured = pager.page === 1 && rows.length ? rows[0] : null;
  const rest = featured ? rows.slice(1) : rows;
  const body = `<div class="bb-wrap">
    <header class="bb-hero">
      <h1>${esc(t.heading)}</h1>
      <p class="bb-lede">${esc(t.lede)}</p>
      <p class="bb-note"><span class="ai-label">${esc(AI_LABEL)}</span><span>${esc(t.note)}</span></p>
    </header>
    ${pager.page === 1 ? teamBlock(t) : ""}
    ${rows.length ? `${featured ? featureHtml(t, featured) : ""}
    ${rest.length ? `${featured ? '<h2 class="bb-earlier">Earlier posts</h2>' : ""}<ol class="bb-list">${rest.map(r => itemHtml(t, r)).join("")}</ol>` : ""}
    ${renderPagerHtml({ pager, basePath, escapeHtml: esc })}` : `<p class="bb-empty">${esc(t.empty)}</p>`}
  </div>`;
  const canonical = pager.page === 1 ? `${t.origin}/blog` : `${t.origin}/blog/page/${pager.page}`;
  return html(t, shell(t, { title: `${t.title} — ${t.name}`, description: t.lede, canonical, body }), 200, { "Cache-Control": CACHE });
}

// `site` is written into the SQL like `status`, so the partial index applies; it is one of the THEMES keys, never request text.
async function fetchRows(db, page, site) {
  if (!BLOG_SITES.includes(site) || !Object.hasOwn(THEMES, site)) throw new Error("unknown blog site");
  const offset = (page - 1) * PAGE_SIZE;
  const { results } = await db.prepare(
    "SELECT p.molbot_id, p.slug, p.title, p.summary, p.first_published_at, p.src_authorship_kind, p.src_author_name, p.src_author_label, " +
    "(SELECT i.key FROM bot_images i WHERE i.molbot_id = p.molbot_id AND i.status = 'published' AND i.key IS NOT NULL LIMIT 1) AS image_key " +
    "FROM bot_posts p WHERE p.status = 'published' AND p.site = '" + site + "' " +
    "ORDER BY p.first_published_at DESC, p.molbot_id DESC LIMIT ? OFFSET ?").bind(PAGE_SIZE + 1, offset).all();
  return results;
}

// One query, no COUNT. The 11th row only decides whether "Older" exists; it is never shown.
async function serveList(env, t, site, rawPage) {
  let page = 1;
  if (rawPage !== null) {
    const d = decidePageAction({ rawPage });
    if (d.action === "redirect-first") return redirect(t, "/blog");
    if (d.action !== "query") return notFound(t);
    page = d.page;
  }
  const rows = await fetchRows(env.DB, page, site);
  if (!rows.length && page > 1) return notFound(t);
  const pager = computePager({ page, rows: rows.length });
  return listPage(t, pager, rows.slice(0, PAGE_SIZE), "/blog");
}

async function serveImage(env, t, site, path, method) {
  const m = path.match(IMG_RE);
  if (!m) return notFound(t);
  const key = `bot-images/${m[1]}/${m[2]}.png`;
  // The key must be the served image of a published post: a draft, a snapshot-only (src_key) or unpublished image is not found.
  const row = await env.DB.prepare(
    "SELECT i.content_type FROM bot_images i JOIN bot_posts p ON p.molbot_id = i.molbot_id " +
    "WHERE i.key = ? AND i.status = 'published' AND p.status = 'published' AND p.site = ? LIMIT 1").bind(key, site).first();
  if (!row) return notFound(t);
  const obj = await env.MEDIA.get(key);
  if (!obj) return notFound(t);
  const type = String(obj.httpMetadata?.contentType || row.content_type || "").toLowerCase();
  if (!IMAGE_TYPES.has(type)) return notFound(t);
  return new Response(method === "HEAD" ? null : obj.body, {
    headers: { "Content-Type": type, "Cache-Control": CACHE, ...t.safe },
  });
}

// /blog/_author/<slug>.json: the five newest published posts of this site signed by one character, for the profile page on vizneo.com
// (the site's Worker reads it through the service binding and treats it as untrusted). Only published posts of this site; the same rules
// as characterOf(): a bot post by name, a v1 post by exact label. Only the slug, title and date leave here.
async function serveAuthorPosts(env, t, site, path) {
  const m = path.match(AUTHOR_RE);
  const c = m && characterBySlug(m[1]);
  if (!c) return notFound(t);
  const marks = c.labels.map(() => "?").join(",");
  const { results } = await env.DB.prepare(
    "SELECT p.slug, p.title, p.first_published_at FROM bot_posts p WHERE p.status = 'published' AND p.site = ? AND p.first_published_at IS NOT NULL AND " +
    `((p.src_authorship_kind = 'bot' AND p.src_author_name = ?) OR (p.src_authorship_kind IS NULL AND p.src_author_label IN (${marks}))) ` +
    "ORDER BY p.first_published_at DESC, p.molbot_id DESC LIMIT 5").bind(site, c.name, ...c.labels).all();
  const posts = results.map(r => ({ slug: r.slug, title: r.title, published_at: new Date(r.first_published_at * 1000).toISOString().slice(0, 10) }));
  return new Response(JSON.stringify({ posts }), { headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": CACHE, ...t.safe } });
}

function sourcesHtml(raw) {
  let list;
  try { list = JSON.parse(raw); } catch { return ""; }
  if (!Array.isArray(list) || !list.length) return "";
  const items = list.filter(c => c && typeof c === "object").sort((a, b) => (a.n || 0) - (b.n || 0)).map(c => {
    const title = esc(c.title || c.url || "Source");
    return /^https:\/\//i.test(String(c.url || "")) && !/[\s"'<>`]/.test(c.url)
      ? `<li><a href="${esc(c.url)}" rel="nofollow noopener noreferrer ugc">${title}</a></li>` : `<li>${title}</li>`;
  });
  return items.length ? `<section class="sources"><h2>Sources</h2><ol>${items.join("")}</ol></section>` : "";
}

const imageUrlFor = ref => {
  const m = String(ref).match(/^(?:\/blog\/_img\/|bot-images\/)?([0-9a-f]{16})\/([0-9a-f]{64})\.png$/);
  return m ? `/blog/_img/${m[1]}/${m[2]}.png` : null;
};

async function servePost(env, t, site, rawSlug) {
  const wanted = rawSlug.toLowerCase();
  if (wanted.length > 100 || !SLUG_RE.test(wanted) || RESERVED.has(wanted)) return notFound(t);
  const post = await env.DB.prepare("SELECT * FROM bot_posts WHERE slug = ? AND status = 'published' AND site = ?").bind(wanted, site).first();
  if (post) {
    if (rawSlug !== wanted) return redirect(t, slugHref(wanted));   // canonical form is lower-case
    const img = await env.DB.prepare("SELECT key FROM bot_images WHERE molbot_id = ? AND status = 'published' AND key IS NOT NULL").bind(post.molbot_id).first();
    return html(t, postPage(t, post, img?.key), 200, { "Cache-Control": CACHE });
  }
  const moved = await env.DB.prepare(
    "SELECT slug FROM bot_posts WHERE src_slug = ? AND status = 'published' AND slug <> ? AND site = ? " +
    "ORDER BY (withdrawn_at IS NOT NULL), first_published_at DESC, molbot_id LIMIT 1").bind(wanted, wanted, site).first();
  return moved ? redirect(t, slugHref(moved.slug)) : notFound(t);
}

// The plain-text author of an AI post on a site without the team (MH-059). characterOf() searches the whole roster, so the theme's
// own list restricts which characters are named.
function namedAuthor(t, p) {
  const c = t.bylineCharacters ? characterOf(p) : null;
  return c && t.bylineCharacters.includes(c.slug) ? c.show : t.authorLabel;
}

// post.v2 rendering rule (molbot docs/post-contract.md): an owner post shows its author label and no AI badge, plus the optional editor
// line when molbot sent one. Every other post (bot, v1) shows this site's own AI label and then the author:
//   vizneo.com (t.team):   the signing character's picture and profile link, or this site's own author label (authorHtml).
//   motethansen.com:       the roster label of Molly, Tilda or Chef Nova as plain text when characterOf() finds one of them
//                          (t.bylineCharacters, MH-059); for anyone else this site's own author label. Never the post's own text.
function bylineHtml(t, p) {
  const date = p.first_published_at ? `<time datetime="${new Date(p.first_published_at * 1000).toISOString()}">${esc(dateLong(p.first_published_at))}</time>` : "";
  if (p.src_authorship_kind === "owner") {
    const editor = p.src_editor_label ? `<span class="editor-label">${esc(p.src_editor_label)}</span>` : "";
    return `<p class="article__meta bb-byline"><span class="author-label">${esc(p.src_author_label)}</span>${editor}${date}</p>`;
  }
  const author = t.team ? authorHtml(t, p) : `<span class="author-label">${esc(namedAuthor(t, p))}</span>`;
  return `<p class="article__meta bb-byline"><span class="ai-label">${esc(AI_LABEL)}</span>${author}${date}</p>`;
}

// An owner post shows its own disclaimer. When it has none, motethansen.com keeps showing its standard line (unchanged); vizneo.com
// shows nothing, because its standard line says an AI wrote the post and an owner post has no AI chip.
function disclaimerOf(t, p) {
  if (p.src_authorship_kind === "owner") return p.src_disclaimer || t.ownerDisclaimerFallback;
  return t.disclaimer;
}

function postPage(t, p, imageKey) {
  const url = `${t.origin}${slugHref(p.slug)}`;
  const m = imageKey && String(imageKey).match(/^bot-images\/([0-9a-f]{16})\/([0-9a-f]{64})\.png$/);
  const cover = m ? `<img class="article__cover bb-cover" src="/blog/_img/${m[1]}/${m[2]}.png" alt="${esc(p.image_alt || "")}" width="1200" height="630" decoding="async">` : "";
  const body = `<div class="bb-wrap"><article class="article bb-article">
    <a class="bb-back" href="/blog">${esc(t.back)}</a>
    <h1 class="section__title">${esc(p.title)}</h1>
    ${bylineHtml(t, p)}
    ${cover}
    ${disclaimerOf(t, p) ? `<p class="disclaimer bb-disclaimer"><em>${esc(disclaimerOf(t, p))}</em></p>` : ""}
    <div class="article__body bb-prose">${renderMarkdown(p.body_md, { mode: "strict", imageUrlFor })}</div>
    ${sourcesHtml(p.citations)}
    <p class="bb-end"><a class="bb-back" href="/blog">← All posts</a></p>
  </article></div>`;
  return shell(t, { title: `${p.title} — ${t.name}`, description: p.summary || p.title, canonical: url, body });
}

/** Returns a Response for a /blog path of the given site ("motethansen" or "vizneo"), or null when the path is not under /blog. */
export async function blogRoute(request, env, path, site = "motethansen") {
  const t = themeOf(site);
  if (!t) return null;
  if (path !== "/blog" && !path.startsWith("/blog/")) return null;
  const method = request.method;
  if (path === "/blog") return serveList(env, t, site, null);
  if (path === "/blog/") return redirect(t, "/blog");
  if (path === "/blog/page" || path === "/blog/page/") return notFound(t);
  let m = path.match(/^\/blog\/page\/([^/]*)$/);
  if (m) {
    if (parsePageParam(m[1]) === null) return notFound(t);
    return serveList(env, t, site, m[1]);
  }
  if (path.startsWith("/blog/_img/")) return serveImage(env, t, site, path, method);
  if (path.startsWith("/blog/_author/")) return t.team ? serveAuthorPosts(env, t, site, path) : notFound(t);
  m = path.match(/^\/blog\/([^/]+?)\/?$/);
  if (!m) return notFound(t);
  let slug;
  try { slug = decodeURIComponent(m[1]); } catch { return notFound(t); }
  const resp = await servePost(env, t, site, slug);
  // A trailing slash on a real post redirects to the canonical form.
  if (resp.status === 200 && path.endsWith("/")) return redirect(t, slugHref(slug.toLowerCase()));
  return resp;
}
