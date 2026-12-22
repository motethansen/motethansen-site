// Strict Markdown renderer for untrusted bot-written posts. Pure and deterministic: no I/O, no Node built-ins.
//
// renderStrictMarkdown(markdown, { allowRemoteImages = false, allowEmbeds = false, imageUrlFor }) -> HTML string.
// Every character of text is escaped on output, so raw HTML in the input is only ever shown as text.
// Output tags: h1-h6 p em strong code pre blockquote ul ol li hr, plus a (https only), img and (opt-in) one iframe.
// Never emitted: on*= attributes, style=, script, video, object, embed.

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ESC[c]);

const MAX_DEPTH = 6;
// Whitespace, C0/C1 controls and invisible characters that browsers strip inside a URL scheme.
const HIDDEN = new RegExp("[\\u0000-\\u0020\\u007f-\\u009f\\u00ad\\u200b-\\u200f\\u2028\\u2029\\u2060\\ufeff]");

// A URL that may become an href: https only, no whitespace/control characters, a real host.
function safeHttpsUrl(raw) {
  const url = String(raw).trim();
  if (!/^https:\/\//i.test(url) || HIDDEN.test(url)) return null;
  let parsed;
  try { parsed = new URL(url); } catch { return null; }
  if (parsed.protocol !== 'https:' || !parsed.hostname) return null;
  // Quotes and angle brackets become percent escapes so the attribute can never be broken out of.
  return url.replace(/["'<>`]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
}

// Route URL from imageUrlFor: a same-origin path (not protocol-relative) or https.
function safeRouteUrl(raw) {
  if (typeof raw !== 'string' || HIDDEN.test(raw)) return null;
  if (/^\/(?![/\\])/.test(raw)) return raw.replace(/["'<>`]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());
  return safeHttpsUrl(raw);
}

function youtubeId(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  const host = u.hostname.toLowerCase();
  let id = null;
  if (host === 'youtu.be') id = u.pathname.slice(1);
  else if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
    if (u.pathname === '/watch') id = u.searchParams.get('v');
    else if (u.pathname.startsWith('/embed/')) id = u.pathname.slice(7);
  }
  return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? id : null;
}

// Index of the `)` closing a link destination that starts at `from`, allowing balanced parentheses; -1 if none.
function closeParen(s, from) {
  let depth = 0;
  for (let i = from; i < s.length; i++) {
    if (s[i] === '\n') return -1;
    if (s[i] === '(') depth++;
    else if (s[i] === ')') { if (depth === 0) return i; depth--; }
  }
  return -1;
}

// Index of the `]` matching the `[` at `open`; -1 if none.
function closeBracket(s, open) {
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === '\\') { i++; continue; }
    if (s[i] === '[') depth++;
    else if (s[i] === ']') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

function renderInline(s, o, noLinks = false, depth = 0) {
  if (depth > MAX_DEPTH) return esc(s);
  let out = '';
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '\\' && i + 1 < s.length && /[\\`*_[\]()!#>-]/.test(s[i + 1])) { out += esc(s[i + 1]); i += 2; continue; }
    if (c === '`') {
      const end = s.indexOf('`', i + 1);
      if (end > i + 1) { out += `<code>${esc(s.slice(i + 1, end))}</code>`; i = end + 1; continue; }
    }
    if ((c === '!' && s[i + 1] === '[') || c === '[') {
      const isImage = c === '!';
      const open = isImage ? i + 1 : i;
      const close = closeBracket(s, open);
      if (close > 0 && s[close + 1] === '(') {
        const end = closeParen(s, close + 2);
        if (end > 0) {
          const label = s.slice(open + 1, close);
          const target = s.slice(close + 2, end).trim();
          out += isImage ? renderImage(label, target, o) : renderLink(label, target, o, noLinks, depth);
          i = end + 1;
          continue;
        }
      }
    }
    if (c === '*' || c === '_') {
      const mark = s.startsWith(c + c, i) ? c + c : c;
      const intraword = c === '_' && i > 0 && /[A-Za-z0-9]/.test(s[i - 1]);
      const end = intraword ? -1 : s.indexOf(mark, i + mark.length);
      if (end > i + mark.length && !/\s/.test(s[i + mark.length]) && !/\s/.test(s[end - 1])) {
        const tag = mark.length === 2 ? 'strong' : 'em';
        out += `<${tag}>${renderInline(s.slice(i + mark.length, end), o, noLinks, depth + 1)}</${tag}>`;
        i = end + mark.length;
        continue;
      }
    }
    out += esc(c);
    i++;
  }
  return out;
}

function renderLink(label, target, o, noLinks, depth) {
  const href = noLinks ? null : safeHttpsUrl(target);
  const text = renderInline(label, o, true, depth + 1);
  if (!href) return `${text} (${esc(target)})`;
  if (o.allowEmbeds && !o.embedUsed) {
    const id = youtubeId(href);
    if (id) {
      o.embedUsed = true;
      return `<iframe src="https://www.youtube-nocookie.com/embed/${id}" title="${esc(label)}" loading="lazy" referrerpolicy="no-referrer" allowfullscreen></iframe>`;
    }
  }
  return `<a href="${esc(href)}" rel="nofollow noopener noreferrer ugc">${text}</a>`;
}

function renderImage(alt, ref, o) {
  const plainAlt = alt.replace(/[*_`\\]/g, '');
  let src = null;
  if (typeof o.imageUrlFor === 'function') {
    let mapped;
    try { mapped = o.imageUrlFor(ref); } catch { mapped = null; }
    if (mapped) src = safeRouteUrl(mapped);
  }
  if (!src && o.allowRemoteImages) src = safeHttpsUrl(ref);
  if (!src) return esc(plainAlt);
  return `<img src="${esc(src)}" alt="${esc(plainAlt)}" loading="lazy">`;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)\s*$/;
const HEADING = /^ {0,3}(#{1,6})[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const BULLET = /^ {0,3}[-*+][ \t]+(.*)$/;
const ORDERED = /^ {0,3}\d{1,9}[.)][ \t]+(.*)$/;
const QUOTE = /^ {0,3}>[ ]?(.*)$/;

const startsBlock = (l) => FENCE.test(l) || HEADING.test(l) || HR.test(l) || BULLET.test(l) || ORDERED.test(l) || QUOTE.test(l);

function renderBlocks(lines, o, depth) {
  const html = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }

    const fence = FENCE.exec(line);
    if (fence) {
      const body = [];
      i++;
      while (i < lines.length && !(lines[i].trim().startsWith(fence[1]) && lines[i].trim().replace(new RegExp(`^\\${fence[1][0]}+`), '') === '')) body.push(lines[i++]);
      i++;
      html.push(`<pre><code>${esc(body.join('\n'))}</code></pre>`);
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      const n = heading[1].length;
      html.push(`<h${n}>${renderInline(heading[2], o)}</h${n}>`);
      i++;
      continue;
    }
    if (HR.test(line)) { html.push('<hr>'); i++; continue; }

    if (QUOTE.test(line) && depth < MAX_DEPTH) {
      const inner = [];
      while (i < lines.length && QUOTE.test(lines[i])) inner.push(QUOTE.exec(lines[i++])[1]);
      html.push(`<blockquote>${renderBlocks(inner, o, depth + 1)}</blockquote>`);
      continue;
    }

    const listRe = BULLET.test(line) ? BULLET : ORDERED.test(line) ? ORDERED : null;
    if (listRe) {
      const items = [];
      while (i < lines.length && listRe.test(lines[i]) && !HR.test(lines[i])) {
        let text = listRe.exec(lines[i++])[1];
        while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) text += '\n' + lines[i++].trim();
        items.push(`<li>${renderInline(text, o)}</li>`);
      }
      const tag = listRe === BULLET ? 'ul' : 'ol';
      html.push(`<${tag}>${items.join('')}</${tag}>`);
      continue;
    }

    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) para.push(lines[i++].trim());
    html.push(`<p>${renderInline(para.join('\n'), o)}</p>`);
  }
  return html.join('\n');
}

export function renderStrictMarkdown(markdown, options = {}) {
  const o = {
    allowRemoteImages: options.allowRemoteImages === true,
    allowEmbeds: options.allowEmbeds === true,
    imageUrlFor: options.imageUrlFor,
    embedUsed: false,
  };
  const lines = String(markdown ?? '').split(/\r\n?|\n/);
  return renderBlocks(lines, o, 0);
}
