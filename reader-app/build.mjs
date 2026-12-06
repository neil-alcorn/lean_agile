import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const text = value => typeof value === "string" && value.trim().length > 0;

export function renderChapter(chapter) {
  if (!/^synthetic-[a-z0-9-]+$/.test(chapter.version) ||
      !text(chapter.title) || !text(chapter.description) ||
      !Array.isArray(chapter.sections) || !chapter.sections.length) {
    throw new Error("Reader build requires a synthetic release with chapter metadata.");
  }
  const ids = new Set(["main", "participate"]);
  for (const { id, title, paragraphs } of chapter.sections) {
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]*$/.test(id) || ids.has(id) ||
        !text(title) || !Array.isArray(paragraphs) || !paragraphs.length || !paragraphs.every(text)) {
      throw new Error("Invalid or duplicate synthetic section.");
    }
    ids.add(id);
  }
  const links = chapter.sections.map(({ id, title }) =>
    `<li><a href="#${id}">${escape(title)}</a></li>`).join("");
  const sections = chapter.sections.map(({ id, title, paragraphs }) =>
    `<section id="${id}" aria-labelledby="${id}-title"><h2 id="${id}-title">${escape(title)}</h2>` +
    paragraphs.map(p => `<p>${escape(p)}</p>`).join("") + "</section>").join("\n");
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex, nofollow">
  <meta name="description" content="${escape(chapter.description)}">
  <title>${escape(chapter.title)} | Sane</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="styles.css">
</head>
<body>
  <a class="skip" href="#main">Skip to chapter</a>
  <header class="masthead"><span class="wordmark">Sane</span><span>Synthetic preview</span></header>
  <div class="layout">
    <nav aria-label="Chapter contents"><details><summary>Chapter contents</summary><ol>${links}</ol></details></nav>
    <main id="main" tabindex="-1">
      <article>
        <header class="chapter-header">
          <h1>${escape(chapter.title)}</h1>
          <p class="deck">${escape(chapter.description)}</p>
        </header>
        ${sections}
      </article>
      <aside id="participate" aria-labelledby="participate-title">
        <h2 id="participate-title">Continue the conversation</h2>
        <p>Private notes and moderated reader discussion will be available in the friends’ pilot.</p>
      </aside>
    </main>
  </div>
  <footer>Sample content for design and testing</footer>
</body>
</html>`;
}

export async function buildReader() {
  const dist = new URL("./dist/", import.meta.url);
  const allowed = ["index.html", "styles.css", "robots.txt"];
  await mkdir(dist, { recursive: true });
  for (const entry of await readdir(dist, { withFileTypes: true })) {
    if (!allowed.includes(entry.name) || !entry.isFile()) throw new Error("Unexpected reader build artifact: " + entry.name);
  }
  const chapter = JSON.parse(await readFile(new URL("./sample.json", import.meta.url), "utf8"));
  await writeFile(new URL("index.html", dist), renderChapter(chapter));
  await copyFile(new URL("./styles.css", import.meta.url), new URL("styles.css", dist));
  await writeFile(new URL("robots.txt", dist), "User-agent: *\nDisallow: /\n");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await buildReader();
