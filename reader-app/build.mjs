import { copyFile, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createHash } from "node:crypto";

const escape = value => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");
const text = value => typeof value === "string" && value.trim().length > 0;

function participationForm(mode, chapter) {
  const discussion = mode === "discussion";
  const options = chapter.sections.map(({ id, title }) => `<option value="${id}">${escape(title)}</option>`).join("");
  return `<form method="post" action="/api/submissions" data-feedback="${mode}" data-version="${escape(chapter.version)}">
    ${discussion ? '<p data-reply-context hidden></p><button type="button" data-cancel-reply hidden>Cancel reply</button>' : ''}
    <label>Passage <select name="section" required>${options}</select></label>
    <label>${discussion ? 'Comment' : 'Private note'} <textarea name="text" required maxlength="3000" rows="5"></textarea></label>
    <label>Exact quote from the passage (optional) <input name="quote" maxlength="400"></label>
    <label>${discussion ? 'Display name' : 'Your name, visible only to Neil'} (optional) <input name="displayName" maxlength="80" autocomplete="nickname"></label>
    <label>Contact email (optional) <input name="contact" type="email" maxlength="254" autocomplete="email" aria-describedby="${mode}-contact"></label>
    <small id="${mode}-contact">Only Neil can see your contact email. It will be deleted within 90 days after the pilot ends.</small>
    <label>Permission for possible book use
      <select name="reuse"><option value="none">Ask me first</option><option value="verbatim">Quote without attribution</option><option value="attributed">Quote with the name I provided</option></select>
    </label>
    ${discussion ? '<label class="check"><input type="checkbox" name="confirmAudience" required> I agree that invited readers can see my comment after review.</label><label class="check"><input type="checkbox" name="publicConsent"> If this discussion later goes public, I agree that this comment and my chosen display name may be published.</label>' : '<p>Your note goes privately to Neil.</p>'}
    <button type="submit">${discussion ? 'Post for review' : 'Send private note'}</button>
    <p role="status" data-submit-status></p>
  </form>`;
}

export function renderChapter(chapter) {
  if (!/^synthetic-[a-z0-9-]+$/.test(chapter.version) ||
      !text(chapter.title) || !text(chapter.description) ||
      !Array.isArray(chapter.sections) || !chapter.sections.length) {
    throw new Error("Reader build requires a synthetic release with chapter metadata.");
  }
  const ids = new Set(["main", "participate", "participate-title", "private-feedback", "discussion", "private-contact", "discussion-contact"]);
  for (const { id, title, paragraphs } of chapter.sections) {
    if (typeof id !== "string" || !/^[a-z][a-z0-9-]*$/.test(id) || ids.has(id) || ids.has(`${id}-title`) ||
        !text(title) || !Array.isArray(paragraphs) || !paragraphs.length || !paragraphs.every(text)) {
      throw new Error("Invalid or duplicate synthetic section.");
    }
    ids.add(id);
    ids.add(`${id}-title`);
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
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <meta name="robots" content="noindex, nofollow">
  <meta name="description" content="${escape(chapter.description)}">
  <title>${escape(chapter.title)} | Sane</title>
  <link rel="icon" href="data:,">
  <link rel="stylesheet" href="styles.css">
  <link rel="stylesheet" href="product-support.css">
  <script src="participation.js" defer></script>
  <script src="product-support.js" defer></script>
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
        <details id="private-feedback"><summary>Write a private note to Neil</summary>
          ${participationForm("private", chapter)}
        </details>
        <details id="discussion"><summary>Chapter discussion</summary>
          <h3>Discuss ${escape(chapter.title)}</h3>
          <p class="muted">Approved comments are visible to invited readers.</p>
          <p data-discussion-status role="status"></p>
          <button type="button" data-retry-discussion hidden>Try loading discussion again</button>
          <div data-thread aria-label="Approved discussion"></div>
          ${participationForm("discussion", chapter)}
          <p><a href="#main">Return to chapter</a></p>
        </details>
        <noscript><p>Turn on JavaScript to send a note or join the discussion.</p></noscript>
      </aside>
    </main>
  </div>
  <footer>
    <details class="product-support" data-product-support="reader">
      <summary>Reading help and issue reporting</summary>
      <p>Use Chapter contents to jump to a passage. Write a private note to Neil for feedback on the chapter, or join the discussion to share a comment with invited readers after review.</p>
      <p>Use the issue form here for problems with the site. Static help is available here. The live help assistant is not connected.</p>
    </details>
    <p data-product-version>Build information requires JavaScript.</p>
  </footer>
</body>
</html>`;
}

export async function buildReader() {
  const dist = new URL("./dist/", import.meta.url);
  const copied = ["styles.css", "participation.js", "inbox.html", "inbox.js"];
  const shared = ["product-support.css", "product-support.js"];
  const allowed = ["index.html", "robots.txt", "product-meta.json", ...copied, ...shared];
  await mkdir(dist, { recursive: true });
  for (const entry of await readdir(dist, { withFileTypes: true })) {
    if (!allowed.includes(entry.name) || !entry.isFile()) throw new Error("Unexpected reader build artifact: " + entry.name);
  }
  const chapter = JSON.parse(await readFile(new URL("./sample.json", import.meta.url), "utf8"));
  const html = renderChapter(chapter);
  await writeFile(new URL("index.html", dist), html);
  for (const file of copied) await copyFile(new URL(file, import.meta.url), new URL(file, dist));
  for (const file of shared) await copyFile(new URL(`../review-app/public/${file}`, import.meta.url), new URL(file, dist));
  const fingerprint = createHash("sha256").update(html);
  for (const file of [...copied, ...shared]) fingerprint.update(await readFile(new URL(file, dist)));
  for (const file of ["worker.mjs", "access.mjs", "feedback-store.mjs", "cloudflare.config.ts",
    "../review-app/lib/product-issue.mjs", "migrations/0001_feedback.sql", "migrations/0002_product_issues.sql"]) {
    fingerprint.update(await readFile(new URL(file, import.meta.url)));
  }
  await writeFile(new URL("product-meta.json", dist), JSON.stringify({ version: `reader-${fingerprint.digest("hex").slice(0, 12)}` }));
  await writeFile(new URL("robots.txt", dist), "User-agent: *\nDisallow: /\n");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await buildReader();
