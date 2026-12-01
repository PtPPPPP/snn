import {mkdir, readFile, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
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

function replaceInlinedCssElements(node, inlinedHrefs) {
  if (Array.isArray(node)) {
    if (
      node.length === 4 &&
      node[0] === '$' &&
      node[1] === 'link' &&
      node[3] &&
      typeof node[3] === 'object' &&
      node[3].rel === 'stylesheet' &&
      typeof node[3].href === 'string' &&
      inlinedHrefs.has(node[3].href)
    ) {
      return null;
    }
    let changed = false;
    const next = node.map((item) => {
      const updated = replaceInlinedCssElements(item, inlinedHrefs);
      if (updated !== item) changed = true;
      return updated;
    });
    return changed ? next : node;
  }
  if (node && typeof node === 'object') {
    let changed = false;
    const next = {};
    for (const [key, value] of Object.entries(node)) {
      const updated = replaceInlinedCssElements(value, inlinedHrefs);
      if (updated !== value) changed = true;
      next[key] = updated;
    }
    return changed ? next : node;
  }
  return node;
}

function encodeInlineScriptString(value) {
  return JSON.stringify(value).replace(/</g, '\\u003c').replace(/&/g, '\\u0026');
}

export function stripInlinedCssFromRscPayload(tail, inlinedHrefs) {
  if (!inlinedHrefs || !inlinedHrefs.size) return tail;
  return tail.replace(
    /self\.__VINEXT_RSC_CHUNKS__\.push\(("(?:\\.|[^"\\])*")\)/g,
    (fullMatch, rawLiteral) => {
      let chunk;
      try {
        chunk = JSON.parse(rawLiteral);
      } catch {
        return fullMatch;
      }
      if (typeof chunk !== 'string') return fullMatch;
      let changed = false;
      const lines = chunk.split('\n');
      const nextLines = [];
      for (const line of lines) {
        const hlMatch = line.match(/^(?:[0-9a-f]+)?:HL(\[.*\])$/);
        if (hlMatch) {
          try {
            const hint = JSON.parse(hlMatch[1]);
            if (Array.isArray(hint) && hint[1] === 'style' && inlinedHrefs.has(hint[0])) {
              changed = true;
              continue;
            }
          } catch {
            // Keep malformed hint lines untouched.
          }
        }
        const rowMatch = line.match(/^([0-9a-f]+):([\[{].*)$/);
        if (rowMatch && line.includes('"data-rsc-css-href"')) {
          try {
            const parsed = JSON.parse(rowMatch[2]);
            const replaced = replaceInlinedCssElements(parsed, inlinedHrefs);
            if (replaced !== parsed) {
              changed = true;
              nextLines.push(`${rowMatch[1]}:${JSON.stringify(replaced)}`);
              continue;
            }
          } catch {
            // Keep unparseable Flight rows untouched.
          }
        }
        nextLines.push(line);
      }
      if (!changed) return fullMatch;
      return `self.__VINEXT_RSC_CHUNKS__.push(${encodeInlineScriptString(nextLines.join('\n'))})`;
    },
  );
}

export async function inlineRouteStylesheets(html, clientDir, maxBytes = MAX_INLINE_CSS_BYTES) {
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
  const nextTail = stripInlinedCssFromRscPayload(tail, inlinedHrefs);
  return { html: head + nextTail, inlinedHrefs };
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

async function main() {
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
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
