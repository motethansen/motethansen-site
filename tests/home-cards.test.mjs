import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const PUBLIC = fileURLToPath(new URL("../public/", import.meta.url));
const home = readFileSync(join(PUBLIC, "index.html"), "utf8");
const resume = readFileSync(join(PUBLIC, "resume/index.html"), "utf8");

// The one project card with this title, so a link cannot pass by sitting on another card.
const card = title => {
  const found = [...home.matchAll(/<a class="card"[\s\S]*?<\/a>/g)].map(m => m[0])
    .filter(c => c.includes(`<h3 class="card__title">${title}</h3>`));
  assert.equal(found.length, 1, `exactly one ${title} card`);
  return found[0];
};

for (const [title, domain] of [["Wine Dragons", "winedragons.com"], ["Academic Tool", "academic-tool.com"]]) {
  test(`home page ${title} card links to ${domain}`, () => {
    const html = card(title);
    assert.equal(html.match(/^<a class="card" href="([^"]*)"/)?.[1], `https://${domain}`);
    assert.equal(html.match(/<span class="card__link">([\s\S]*?) <span aria-hidden="true">→<\/span><\/span>/)?.[1], domain);
  });
}

test("home page has nine project cards", () => {
  const section = home.match(/<section id="projects"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.equal(section.match(/<a class="card"/g)?.length, 9);
});

test("home page cards are in the expected order", () => {
  const section = home.match(/<section id="projects"[\s\S]*?<\/section>/)?.[0] ?? "";
  assert.deepEqual([...section.matchAll(/<h3 class="card__title">([\s\S]*?)<\/h3>/g)].map(m => m[1]), [
    "Wine Dragons", "UrbanLife Works", "Distributed Agent Stack",
    "ref.team", "Vizneo", "Academic Tool",
    "n-swarm.com", "budgetcanvas.app", "simagent.trade",
  ]);
});

for (const [domain, tag, description] of [
  ["n-swarm.com", "AI PLATFORM", "A platform with distributed agents, which is planned to be used in many scenarios. Currently the development is focusing on a SCRUM team with an orchestrator."],
  ["budgetcanvas.app", "FINANCE", "A personalised budget finance platform, based on a simple excel template."],
  ["simagent.trade", "FINTECH", "A trading simulator using AI agents to process real time data and simulate user selected portfolio and examples."],
]) {
  test(`home page has a ${domain} card`, () => {
    const html = card(domain);
    const open = html.match(/^<a [^>]*>/)[0];
    assert.ok(open.includes(` href="https://${domain}"`), "href");
    assert.ok(open.includes(' rel="noopener"'), "rel");
    assert.ok(open.includes(' target="_blank"'), "target");
    assert.equal(html.match(/<span class="card__link">([\s\S]*?) <span aria-hidden="true">→<\/span><\/span>/)?.[1], domain);
    assert.equal(html.match(/<span class="card__tag">([\s\S]*?)<\/span>/)?.[1], tag, "tag");
    assert.equal(html.match(/<p class="card__body">([\s\S]*?)<\/p>/)?.[1], description, "description");
  });
}

test("resume links to winedragons.com", () => {
  const links = [...resume.matchAll(/<a\b[^>]*href="([^"]*winedragons[^"]*)"[^>]*>([\s\S]*?)<\/a>/g)];
  assert.deepEqual(links.map(m => [m[1], m[2]]), [["https://winedragons.com", "winedragons.com →"]]);
});

test("no file under public/ names a replaced address", () => {
  const files = readdirSync(PUBLIC, { recursive: true, withFileTypes: true }).filter(e => e.isFile())
    .map(e => join(e.parentPath ?? e.path, e.name));
  assert.ok(files.includes(join(PUBLIC, "resume/index.html")), "the scan reaches subfolders");
  for (const file of files) {
    const text = readFileSync(file, "utf8").toLowerCase();
    for (const old of ["winedragons.asia", "academictool.vizneo.com"]) assert.ok(!text.includes(old), `${file} contains ${old}`);
  }
});
