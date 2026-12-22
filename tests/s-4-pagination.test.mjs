/** /blog pagination (docs/bot-blog.md section 10): LIMIT 11 rows at offset (n-1)*10, no COUNT, empty page n>=2 is a 404. */
import test from "node:test";
import assert from "node:assert/strict";
import { route } from "../workers/articles/src/index.js";
import { makeEnv } from "./helpers.mjs";

function seed(n) {
  const env = makeEnv();
  for (let i = 0; i < n; i++) env.DB.raw.prepare(
    `INSERT INTO bot_posts (molbot_id, src_schema_version, src_slug, src_title, src_summary, src_excerpt, src_body_md, src_citations, src_ai_label, src_disclaimer, src_author_label,
      src_word_count, slug, title, summary, excerpt, body_md, citations, status, source_hash, first_published_at, created_at, updated_at, last_checked_at)
     VALUES (?,1,?,?,?,?,?,?,?,?,?,1,?,?,?,?,?,?,'published','h',?,1,1,1)`).run(
    `id${String(i).padStart(3, "0")}`, `post-${i}`, "t", "s", "e", "b", "[]", "a", "d", "au", `post-${i}`, `Title ${i}`, "sum", "ex", "body", "[]", 1000 + i);
  return env;
}
const get = (env, path) => route(new Request(`https://motethansen.com${path}`), env);
const links = t => ({ older: /rel="next"/.test(t), newer: /rel="prev"/.test(t), cards: (t.match(/class="card__title"/g) || []).length });

test("no COUNT is issued and list queries use LIMIT 11", async () => {
  const env = seed(25);
  const sqls = [], real = env.DB.prepare;
  env.DB.prepare = sql => { sqls.push(sql); return real(sql); };
  await get(env, "/blog"); await get(env, "/blog/page/2");
  assert.ok(sqls.length === 2 && sqls.every(q => !/COUNT/i.test(q)), sqls.join("\n"));
  assert.ok(sqls.every(q => /status = 'published'/.test(q) && /LIMIT \? OFFSET \?/.test(q)));
});

test("11 posts: page 1 has 10 cards and Older; page 2 has 1 card and Newer", async () => {
  const env = seed(11);
  assert.deepEqual(links(await (await get(env, "/blog")).text()), { older: true, newer: false, cards: 10 });
  assert.deepEqual(links(await (await get(env, "/blog/page/2")).text()), { older: false, newer: true, cards: 1 });
  assert.equal((await get(env, "/blog/page/3")).status, 404);
});

test("21 posts: page 2 has both links, page 3 has one card and only Newer", async () => {
  const env = seed(21);
  assert.deepEqual(links(await (await get(env, "/blog/page/2")).text()), { older: true, newer: true, cards: 10 });
  assert.deepEqual(links(await (await get(env, "/blog/page/3")).text()), { older: false, newer: true, cards: 1 });
});

test("exactly 10 posts: no Older, page 2 is 404", async () => {
  const env = seed(10);
  assert.equal(links(await (await get(env, "/blog")).text()).older, false);
  assert.equal((await get(env, "/blog/page/2")).status, 404);
});

test("zero posts: /blog is the 200 empty state with no pager; page 2 is 404 text/html; page 1 redirects", async () => {
  const env = seed(0);
  const r = await get(env, "/blog");
  const t = await r.text();
  assert.equal(r.status, 200); assert.match(t, /No posts have been published/); assert.doesNotMatch(t, /class="pager"/);
  const r2 = await get(env, "/blog/page/2");
  assert.equal(r2.status, 404); assert.match(r2.headers.get("content-type"), /^text\/html/);
  assert.equal((await get(env, "/blog/page/1")).status, 301);
  for (const p of ["0", "abc", "02"]) assert.equal((await get(env, `/blog/page/${p}`)).status, 404, p);
});

test("race: posts vanish between pages; a page-2 query with no rows is a 404, never a 200 empty state", async () => {
  const env = seed(15);
  const real = env.DB.prepare;
  env.DB.prepare = sql => {
    const st = real(sql);
    if (!/FROM bot_posts WHERE status = 'published'/.test(sql)) return st;
    const bind = st.bind;
    st.bind = (...a) => { bind(...a); if (a[1] === 10) st.all = async () => ({ results: [] }); return st; };
    return st;
  };
  const r = await get(env, "/blog/page/2");
  assert.equal(r.status, 404);
  assert.match(r.headers.get("content-type"), /^text\/html/);
  assert.doesNotMatch(await r.text(), /No posts have been published/);
});
