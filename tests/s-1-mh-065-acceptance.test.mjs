/**
 * Independent acceptance tests for story S-1 (MH-065 (1) and (2)):
 * Update the Wine Dragons and Academic Tool links on motethansen.com.
 *
 * Written strictly from the acceptance criteria and public interfaces.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const HOME_HTML_PATH = path.join(PUBLIC_DIR, "index.html");
const RESUME_HTML_PATH = path.join(PUBLIC_DIR, "resume", "index.html");
const SNAPSHOT_PATH = path.join(ROOT, "tests", "snapshots", "home.motethansen.sha256");
const HOME_CARDS_TEST_PATH = path.join(ROOT, "tests", "home-cards.test.mjs");

const EXPECTED_BASELINE_CARDS = [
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

function parseAttributes(openTag) {
  const attrs = {};
  for (const m of openTag.matchAll(/\b([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*"([^"]*)"/g)) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

function parseProjectCards(html) {
  const cardsBlockMatch = html.match(/<div\s+class="cards">([\s\S]*?)<\/div>/);
  assert.ok(cardsBlockMatch, "Expected <div class=\"cards\"> block in public/index.html");
  const cardsBlock = cardsBlockMatch[1];

  const cards = [];
  for (const m of cardsBlock.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)) {
    const attrs = parseAttributes(m[1]);
    const inner = m[2];
    const tagMatch = inner.match(/<span\s+class="card__tag">([\s\S]*?)<\/span>/);
    const titleMatch = inner.match(/<h3\s+class="card__title">([\s\S]*?)<\/h3>/);
    const bodyMatch = inner.match(/<p\s+class="card__body">([\s\S]*?)<\/p>/);
    const linkMatch = inner.match(
      /<span\s+class="card__link">((?:(?!<span\b|<\/span>)[\s\S]|<span\b[^>]*>[\s\S]*?<\/span>)*)<\/span>/,
    );
    cards.push({
      raw: m[0],
      attrs,
      tag: tagMatch ? tagMatch[1] : null,
      title: titleMatch ? titleMatch[1] : null,
      body: bodyMatch ? bodyMatch[1] : null,
      linkHtml: linkMatch ? linkMatch[1] : null,
    });
  }
  return cards;
}

function walkFiles(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...walkFiles(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

function resolvePreStoryBase() {
  let headSha = "";
  try {
    headSha = execFileSync("git", ["rev-parse", "HEAD"], {
      cwd: ROOT,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
  for (const ref of ["main", "origin/main"]) {
    try {
      const base = execFileSync("git", ["merge-base", "HEAD", ref], {
        cwd: ROOT,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      }).trim();
      if (base && base !== headSha) {
        const baseHome = gitShow(base, "public/index.html");
        if (baseHome.includes("winedragons.asia")) return base;
      }
    } catch {
      // Try next candidate ref
    }
  }
  return null;
}

function gitShow(ref, relPath) {
  return execFileSync("git", ["show", `${ref}:${relPath}`], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 1 << 24,
  });
}

function runHomeCardsTestIn(cwd) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("NODE_TEST") || key === "CI_RAN_LOG") delete env[key];
  }
  return spawnSync(process.execPath, ["--test", "--test-reporter=tap", "tests/home-cards.test.mjs"], {
    cwd,
    env,
    encoding: "utf8",
  });
}

function makeTempWorkspace() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "s1-mh065-test-"));
  fs.cpSync(PUBLIC_DIR, path.join(tmp, "public"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "tests"), { recursive: true });
  fs.copyFileSync(HOME_CARDS_TEST_PATH, path.join(tmp, "tests", "home-cards.test.mjs"));
  return tmp;
}

// ---------------------------------------------------------------------------
// Criterion 1: Wine Dragons card on public/index.html
// ---------------------------------------------------------------------------
test("AC1: Wine Dragons card in public/index.html links to https://winedragons.com with 'winedragons.com' and unchanged arrow", () => {
  const html = fs.readFileSync(HOME_HTML_PATH, "utf8");
  const cards = parseProjectCards(html);
  const matching = cards.filter((c) => c.title === "Wine Dragons");

  assert.equal(matching.length, 1, "Expected exactly one Wine Dragons card");
  const card = matching[0];
  assert.equal(card.attrs.href, "https://winedragons.com");
  assert.equal(card.linkHtml, 'winedragons.com <span aria-hidden="true">→</span>');
  assert.equal(card.attrs.target, "_blank");
  assert.equal(card.attrs.rel, "noopener");

  const base = resolvePreStoryBase();
  if (base) {
    const baseCards = parseProjectCards(gitShow(base, "public/index.html"));
    const baseCard = baseCards.find((c) => c.title === "Wine Dragons");
    assert.ok(baseCard, "Baseline Wine Dragons card should exist on main");
    const baseArrow = baseCard.linkHtml.slice(baseCard.linkHtml.indexOf(" "));
    const newArrow = card.linkHtml.slice(card.linkHtml.indexOf(" "));
    assert.equal(newArrow, baseArrow, "Arrow markup after label must match baseline");
  }
});

// ---------------------------------------------------------------------------
// Criterion 2: Wine Dragons link on public/resume/index.html
// ---------------------------------------------------------------------------
test("AC2: Former winedragons.asia link in public/resume/index.html goes to https://winedragons.com with label 'winedragons.com →'", () => {
  const resumeHtml = fs.readFileSync(RESUME_HTML_PATH, "utf8");
  assert.doesNotMatch(resumeHtml, /winedragons\.asia/i, "winedragons.asia must not remain in public/resume/index.html");

  const wineDragonsItem = resumeHtml.match(
    /<div class="tl-item">[\s\S]*?<div class="tl-org">WineDragons<\/div>[\s\S]*?<\/div>\s*<\/div>/,
  );
  assert.ok(wineDragonsItem, "Expected WineDragons timeline item in public/resume/index.html");

  const anchors = [...wineDragonsItem[0].matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map((m) => ({
    attrs: parseAttributes(m[1]),
    text: m[2],
  }));
  assert.equal(anchors.length, 1, "Expected exactly one link in WineDragons resume entry");
  assert.equal(anchors[0].attrs.href, "https://winedragons.com");
  assert.equal(anchors[0].text, "winedragons.com →");
  assert.equal(anchors[0].attrs.target, "_blank");
  assert.equal(anchors[0].attrs.rel, "noopener");
});

// ---------------------------------------------------------------------------
// Criterion 3: Academic Tool card on public/index.html
// ---------------------------------------------------------------------------
test("AC3: Academic Tool card in public/index.html links to https://academic-tool.com with 'academic-tool.com' and unchanged arrow", () => {
  const html = fs.readFileSync(HOME_HTML_PATH, "utf8");
  const cards = parseProjectCards(html);
  const matching = cards.filter((c) => c.title === "Academic Tool");

  assert.equal(matching.length, 1, "Expected exactly one Academic Tool card");
  const card = matching[0];
  assert.equal(card.attrs.href, "https://academic-tool.com");
  assert.equal(card.linkHtml, 'academic-tool.com <span aria-hidden="true">→</span>');
  assert.equal(card.attrs.target, "_blank");
  assert.equal(card.attrs.rel, "noopener");

  const base = resolvePreStoryBase();
  if (base) {
    const baseCards = parseProjectCards(gitShow(base, "public/index.html"));
    const baseCard = baseCards.find((c) => c.title === "Academic Tool");
    assert.ok(baseCard, "Baseline Academic Tool card should exist on main");
    const baseArrow = baseCard.linkHtml.slice(baseCard.linkHtml.indexOf(" "));
    const newArrow = card.linkHtml.slice(card.linkHtml.indexOf(" "));
    assert.equal(newArrow, baseArrow, "Arrow markup after label must match baseline");
  }
});

// ---------------------------------------------------------------------------
// Criterion 4: tests/home-cards.test.mjs behavior and public/ sweep
// ---------------------------------------------------------------------------
test("AC4: no file under public/ contains 'winedragons.asia' or 'academictool.vizneo.com'", () => {
  const offenders = [];
  for (const file of walkFiles(PUBLIC_DIR)) {
    const content = fs.readFileSync(file, "latin1");
    if (/winedragons\.asia/i.test(content)) {
      offenders.push(`${path.relative(ROOT, file)} contains winedragons.asia`);
    }
    if (/academictool\.vizneo\.com/i.test(content)) {
      offenders.push(`${path.relative(ROOT, file)} contains academictool.vizneo.com`);
    }
  }
  assert.deepEqual(offenders, [], `Legacy URLs found under public/: ${offenders.join("; ")}`);
});

test("AC4: tests/home-cards.test.mjs exists and passes on the current repository", () => {
  assert.ok(fs.existsSync(HOME_CARDS_TEST_PATH), "tests/home-cards.test.mjs must exist");
  const res = runHomeCardsTestIn(ROOT);
  assert.equal(
    res.status,
    0,
    `Expected tests/home-cards.test.mjs to pass (exit 0), got ${res.status}\nstdout:\n${res.stdout}\nstderr:\n${res.stderr}`,
  );
  assert.match(res.stdout, /# pass [1-9]\d*/, `Expected passing TAP tests in output:\n${res.stdout}`);
  assert.match(res.stdout, /# fail 0\b/, `Expected zero failing TAP tests in output:\n${res.stdout}`);
});

test("AC4: tests/home-cards.test.mjs fails on broken home links, broken resume link, or legacy domains anywhere under public/", (t) => {
  const mutations = [
    {
      name: "Wine Dragons home href mutated",
      mutate(tmp) {
        const p = path.join(tmp, "public", "index.html");
        fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("https://winedragons.com", "https://example.invalid"));
      },
    },
    {
      name: "Wine Dragons home label mutated",
      mutate(tmp) {
        const p = path.join(tmp, "public", "index.html");
        fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("winedragons.com <span", "example.invalid <span"));
      },
    },
    {
      name: "Academic Tool home href mutated",
      mutate(tmp) {
        const p = path.join(tmp, "public", "index.html");
        fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("https://academic-tool.com", "https://example.invalid"));
      },
    },
    {
      name: "Academic Tool home label mutated",
      mutate(tmp) {
        const p = path.join(tmp, "public", "index.html");
        fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("academic-tool.com <span", "example.invalid <span"));
      },
    },
    {
      name: "Resume Wine Dragons href mutated",
      mutate(tmp) {
        const p = path.join(tmp, "public", "resume", "index.html");
        fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("https://winedragons.com", "https://example.invalid"));
      },
    },
    {
      name: "Resume Wine Dragons label mutated",
      mutate(tmp) {
        const p = path.join(tmp, "public", "resume", "index.html");
        fs.writeFileSync(p, fs.readFileSync(p, "utf8").replace("winedragons.com →", "example.invalid →"));
      },
    },
    {
      name: "Legacy winedragons.asia introduced in nested file under public/",
      mutate(tmp) {
        const dir = path.join(tmp, "public", "nested-check");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "probe.txt"), "stale reference: https://winedragons.asia\n");
      },
    },
    {
      name: "Legacy academictool.vizneo.com introduced in nested file under public/",
      mutate(tmp) {
        const dir = path.join(tmp, "public", "nested-check");
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, "probe.txt"), "stale reference: https://academictool.vizneo.com\n");
      },
    },
  ];

  // First ensure an unmutated copy in a temp dir passes and actually executes tests.
  const controlTmp = makeTempWorkspace();
  t.after(() => fs.rmSync(controlTmp, { recursive: true, force: true }));
  const controlRes = runHomeCardsTestIn(controlTmp);
  assert.equal(
    controlRes.status,
    0,
    `Control run of tests/home-cards.test.mjs in temp workspace failed:\n${controlRes.stdout}\n${controlRes.stderr}`,
  );
  assert.match(
    controlRes.stdout,
    /# pass [1-9]\d*/,
    `Control run did not execute any passing tests:\n${controlRes.stdout}`,
  );

  for (const m of mutations) {
    const tmp = makeTempWorkspace();
    try {
      m.mutate(tmp);
      const res = runHomeCardsTestIn(tmp);
      assert.notEqual(
        res.status,
        0,
        `tests/home-cards.test.mjs unexpectedly passed when: ${m.name}\nstdout:\n${res.stdout}`,
      );
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
});

// ---------------------------------------------------------------------------
// Criterion 5: tests/snapshots/home.motethansen.sha256 matches public/index.html
// ---------------------------------------------------------------------------
test("AC5: tests/snapshots/home.motethansen.sha256 matches SHA-256 of current public/index.html", () => {
  const actualSha = createHash("sha256").update(fs.readFileSync(HOME_HTML_PATH)).digest("hex");
  const snapshotSha = fs.readFileSync(SNAPSHOT_PATH, "utf8").trim();

  assert.match(snapshotSha, /^[0-9a-f]{64}$/, "Snapshot file must contain a 64-character lowercase hex SHA-256");
  assert.equal(snapshotSha, actualSha, "home.motethansen.sha256 must match public/index.html");

  const base = resolvePreStoryBase();
  if (base) {
    const baseSha = gitShow(base, "tests/snapshots/home.motethansen.sha256").trim();
    assert.notEqual(snapshotSha, baseSha, "Snapshot hash must be updated from main's old public/index.html");
  }
});

// ---------------------------------------------------------------------------
// Criterion 6: Diff preserves card titles, bodies, tags, order, target/rel, and styles
// ---------------------------------------------------------------------------
test("AC6: all project cards retain exact title, body, tag, order, target, and rel attributes", () => {
  const html = fs.readFileSync(HOME_HTML_PATH, "utf8");
  const cards = parseProjectCards(html);

  assert.equal(cards.length, EXPECTED_BASELINE_CARDS.length, "Card count must remain unchanged");
  for (let i = 0; i < EXPECTED_BASELINE_CARDS.length; i++) {
    const expected = EXPECTED_BASELINE_CARDS[i];
    const actual = cards[i];
    assert.equal(actual.title, expected.title, `Card ${i} title/order changed`);
    assert.equal(actual.tag, expected.tag, `Card ${expected.title} tag changed`);
    assert.equal(actual.body, expected.body, `Card ${expected.title} body changed`);
    assert.equal(actual.attrs.class, "card", `Card ${expected.title} class changed`);
    assert.equal(actual.attrs.target, expected.target, `Card ${expected.title} target changed`);
    assert.equal(actual.attrs.rel, expected.rel, `Card ${expected.title} rel changed`);
    assert.equal(actual.attrs.href, expected.href, `Card ${expected.title} href unexpected`);
    assert.equal(actual.linkHtml, expected.linkHtml, `Card ${expected.title} link HTML unexpected`);
  }
});

test("AC6: diff against pre-story main changes only the target links and no styles, other cards, or unrelated attributes", () => {
  const base = resolvePreStoryBase();
  if (!base) {
    // Story already merged into main; static card/attribute invariants are still enforced above.
    return;
  }

  const baseHome = gitShow(base, "public/index.html");
  const currHome = fs.readFileSync(HOME_HTML_PATH, "utf8");
  const baseCards = parseProjectCards(baseHome);
  const currCards = parseProjectCards(currHome);

  assert.equal(currCards.length, baseCards.length, "Card count changed vs main");
  for (let i = 0; i < baseCards.length; i++) {
    const b = baseCards[i];
    const c = currCards[i];
    assert.equal(c.title, b.title, `Card order/title changed at index ${i}`);
    assert.equal(c.tag, b.tag, `Card tag changed for ${b.title}`);
    assert.equal(c.body, b.body, `Card body changed for ${b.title}`);
    assert.equal(c.attrs.target, b.attrs.target, `Card target attribute changed for ${b.title}`);
    assert.equal(c.attrs.rel, b.attrs.rel, `Card rel attribute changed for ${b.title}`);
    assert.equal(c.attrs.class, b.attrs.class, `Card class attribute changed for ${b.title}`);
    if (b.title !== "Wine Dragons" && b.title !== "Academic Tool") {
      assert.equal(c.raw, b.raw, `Unrelated card ${b.title} was modified`);
    }
  }

  // Reverting only the two intended domain replacements must reproduce main's public/index.html byte-for-byte.
  const revertedHome = currHome
    .replaceAll("https://winedragons.com", "https://winedragons.asia")
    .replaceAll("winedragons.com <span", "winedragons.asia <span")
    .replaceAll("https://academic-tool.com", "https://academictool.vizneo.com")
    .replaceAll("academic-tool.com <span", "academictool.vizneo.com <span");
  assert.equal(revertedHome, baseHome, "public/index.html has changes beyond the two Wine Dragons / Academic Tool links");

  // Reverting only the Wine Dragons link on public/resume/index.html must reproduce main's resume byte-for-byte.
  const baseResume = gitShow(base, "public/resume/index.html");
  const currResume = fs.readFileSync(RESUME_HTML_PATH, "utf8");
  const revertedResume = currResume
    .replaceAll("https://winedragons.com", "https://winedragons.asia")
    .replaceAll("winedragons.com →", "winedragons.asia →");
  assert.equal(revertedResume, baseResume, "public/resume/index.html has changes beyond the former winedragons.asia link");

  // Ensure no CSS/style files or other public/ files changed relative to main.
  const changedPublicFiles = execFileSync("git", ["diff", "--name-only", base, "--", "public/"], {
    cwd: ROOT,
    encoding: "utf8",
  })
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean)
    .sort();

  assert.deepEqual(
    changedPublicFiles,
    ["public/index.html", "public/resume/index.html"],
    `Only public/index.html and public/resume/index.html may change under public/; got: ${changedPublicFiles.join(", ")}`,
  );
});
