import test from 'node:test';
import assert from 'node:assert/strict';
import { createNewsHandler } from '../worker/news-api.ts';

function makeRss(title, pubDate = 'Tue, 01 Dec 2026 04:33:11 GMT') {
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>elsewhere</title>
    <item>
      <title>${title}</title>
      <link>https://elsewhere.news/zh/elsewhere/article-1</link>
      <description>AI 模型与工程实践深度观察</description>
      <pubDate>${pubDate}</pubDate>
      <author>elsewhere别处发生</author>
      <category>article</category>
    </item>
  </channel>
</rss>`;
}

function makeMemoryCache() {
  const store = new Map();
  return {
    async match(req) {
      const key = typeof req === 'string' ? req : req.url;
      const entry = store.get(key);
      return entry ? entry.clone() : undefined;
    },
    async put(req, res) {
      const key = typeof req === 'string' ? req : req.url;
      store.set(key, res.clone());
    },
  };
}

test('newsAPI fetches upstream on cold cache, hits cache within 30m, refreshes after 30m, and serves stale on failure', async () => {
  let currentNow = Date.parse('2026-12-01T06:00:00.000Z');
  let upstreamCount = 0;
  let upstreamMode = 'v1';
  const cache = makeMemoryCache();

  const handler = createNewsHandler({
    ttlMs: 30 * 60 * 1000,
    now: () => currentNow,
    getCache: () => cache,
    fetchImpl: async () => {
      upstreamCount += 1;
      if (upstreamMode === 'error') {
        return new Response('upstream down', { status: 502 });
      }
      if (upstreamMode === 'network-fail') {
        throw new Error('network timeout');
      }
      const title = upstreamMode === 'v1' ? '第一版：大模型推理框架观察' : '第二版：具身智能机器人进展';
      return new Response(makeRss(title), { status: 200, headers: { 'content-type': 'application/rss+xml' } });
    },
  });

  // 1. Cold start -> MISS
  const res1 = await handler(new Request('https://snnai.cn/api/news'));
  assert.equal(res1.status, 200);
  assert.equal(res1.headers.get('x-snn-news-cache'), 'MISS');
  const body1 = await res1.json();
  assert.equal(body1.ok, true);
  assert.equal(body1.stale, false);
  assert.equal(body1.items[0].title, '第一版：大模型推理框架观察');
  assert.equal(upstreamCount, 1);

  // 2. Within 30 minutes (10m later) -> HIT, no upstream fetch
  currentNow += 10 * 60 * 1000;
  const res2 = await handler(new Request('https://snnai.cn/api/news'));
  assert.equal(res2.status, 200);
  assert.equal(res2.headers.get('x-snn-news-cache'), 'HIT');
  const body2 = await res2.json();
  assert.equal(body2.stale, false);
  assert.equal(body2.updatedAt, body1.updatedAt);
  assert.equal(upstreamCount, 1);

  // 3. Past 30 minutes (25m later, total 35m) & upstream fails -> STALE fallback with previous items & updatedAt
  currentNow += 25 * 60 * 1000;
  upstreamMode = 'error';
  const res3 = await handler(new Request('https://snnai.cn/api/news'));
  assert.equal(res3.status, 200);
  assert.equal(res3.headers.get('x-snn-news-cache'), 'STALE');
  const body3 = await res3.json();
  assert.equal(body3.ok, true);
  assert.equal(body3.stale, true);
  assert.equal(body3.updatedAt, body1.updatedAt);
  assert.equal(body3.items[0].title, '第一版：大模型推理框架观察');
  assert.ok(body3.notice);
  assert.equal(upstreamCount, 2);

  // 4. Upstream recovers -> refreshes to v2
  currentNow += 60 * 1000;
  upstreamMode = 'v2';
  const res4 = await handler(new Request('https://snnai.cn/api/news'));
  assert.equal(res4.status, 200);
  assert.equal(res4.headers.get('x-snn-news-cache'), 'MISS');
  const body4 = await res4.json();
  assert.equal(body4.stale, false);
  assert.equal(body4.items[0].title, '第二版：具身智能机器人进展');
  assert.equal(body4.items[0].topic, 'robotics');
  assert.equal(upstreamCount, 3);
});

test('newsAPI returns 503 when cold cache and upstream fails, and 405 on POST', async () => {
  const handler = createNewsHandler({
    getCache: () => undefined,
    fetchImpl: async () => {
      throw new Error('connect ECONNREFUSED');
    },
  });

  const postRes = await handler(new Request('https://snnai.cn/api/news', { method: 'POST' }));
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('allow'), 'GET, HEAD');

  const getRes = await handler(new Request('https://snnai.cn/api/news'));
  assert.equal(getRes.status, 503);
  assert.equal(getRes.headers.get('x-snn-news-cache'), 'ERROR');
  const body = await getRes.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, 'UPSTREAM_UNAVAILABLE');
});

test('newsAPI uses same-origin Cache API key and preserves stale snapshot when upstream returns 0 items', async () => {
  let currentNow = Date.parse('2026-12-01T06:00:00.000Z');
  let returnEmptyFeed = false;
  const keysSeen = [];
  const store = new Map();
  const cache = {
    async match(req) {
      const key = typeof req === 'string' ? req : req.url;
      keysSeen.push(key);
      const entry = store.get(key);
      return entry ? entry.clone() : undefined;
    },
    async put(req, res) {
      const key = typeof req === 'string' ? req : req.url;
      keysSeen.push(key);
      store.set(key, res.clone());
    },
  };

  const handler = createNewsHandler({
    ttlMs: 30 * 60 * 1000,
    now: () => currentNow,
    getCache: () => cache,
    fetchImpl: async () =>
      new Response(
        returnEmptyFeed
          ? '<?xml version="1.0" encoding="UTF-8"?><rss version="2.0"><channel><title>elsewhere</title></channel></rss>'
          : makeRss('大模型工程化新工具发布'),
        { status: 200, headers: { 'content-type': 'application/rss+xml' } },
      ),
  });

  const res1 = await handler(new Request('https://snnai.cn/api/news'));
  assert.equal(res1.status, 200);
  const body1 = await res1.json();
  assert.equal(body1.items.length, 1);
  assert.ok(keysSeen.every((k) => k.startsWith('https://snnai.cn/')), 'Cache API keys must share request origin');

  currentNow += 35 * 60 * 1000;
  returnEmptyFeed = true;
  const res2 = await handler(new Request('https://snnai.cn/api/news'));
  assert.equal(res2.status, 200);
  assert.equal(res2.headers.get('x-snn-news-cache'), 'STALE');
  const body2 = await res2.json();
  assert.equal(body2.stale, true);
  assert.equal(body2.items.length, 1);
  assert.equal(body2.items[0].title, '大模型工程化新工具发布');
});

test('soft preview mode returns 200 with empty items when upstream fails without cache', async () => {
  const handler = createNewsHandler({
    fetchImpl: async () => new Response('down', { status: 503 }),
  });

  const strictRes = await handler(new Request('https://snnai.cn/api/news'));
  assert.equal(strictRes.status, 503);

  const softRes = await handler(new Request('https://snnai.cn/api/news?soft=1'));
  assert.equal(softRes.status, 200);
  const body = await softRes.json();
  assert.equal(body.ok, false);
  assert.equal(body.error, 'UPSTREAM_UNAVAILABLE');
  assert.deepEqual(body.items, []);
});
