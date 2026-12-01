import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { startBuiltWorker } from "../scripts/built-worker.mjs";

const pageTitle = /<title>SNN[^<]*<\/title>/i;

test("renders page title metadata", async (t) => {
  const worker = await startBuiltWorker();
  t.after(() => worker.close());

  const response = await worker.fetch(
    new Request("http://localhost/", {
      headers: { accept: "text/html" },
    }),
  );

  assert.equal(response.status, 200);
  assert.match(
    response.headers.get("content-type") ?? "",
    /^text\/html\b/i,
  );
  assert.match(await response.text(), pageTitle);
});

test("homepage exposes functional navigation and removes obsolete Menu control", async (t) => {
  const worker = await startBuiltWorker();
  t.after(() => worker.close());
  const response = await worker.fetch(new Request("http://localhost/", { headers: { accept: "text/html" } }));
  const html = await response.text();
  assert.match(html, /href="\/?#projects"/);
  assert.match(html, /href="\/ai\/?"/);
  assert.match(html, /id="projects"/);
  assert.doesNotMatch(html, />\s*Menu\s*</);
});

test("production site URL drives canonical metadata without localhost", async (t) => {
  const worker = await startBuiltWorker({ vars: { NEXT_PUBLIC_SITE_URL: "https://snnai.cn" } });
  t.after(() => worker.close());

  const response = await worker.fetch(
    new Request("http://localhost/", { headers: { accept: "text/html" } }),
  );
  const html = await response.text();
  assert.match(html, /https:\/\/snnai\.cn/);
  assert.doesNotMatch(html, /metadataBase[^>]*localhost/);
  for (const og of html.match(/property="og:image" content="[^"]*"/g) ?? []) {
    assert.ok(og.includes("https://snnai.cn"), `og:image must use production URL: ${og}`);
  }
});

test("built stylesheets use classic media queries instead of range syntax", async () => {
  const assetsDir = path.resolve("dist/client/assets");
  const cssFiles = (await readdir(assetsDir)).filter((name) => name.endsWith(".css"));
  assert.ok(cssFiles.length > 0, "expected built CSS assets");
  const rangePattern = /@media[^{]*\b(?:width|height)\s*[<>]=?/;
  for (const file of cssFiles) {
    const css = await readFile(path.join(assetsDir, file), "utf8");
    assert.doesNotMatch(css, rangePattern, `${file} contains MQ Level 4 range syntax`);
  }
  const indexPage = await readFile(path.resolve("dist/client/_snn/documents/index.page"), "utf8");
  for (const match of indexPage.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    assert.doesNotMatch(match[1], rangePattern, "inlined homepage style contains MQ Level 4 range syntax");
  }
});

test("pre-built homepage inlines critical styles and keeps pre-hydration nav guard", async () => {
  const indexPage = await readFile(path.resolve("dist/client/_snn/documents/index.page"), "utf8");
  assert.match(indexPage, /<style data-snn-inline-css="\/assets\//);
  assert.match(indexPage, /details\[open\].*hashchange/s);
  assert.doesNotMatch(indexPage, /id="snn-font-fallback"/);
  assert.doesNotMatch(indexPage, /snn-grid-fallback-.*\.css" as="style"/);
  assert.doesNotMatch(indexPage, /geometry-course/);
});
