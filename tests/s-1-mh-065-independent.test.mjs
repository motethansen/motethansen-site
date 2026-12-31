// Independent acceptance tests for S-1 (MH-065 (1) and (2)):
// update the Wine Dragons and Academic Tool links on the site.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const HOME_PATH = join(ROOT, "public", "index.html");
const RESUME_PATH = join(ROOT, "public", "resume", "index.html");
const SNAPSHOT_PATH = join(ROOT, "tests", "snapshots", "home.motethansen.sha256");
const HOME_CARDS_TEST_PATH = join(ROOT, "tests", "home-cards.test.mjs");
const PUBLIC_DIR = join(ROOT, "public");

const homeHtml = readFileSync(HOME_PATH, "utf8");
const resumeHtml = readFileSync(RESUME_PATH, "utf8");

function extractAttr(tag, name) {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? m[1] : null;
}

function extractSpanInner(html, className) {
  const openTag = `<span class="${className}">`;
  const start = html.indexOf(openTag);
  if (start < 0) return null;
  let pos = start + openTag.length;
  let depth = 1;
  const tagRe = /<\/?span\b[^>]*>/g;
  tagRe.lastIndex = pos;
  let m;
  while ((m = tagRe.exec(html)) !== null) {
    if (m[0].startsWith("</")) depth -= 1;
    else depth += 1;
    if (depth === 0) return html.slice(pos, m.index);
  }
  return null;
}

function parseProjectCards(html) {
  const cardsOpen = html.indexOf('<div class="cards">');
  assert.ok(cardsOpen >= 0, 'found <div class="cards">');
  const sectionClose = html.indexOf("</section>", cardsOpen);
  assert.ok(sectionClose > cardsOpen, "found closing </section> for projects");
  const chunk = html.slice(cardsOpen, sectionClose);

  const cards = [];
  for (const match of chunk.matchAll(/<a\b([^>]*\bclass="card"[^>]*)>([\s\S]*?)<\/a>/g)) {
    const attrs = match[1];
    const inner = match[2];
    const titleMatch = inner.match(/<h3 class="card__title">([\s\S]*?)<\/h3>/);
    const bodyMatch = inner.match(/<p class="card__body">([\s\S]*?)<\/p>/);
    cards.push({
      href: extractAttr(attrs, "href"),
      target: extractAttr(attrs, "target"),
      rel: extractAttr(attrs, "rel"),
      tag: extractSpanInner(inner, "card__tag"),
      title: titleMatch ? titleMatch[1] : null,
      body: bodyMatch ? bodyMatch[1] : null,
      linkHtml: extractSpanInner(inner, "card__link"),
    });
  }
  return cards;
}

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) out.push(...walkFiles(full));
    else if (st.isFile()) out.push(full);
  }
  return out;
}

function gitOrNull(args) {
  const res = spawnSync("git", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 24 });
  return res.status === 0 ? res.stdout : null;
}

function extractStyles(html) {
  const blocks = [...html.matchAll(/<style\b[^>]*>[\s\S]*?<\/style>/gi)].map((m) => m[0]);
  const inline = [...html.matchAll(/\bstyle="[^"]*"/gi)].map((m) => m[0]);
  return { blocks, inline };
}

test("S-1 (AC 1): Wine Dragons card in public/index.html links to https://winedragons.com with unchanged arrow", () => {
  const cards = parseProjectCards(homeHtml);
  const matches = cards.filter((c) => c.title === "Wine Dragons");
  assert.equal(matches.length, 1, "expected exactly one Wine Dragons card");
  const card = matches[0];
  assert.equal(card.href, "https://winedragons.com");
  assert.equal(card.linkHtml, 'winedragons.com <span aria-hidden="true">→</span>');
  assert.equal(card.target, "_blank");
  assert.equal(card.rel, "noopener");
});

test("S-1 (AC 2): public/resume/index.html WineDragons link points to https://winedragons.com with label 'winedragons.com →'", () => {
  assert.doesNotMatch(resumeHtml, /winedragons\.asia/i, "winedragons.asia must not remain in resume");
  const blockMatch = resumeHtml.match(/<div class="tl-org">WineDragons<\/div>[\s\S]*?<div class="tl-desc">([\s\S]*?)<\/div>/);
  assert.ok(blockMatch, "found WineDragons timeline item in resume");
  const links = [...blockMatch[1].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)];
  assert.equal(links.length, 1, "expected one link inside WineDragons resume description");
  const [, attrs, label] = links[0];
  assert.equal(extractAttr(attrs, "href"), "https://winedragons.com");
  assert.equal(label, "winedragons.com →");
  assert.equal(extractAttr(attrs, "target"), "_blank");
  assert.equal(extractAttr(attrs, "rel"), "noopener");
});

test("S-1 (AC 3): Academic Tool card in public/index.html links to https://academic-tool.com with unchanged arrow", () => {
  const cards = parseProjectCards(homeHtml);
  const matches = cards.filter((c) => c.title === "Academic Tool");
  assert.equal(matches.length, 1, "expected exactly one Academic Tool card");
  const card = matches[0];
  assert.equal(card.href, "https://academic-tool.com");
  assert.equal(card.linkHtml, 'academic-tool.com <span aria-hidden="true">→</span>');
  assert.equal(card.target, "_blank");
  assert.equal(card.rel, "noopener");
});

test("S-1 (AC 4): no file under public/ contains winedragons.asia or academictool.vizneo.com", () => {
  const offenders = [];
  for (const file of walkFiles(PUBLIC_DIR)) {
    const content = readFileSync(file, "latin1");
    if (/winedragons\.asia/i.test(content)) offenders.push(`${relative(ROOT, file)}: winedragons.asia`);
    if (/academictool\.vizneo\.com/i.test(content)) offenders.push(`${relative(ROOT, file)}: academictool.vizneo.com`);
  }
  assert.deepEqual(offenders, [], `old domains found under public/: ${offenders.join(", ")}`);
});

test("S-1 (AC 4): tests/home-cards.test.mjs exists, passes, and rejects broken links or old domains under public/", () => {
  assert.ok(existsSync(HOME_CARDS_TEST_PATH), "tests/home-cards.test.mjs must exist");

  const childEnv = { ...process.env };
  delete childEnv.NODE_TEST_CONTEXT;
  delete childEnv.CI_RAN_LOG;

  const direct = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "tests/home-cards.test.mjs"], {
    cwd: ROOT,
    env: childEnv,
    encoding: "utf8",
  });
  assert.equal(direct.status, 0, `tests/home-cards.test.mjs failed on repo:\n${direct.stdout}\n${direct.stderr}`);
  assert.match(direct.stdout, /^# pass [1-9]\d*$/m, `tests/home-cards.test.mjs ran no passing tests:\n${direct.stdout}`);

  const sandbox = mkdtempSync(join(tmpdir(), "mh-065-home-cards-"));
  const runInSandbox = (mutate) => {
    rmSync(join(sandbox, "public"), { recursive: true, force: true });
    cpSync(PUBLIC_DIR, join(sandbox, "public"), { recursive: true });
    mkdirSync(join(sandbox, "tests"), { recursive: true });
    cpSync(HOME_CARDS_TEST_PATH, join(sandbox, "tests", "home-cards.test.mjs"));
    if (mutate) mutate(sandbox);
    return spawnSync(process.execPath, ["--test", "--test-reporter=tap", "tests/home-cards.test.mjs"], {
      cwd: sandbox,
      env: childEnv,
      encoding: "utf8",
    });
  };

  try {
    const baseline = runInSandbox(null);
    assert.equal(
      baseline.status,
      0,
      `tests/home-cards.test.mjs must pass in isolated sandbox copy:\n${baseline.stdout}\n${baseline.stderr}`,
    );
    assert.match(baseline.stdout, /^# pass [1-9]\d*$/m, `sandbox run executed no passing tests:\n${baseline.stdout}`);

    const mutations = [
      {
        name: "Wine Dragons home href mutated",
        mutate(dir) {
          const p = join(dir, "public", "index.html");
          writeFileSync(p, readFileSync(p, "utf8").replace('href="https://winedragons.com"', 'href="https://wrong-wd.example"'));
        },
      },
      {
        name: "Wine Dragons home label mutated",
        mutate(dir) {
          const p = join(dir, "public", "index.html");
          writeFileSync(p, readFileSync(p, "utf8").replace("winedragons.com <span", "wrong-wd.example <span"));
        },
      },
      {
        name: "Academic Tool home href mutated",
        mutate(dir) {
          const p = join(dir, "public", "index.html");
          writeFileSync(p, readFileSync(p, "utf8").replace('href="https://academic-tool.com"', 'href="https://wrong-at.example"'));
        },
      },
      {
        name: "Academic Tool home label mutated",
        mutate(dir) {
          const p = join(dir, "public", "index.html");
          writeFileSync(p, readFileSync(p, "utf8").replace("academic-tool.com <span", "wrong-at.example <span"));
        },
      },
      {
        name: "Resume WineDragons href mutated",
        mutate(dir) {
          const p = join(dir, "public", "resume", "index.html");
          writeFileSync(p, readFileSync(p, "utf8").replace('href="https://winedragons.com"', 'href="https://wrong-resume.example"'));
        },
      },
      {
        name: "Resume WineDragons label mutated",
        mutate(dir) {
          const p = join(dir, "public", "resume", "index.html");
          writeFileSync(p, readFileSync(p, "utf8").replace("winedragons.com →", "wrong-resume.example →"));
        },
      },
      {
        name: "winedragons.asia injected in file under public/",
        mutate(dir) {
          writeFileSync(join(dir, "public", "probe-old-wd.txt"), "legacy https://winedragons.asia reference\n");
        },
      },
      {
        name: "academictool.vizneo.com injected in nested file under public/",
        mutate(dir) {
          mkdirSync(join(dir, "public", "nested"), { recursive: true });
          writeFileSync(join(dir, "public", "nested", "probe-old-at.txt"), "legacy academictool.vizneo.com reference\n");
        },
      },
    ];

    for (const { name, mutate } of mutations) {
      const res = runInSandbox(mutate);
      assert.notEqual(
        res.status,
        0,
        `expected tests/home-cards.test.mjs to FAIL when: ${name}\nstdout:\n${res.stdout}`,
      );
      assert.match(
        res.stdout,
        /^# fail [1-9]\d*$/m,
        `expected at least one failing test assertion when: ${name}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
      );
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("S-1 (AC 5): tests/snapshots/home.motethansen.sha256 matches current public/index.html", () => {
  const expected = readFileSync(SNAPSHOT_PATH, "utf8").trim();
  assert.match(expected, /^[0-9a-f]{64}$/, "snapshot must be a 64-character hex sha256");
  const actual = createHash("sha256").update(readFileSync(HOME_PATH)).digest("hex");
  assert.equal(actual, expected, "home.motethansen.sha256 does not match public/index.html");
});

test("S-1 (AC 6): all six project cards preserve exact tags, titles, bodies, order, target, and rel", () => {
  const expectedCards = [
    {
      tag: "Consumer AI",
      title: "Wine Dragons",
      body: "An exclusive community and marketplace for private dining and wine events. Share experiences, book unique culinary journeys, and elevate every meal with an AI sommelier designed to master the art of food and wine pairing.",
      href: "https://winedragons.com",
      linkHtml: 'winedragons.com <span aria-hidden="true">→</span>',
      target: "_blank",
      rel: "noopener",
    },
    {
      tag: "Website",
      title: "UrbanLife Works",
      body: "A community-driven marketplace designed for modern urban life. Empowering citizens to easily share and access fresh urban produce, engaging wellness activities, and supportive senior living experiences in one connected ecosystem.",
      href: "https://urbanlife.works",
      linkHtml: 'urbanlife.works <span aria-hidden="true">→</span>',
      target: "_blank",
      rel: "noopener",
    },
    {
      tag: "Open Source",
      title: "Distributed Agent Stack",
      body: "Multi-machine AI orchestration with Claude, Gemini, and Codex across a Tailscale mesh.",
      href: "https://github.com/motethansen/distributed-infra",
      linkHtml: 'github.com/motethansen/distributed-infra <span aria-hidden="true">→</span>',
      target: "_blank",
      rel: "noopener",
    },
    {
      tag: "Partnership",
      title: "ref.team",
      body: "A partnership focused on innovation and business scalability — helping organisations grow through hands-on consultancy and structured workshops.",
      href: "https://ref.team",
      linkHtml: 'ref.team <span aria-hidden="true">→</span>',
      target: "_blank",
      rel: "noopener",
    },
    {
      tag: "Consulting",
      title: "Vizneo",
      body: "My consulting practice operating under ref.team — delivering digital transformation, AI strategy, and innovation programmes to organisations navigating change.",
      href: "https://vizneo.com",
      linkHtml: 'vizneo.com <span aria-hidden="true">→</span>',
      target: "_blank",
      rel: "noopener",
    },
    {
      tag: "EdTech",
      title: "Academic Tool",
      body: "Peer evaluation platform for university classrooms — students rate group presentations across five dimensions, teachers get live dashboards and one-click PDF reports.",
      href: "https://academic-tool.com",
      linkHtml: 'academic-tool.com <span aria-hidden="true">→</span>',
      target: "_blank",
      rel: "noopener",
    },
  ];

  const actualCards = parseProjectCards(homeHtml);
  assert.deepEqual(actualCards, expectedCards);
});

test("S-1 (AC 6): diff against origin/main changes no card metadata, attributes, styles, or unrelated public files", (t) => {
  const baseHome = gitOrNull(["show", "origin/main:public/index.html"]);
  const baseResume = gitOrNull(["show", "origin/main:public/resume/index.html"]);
  if (baseHome === null || baseResume === null) {
    t.skip("origin/main ref not available in this git clone");
    return;
  }

  // No CSS file anywhere in the repo changed vs origin/main.
  const changedCss = execFileSync("git", ["diff", "--name-only", "origin/main", "--", "*.css"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  assert.deepEqual(changedCss, [], `no CSS files may change: ${changedCss.join(", ")}`);

  // Under public/, only index.html and resume/index.html may differ from origin/main.
  const changedPublic = execFileSync("git", ["diff", "--name-only", "origin/main", "--", "public/"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);
  const disallowedPublic = changedPublic.filter((f) => f !== "public/index.html" && f !== "public/resume/index.html");
  assert.deepEqual(disallowedPublic, [], `unexpected public/ files changed: ${disallowedPublic.join(", ")}`);

  // Inline styles and <style> blocks unchanged in both HTML files.
  assert.deepEqual(extractStyles(homeHtml), extractStyles(baseHome), "styles in public/index.html must not change");
  assert.deepEqual(extractStyles(resumeHtml), extractStyles(baseResume), "styles in public/resume/index.html must not change");

  // Cards in public/index.html have identical order, tag, title, body, target, rel compared to origin/main.
  const baseCards = parseProjectCards(baseHome);
  const currCards = parseProjectCards(homeHtml);
  assert.equal(currCards.length, baseCards.length, "card count must not change");
  for (let i = 0; i < baseCards.length; i++) {
    for (const field of ["tag", "title", "body", "target", "rel"]) {
      assert.equal(currCards[i][field], baseCards[i][field], `card ${i} (${baseCards[i].title}) ${field} changed`);
    }
  }

  // Byte-for-byte check: applying only the expected link/label replacements to origin/main yields current HTML.
  const expectedHome = baseHome
    .replace('href="https://winedragons.asia"', 'href="https://winedragons.com"')
    .replace('winedragons.asia <span aria-hidden="true">→</span>', 'winedragons.com <span aria-hidden="true">→</span>')
    .replace('href="https://academictool.vizneo.com"', 'href="https://academic-tool.com"')
    .replace('academictool.vizneo.com <span aria-hidden="true">→</span>', 'academic-tool.com <span aria-hidden="true">→</span>');
  assert.equal(homeHtml, expectedHome, "public/index.html has unexpected diff beyond the two card links and labels");

  const expectedResume = baseResume.replace(
    '<a href="https://winedragons.asia" target="_blank" rel="noopener">winedragons.asia →</a>',
    '<a href="https://winedragons.com" target="_blank" rel="noopener">winedragons.com →</a>',
  );
  assert.equal(resumeHtml, expectedResume, "public/resume/index.html has unexpected diff beyond the WineDragons link");
});
