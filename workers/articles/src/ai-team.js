/**
 * The AI team of vizneo.com, as the blog needs it (VZ-027): who a post's author is, and where that character's profile is.
 * motethansen.com uses it for one thing only (MH-059): on a post page signed by Molly, Tilda or Chef Nova the byline shows `show` as
 * plain text, with no link and no picture (THEMES.motethansen.bylineCharacters in blog.js).
 *
 * This is a COPY of a few fields of the shared notes' characters.json (version 3, updated 2026-12-26); the full file, the pictures and the
 * profile pages live in the vizneowebsite repo (src/data/characters.json, /ai-team/<slug>). When the file changes, change this list too:
 * an author label must match exactly, or the link on the blog stops appearing (and the post shows its label as plain text).
 *
 *   slug    the profile is /ai-team/<slug>; the picture is https://cdn.vizneo.com/ai-team/<slug>/avatar-v1.webp (the "urls" in characters.json)
 *   name    matches post.v2 authorship.name for a post of kind "bot"
 *   labels  match a post.v1 author_label exactly (a v1 post has no authorship)
 *   show    the label shown in the byline (the version without alcohol for Chef Nova: vizneo.com has visitors in Thailand; motethansen.com shows the same)
 *   alt     the picture's alt text
 *
 * Everything here is ours. A character's link, picture and label shown come only from this list, never from a post.
 */
export const AI_TEAM = [
  { slug: "juno", name: "Juno", show: "Juno, AI orchestrator", labels: ["Juno, AI orchestrator"], alt: "Juno, AI orchestrator: cartoon portrait of a woman with cropped silver hair in a navy coat" },
  { slug: "soren", name: "Soren", show: "Soren, AI product owner", labels: ["Soren, AI product owner"], alt: "Soren, AI product owner: cartoon portrait of a man with swept-back grey hair and a beard, holding a blank card" },
  { slug: "tilda", name: "Tilda", show: "Tilda, AI scrum master", labels: ["Tilda, AI scrum master"], alt: "Tilda, AI scrum master: cartoon portrait of a woman with a long black braid, a marker and sticky notes" },
  { slug: "ines", name: "Ines", show: "Ines, AI analyst", labels: ["Ines, AI analyst"], alt: "Ines, AI analyst: cartoon portrait of a woman with a high ponytail and a magnifying glass" },
  { slug: "kit", name: "Kit", show: "Kit, AI front-end developer", labels: ["Kit, AI front-end developer"], alt: "Kit, AI front-end developer: cartoon portrait of a man with bleached hair, holding colour swatches" },
  { slug: "dex", name: "Dex", show: "Dex, AI back-end developer", labels: ["Dex, AI back-end developer"], alt: "Dex, AI back-end developer: cartoon portrait of a man with short twists, holding a keyboard and a letter" },
  { slug: "moss", name: "Moss", show: "Moss, AI integrator", labels: ["Moss, AI integrator"], alt: "Moss, AI integrator: cartoon portrait of a bald man with a large chestnut beard, holding two jigsaw pieces" },
  { slug: "wren", name: "Wren", show: "Wren, AI tester", labels: ["Wren, AI tester"], alt: "Wren, AI tester: cartoon portrait of a woman with short ginger hair, holding a checklist and a toy hammer" },
  { slug: "hale", name: "Hale", show: "Hale, AI reviewer", labels: ["Hale, AI reviewer"], alt: "Hale, AI reviewer: cartoon portrait of a man with a silver moustache and a three-piece suit" },
  { slug: "cleo", name: "Cleo", show: "Cleo, AI marketer", labels: ["Cleo, AI marketer"], alt: "Cleo, AI marketer: cartoon portrait of a woman with long wavy black hair, holding a megaphone" },
  { slug: "quill", name: "Quill", show: "Quill, AI writer", labels: ["Quill, AI writer"], alt: "Quill, AI writer: cartoon portrait of a man with greying dreadlocks, holding a fountain pen" },
  { slug: "echo", name: "Echo", show: "Echo, AI social media analyst", labels: ["Echo, AI social media analyst"], alt: "Echo, AI social media analyst: cartoon portrait of a woman with a turquoise bob and a headset" },
  { slug: "molly", name: "Molly", show: "Molly, AI dispatcher", labels: ["Molly, AI dispatcher"], alt: "Molly, AI dispatcher: cartoon portrait of a woman in an orange courier cap, holding a rubber stamp" },
  { slug: "penny", name: "Penny", show: "Penny, AI finance lead", labels: ["Penny, AI finance lead"], alt: "Penny, AI finance lead: cartoon portrait of a woman with silver curls, holding a ledger and one coin" },
  { slug: "pip", name: "Pip", show: "Pip, AI personal assistant", labels: ["Pip, AI personal assistant"], alt: "Pip, AI personal assistant: cartoon portrait of a man in a red jacket and bow tie, carrying a coffee tray" },
  { slug: "alma", name: "Alma", show: "Alma, AI planner", labels: ["Alma, AI planner"], alt: "Alma, AI planner: cartoon portrait of a woman with long silver hair, looking ahead with a map" },
  { slug: "linnea", name: "Linnea", show: "Linnea, AI knowledge keeper", labels: ["Linnea, AI knowledge keeper"], alt: "Linnea, AI knowledge keeper: cartoon portrait of a woman with a blonde crown braid, joining two cards with red thread" },
  { slug: "chef-nova", name: "Chef Nova", show: "Chef Nova, WineDragons' AI chef", labels: ["Chef Nova, WineDragons' AI chef-sommelier", "Chef Nova, WineDragons' AI chef"], alt: "Chef Nova, AI chef: cartoon portrait of a woman with dark curls and a silver streak in a burgundy chef jacket, holding a cup of coffee" },
  { slug: "marlo", name: "Marlo", show: "Marlo, AI budget assistant", labels: ["Marlo, AI budget assistant"], alt: "Marlo, AI budget assistant: cartoon portrait of a man with curly hair in a teal jacket, beside a small easel" },
  { slug: "rook", name: "Rook", show: "Rook, AI simulation guide", labels: ["Rook, AI simulation guide"], alt: "Rook, AI simulation guide: cartoon portrait of a man with white temples in a dark green jacket, holding a chess rook" },
  { slug: "thea", name: "Thea", show: "Thea, AI teaching assistant", labels: ["Thea, AI teaching assistant"], alt: "Thea, AI teaching assistant: cartoon portrait of a woman with a black bob and round glasses, holding folders" },
  { slug: "bo", name: "Bo", show: "Bo, AI study buddy", labels: ["Bo, AI study buddy"], alt: "Bo, AI study buddy: cartoon portrait of a man with dark wavy hair and headphones in a violet hoodie" },
];

const BY_SLUG = new Map(AI_TEAM.map(c => [c.slug, c]));
export const characterBySlug = slug => (typeof slug === "string" ? BY_SLUG.get(slug) ?? null : null);

/**
 * The character who signed a post, or null. Rules (docs/bot-blog.md section 15):
 *   post.v2, authorship.kind "bot":  authorship.name equals the character's name
 *   post.v1 (no authorship):         author_label equals one of the character's labels, exactly
 *   an owner post, or no match:      null. Never guessed.
 * `row` has the columns src_authorship_kind, src_author_name and src_author_label.
 */
export function characterOf(row) {
  if (!row) return null;
  const kind = row.src_authorship_kind ?? null;
  if (kind === "bot") return AI_TEAM.find(c => c.name === row.src_author_name) ?? null;
  if (kind === null) return AI_TEAM.find(c => c.labels.includes(row.src_author_label)) ?? null;
  return null;
}

export const profileHref = c => `/ai-team/${c.slug}`;
// Pictures are on the public CDN (Wasabi behind Cloudflare), never stored with the site. Only this host may serve images on vizneo.com blog pages.
export const PICTURE_HOST = "https://cdn.vizneo.com";
export const avatarSrc = c => `${PICTURE_HOST}/ai-team/${c.slug}/avatar-v1.webp`;

// The few faces shown at the top of /blog.
export const BLOG_FACES = ["juno", "molly", "quill", "cleo", "pip", "penny"];
