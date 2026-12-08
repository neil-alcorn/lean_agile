import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { buildReader, renderChapter } from "../build.mjs";

test("build emits only the synthetic reader's allowed artifacts", async () => {
  await buildReader();
  const dist = new URL("../dist/", import.meta.url);
  assert.deepEqual((await readdir(dist)).sort(), ["inbox.html", "inbox.js", "index.html", "participation.js",
    "product-meta.json", "product-support.css", "product-support.js", "robots.txt", "styles.css"]);
  const html = await readFile(new URL("index.html", dist), "utf8");
  assert.match(html, /name="robots" content="noindex, nofollow"/);
  assert.match(html, /Synthetic preview/);
  assert.match(html, /href="#main"/);
  const anchors = [...html.matchAll(/href="#([a-z-]+)"/g)].map(match => match[1]);
  for (const id of anchors) assert.ok(html.includes(`id="${id}"`));
  assert.ok(html.indexOf("</article>") < html.indexOf('id="participate"'));
  assert.doesNotMatch(html, /book\/drafts|review-app|<script(?! src="(?:participation|product-support).js" defer>)/i);
  assert.match(JSON.parse(await readFile(new URL("product-meta.json", dist), "utf8")).version, /^reader-[a-f0-9]{12}$/);
  assert.match(html, /method="post" action="\/api\/submissions" data-feedback="private"/);
  assert.match(html, /id="discussion"/);
});

test("renderer escapes prose and rejects unsafe or duplicate section IDs", () => {
  const sample = { version: "synthetic-1", title: "A <draft>", description: "A sample.",
    sections: [{ id: "first", title: "First", paragraphs: ["<em>example</em>"] }] };
  assert.match(renderChapter(sample), /&lt;em&gt;example&lt;\/em&gt;/);
  assert.throws(() => renderChapter({ ...sample, sections: [{ ...sample.sections[0], id: "../draft" }] }));
  assert.throws(() => renderChapter({ ...sample, sections: [...sample.sections, ...sample.sections] }));
});
