import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {startBuiltWorker} from './built-worker.mjs';
import {publicDocumentAsset, publicDocumentRoutes} from '../lib/public-documents.mjs';
import {canCachePublicPage} from '../worker/public-page-cache.mjs';

const client = path.resolve('dist/client');
const headersFile = path.join(client, '_headers');
const marker = '\n# Generated public documents\n';
const MAX_INLINE_CSS_BYTES = 40 * 1024;

function extractAttr(tag, name) {
  const match = tag.match(new RegExp(`\\b${name}=(["'])([^"']+)\\1`, 'i'));
  return match ? match[2] : null;
}

async function inlineRouteStylesheets(html, clientDir, maxBytes = MAX_INLINE_CSS_BYTES) {
  const headEnd = html.indexOf('</head>');
  if (headEnd < 0) return { html, inlinedHrefs: new Set() };
  let head = html.slice(0, headEnd);
  const tail = html.slice(headEnd);
  const candidates = [];
  let totalBytes = 0;

  for (const match of head.matchAll(/<link\b[^>]*>/gi)) {
    const tag = match[0];
    if (extractAttr(tag, 'rel') !== 'stylesheet') continue;
    const href = extractAttr(tag, 'href');
    if (!href || !href.startsWith('/assets/') || !href.endsWith('.css')) continue;
    const file = path.resolve(clientDir, href.replace(/^\/+/, ''));
    if (!file.startsWith(clientDir + path.sep)) continue;
    const css = await readFile(file, 'utf8');
    totalBytes += Buffer.byteLength(css);
    candidates.push({ tag, href, css });
  }

  if (!candidates.length || totalBytes > maxBytes) {
    return { html, inlinedHrefs: new Set() };
  }

  const inlinedHrefs = new Set();
  for (const { tag, href, css } of candidates) {
    const safeCss = css.replace(/<\/style/gi, '<\\/style');
    head = head.replace(tag, () => `<style data-snn-inline-css="${href}">${safeCss}</style>`);
    inlinedHrefs.add(href);
  }
  head = head.replace(/<link\b[^>]*>/gi, (tag) => {
    if (extractAttr(tag, 'rel') !== 'preload' || extractAttr(tag, 'as') !== 'style') return tag;
    const href = extractAttr(tag, 'href');
    return href && inlinedHrefs.has(href) ? '' : tag;
  });
  return { html: head + tail, inlinedHrefs };
}

function filterLinkHeader(value, inlinedHrefs) {
  if (!inlinedHrefs.size) return value;
  const kept = value
    .split(',')
    .map((part) => part.trim())
    .filter((part) => {
      const m = part.match(/^<([^>]+)>/);
      return !(m && inlinedHrefs.has(m[1]));
    });
  return kept.join(', ');
}

const existingHeaders = (await readFile(headersFile, 'utf8')).split(marker)[0].trimEnd();
const documents = [];
const worker = await startBuiltWorker();
try {
  for (const route of publicDocumentRoutes) {
    const response = await worker.fetch(new Request(new URL(route, 'https://snnai.cn'), {
      // Always render from this build, even if the command is run twice.
      headers: {accept: 'text/html', 'cache-control': 'no-store'},
    }));
    if (!canCachePublicPage(response)) throw new Error(`Cannot publish the anonymous document for ${route} (HTTP ${response.status})`);
    const rawHtml = await response.text();
    if (!/<main\b/i.test(rawHtml) || !rawHtml.includes('rel="modulepreload"') || !rawHtml.includes('</html>')) {
      throw new Error(`Incomplete public document for ${route}`);
    }
    const { html, inlinedHrefs } = await inlineRouteStylesheets(rawHtml, client);
    const asset = publicDocumentAsset(route);
    const headers = ['  X-SNN-Document: 1', '  X-Robots-Tag: noindex'];
    for (const [name, value] of response.headers) {
      if (/^(?:vary|link|content-language|content-security-policy(?:-report-only)?|permissions-policy|referrer-policy|cross-origin-[\w-]+|x-(?:frame-options|content-type-options))$/i.test(name)) {
        const nextValue = name.toLowerCase() === 'link' ? filterLinkHeader(value, inlinedHrefs) : value;
        if (nextValue) headers.push(`  ${name}: ${nextValue}`);
      }
    }
    documents.push({route, asset, html, inlinedCount: inlinedHrefs.size, rule: [asset, ...headers].join('\n')});
  }
} finally {
  await worker.close();
}

// The local assets binding watches its directory. Publish the files only after
// the renderer stops, so writing them cannot restart it during the build.
for (const {route, asset, html, inlinedCount} of documents) {
  const file = path.join(client, asset);
  await mkdir(path.dirname(file), {recursive: true});
  await writeFile(file, html);
  console.log(`Public document ${route} (${Buffer.byteLength(html)} bytes, inlined CSS: ${inlinedCount})`);
}
await writeFile(headersFile, existingHeaders + '\n' + marker + documents.map(doc => doc.rule).join('\n\n') + '\n');
