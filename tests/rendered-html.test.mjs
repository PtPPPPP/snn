import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { startBuiltWorker } from "../scripts/built-worker.mjs";
import { stripInlinedCssFromRscPayload } from "../scripts/build-public-documents.mjs";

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
  assert.doesNotMatch(html, /href="\/?#projects"/);
  assert.doesNotMatch(html, /id="projects"/);
  assert.match(html, /href="\/learn\/neural-networks\/?"/);
  assert.match(html, /id="activities"/);
  assert.match(html, /href="\/ai\/?"/);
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
  const icons = html.match(/<link\b[^>]*\brel="(?:shortcut )?icon"[^>]*>/gi) ?? [];
  assert.equal(icons.length, 1);
  assert.match(icons[0], /href="\/assets\/favicon\.svg"/);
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
  const inlinedHrefs = [...indexPage.matchAll(/<style data-snn-inline-css="([^"]+)">/g)].map((m) => m[1]);
  assert.ok(inlinedHrefs.length >= 3, "expected global, nav and homepage CSS to be inlined");
  for (const href of inlinedHrefs) {
    assert.doesNotMatch(indexPage, new RegExp(`:HL\\["${href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
    assert.doesNotMatch(indexPage, new RegExp(`"data-rsc-css-href":"${href.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`));
  }
  assert.match(indexPage, /data-snn-hero-field="true"/);
  assert.match(indexPage, /data-snn-mini-network="true"/);
  assert.match(indexPage, /从一条线，/);
  assert.match(indexPage, /看见智能。/);
  assert.match(indexPage, /details\[open\].*hashchange/s);
  assert.doesNotMatch(indexPage, /id="snn-font-fallback"/);
  assert.doesNotMatch(indexPage, /snn-grid-fallback-.*\.css" as="style"/);
  assert.doesNotMatch(indexPage, /geometry-course/);
});

test("stripInlinedCssFromRscPayload removes only inlined stylesheet hints and elements", () => {
  const flight = [
    '0:{"layout:/":[[[["$","link","css:/assets/index-1.css",{"rel":"stylesheet","precedence":"vite-rsc/importer-resources","href":"/assets/index-1.css","data-rsc-css-href":"/assets/index-1.css"}],["$","link","css:/assets/other-2.css",{"rel":"stylesheet","precedence":"vite-rsc/importer-resources","href":"/assets/other-2.css","data-rsc-css-href":"/assets/other-2.css"}]],"$undefined"],null]}',
    ':HL["/assets/index-1.css","style"]',
    ':HL["/assets/other-2.css","style"]',
  ].join("\n");
  const script = `<script>self.__VINEXT_RSC_CHUNKS__.push(${JSON.stringify(flight)})</script>`;
  const stripped = stripInlinedCssFromRscPayload(script, new Set(["/assets/index-1.css"]));
  assert.doesNotMatch(stripped, /index-1\.css/);
  assert.match(stripped, /other-2\.css/);
  assert.match(stripped, /:HL\[\\?"\/assets\/other-2\.css\\?",\\?"style\\?"\]/);
});
