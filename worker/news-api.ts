import {
  ELSEWHERE_FEED_URL,
  ELSEWHERE_SITE_URL,
  NEWS_CACHE_TTL_MS,
  curateStudentNews,
  parseRssFeed,
  type NewsApiErrorResponse,
  type NewsApiResponse,
  type NewsItem,
  type NewsStats,
} from '../lib/news/feed.ts';

const CACHE_RETENTION_SECONDS = 7 * 24 * 60 * 60;
const UPSTREAM_TIMEOUT_MS = 15000;
const STALE_NOTICE = '上游订阅源暂时不可用，当前展示最近一次成功获取的资讯列表。';

export interface NewsSnapshot {
  fetchedAt: number;
  updatedAt: string;
  stats: NewsStats;
  items: NewsItem[];
}

export interface NewsHandlerOptions {
  feedUrl?: string;
  ttlMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
  getCache?: () => Cache | undefined;
}

interface WorkerContextLike {
  waitUntil?(promise: Promise<unknown>): void;
}

function defaultCacheLookup(): Cache | undefined {
  if (typeof caches === 'undefined') return undefined;
  try {
    return (caches as CacheStorage & { default?: Cache }).default;
  } catch {
    return undefined;
  }
}

function isValidSnapshot(value: unknown): value is NewsSnapshot {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<NewsSnapshot>;
  return (
    typeof candidate.fetchedAt === 'number' &&
    Number.isFinite(candidate.fetchedAt) &&
    typeof candidate.updatedAt === 'string' &&
    Boolean(candidate.stats) &&
    typeof candidate.stats?.totalFetched === 'number' &&
    Array.isArray(candidate.items)
  );
}

function buildPayload(
  snapshot: NewsSnapshot,
  feedUrl: string,
  ttlMs: number,
  cacheStatus: 'HIT' | 'MISS' | 'STALE',
): NewsApiResponse {
  const stale = cacheStatus === 'STALE';
  return {
    ok: true,
    source: {
      name: 'elsewhere',
      url: ELSEWHERE_SITE_URL,
      feedUrl,
    },
    updatedAt: snapshot.updatedAt,
    nextRefreshAt: new Date(snapshot.fetchedAt + ttlMs).toISOString(),
    stale,
    notice: stale ? STALE_NOTICE : null,
    cacheStatus,
    stats: snapshot.stats,
    items: snapshot.items,
  };
}

function jsonResponse(
  body: NewsApiResponse | NewsApiErrorResponse,
  status: number,
  cacheStatus: 'HIT' | 'MISS' | 'STALE' | 'ERROR',
  cacheControl: string,
  headOnly = false,
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
    'X-SNN-News-Cache': cacheStatus,
  });
  if (headOnly) {
    return new Response(null, { status, headers });
  }
  return new Response(JSON.stringify(body), { status, headers });
}

export function createNewsHandler(options: NewsHandlerOptions = {}) {
  const feedUrl = options.feedUrl ?? ELSEWHERE_FEED_URL;
  const ttlMs = options.ttlMs ?? NEWS_CACHE_TTL_MS;
  const timeoutMs = options.timeoutMs ?? UPSTREAM_TIMEOUT_MS;
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? (() => Date.now());
  const getCache = options.getCache ?? defaultCacheLookup;

  let memorySnapshot: NewsSnapshot | null = null;
  let inFlight: Promise<NewsSnapshot> | null = null;

  async function readCacheSnapshot(cacheKey: string): Promise<NewsSnapshot | null> {
    const cache = getCache();
    if (!cache) return null;
    try {
      const hit = await cache.match(new Request(cacheKey, { method: 'GET' }));
      if (!hit) return null;
      const parsed: unknown = await hit.json();
      return isValidSnapshot(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }

  async function writeCacheSnapshot(cacheKey: string, snapshot: NewsSnapshot): Promise<void> {
    const cache = getCache();
    if (!cache) return;
    try {
      const entry = new Response(JSON.stringify(snapshot), {
        status: 200,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': `public, max-age=${CACHE_RETENTION_SECONDS}`,
        },
      });
      await cache.put(new Request(cacheKey, { method: 'GET' }), entry);
    } catch (error) {
      console.warn('News cache write failed', error);
    }
  }

  async function resolveBestSnapshot(cacheKey: string): Promise<NewsSnapshot | null> {
    const cached = await readCacheSnapshot(cacheKey);
    if (cached && (!memorySnapshot || cached.fetchedAt > memorySnapshot.fetchedAt)) {
      memorySnapshot = cached;
    }
    return memorySnapshot;
  }

  async function refreshFromUpstream(cacheKey: string, ctx?: WorkerContextLike): Promise<NewsSnapshot> {
    if (inFlight) return inFlight;
    const task = (async () => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const upstream = await fetchImpl(feedUrl, {
          method: 'GET',
          headers: {
            Accept: 'application/rss+xml, application/xml, text/xml;q=0.9, */*;q=0.1',
            'User-Agent': 'SNN-News-Reader/1.0 (+https://snnai.cn/news)',
          },
          signal: controller.signal,
        });
        if (!upstream.ok) {
          throw new Error(`Upstream RSS returned HTTP ${upstream.status}`);
        }
        const xml = await upstream.text();
        const parsed = parseRssFeed(xml);
        if (parsed.items.length === 0) {
          throw new Error('Upstream RSS returned 0 items');
        }
        const curated = curateStudentNews(parsed.items);
        const fetchedAt = now();
        const snapshot: NewsSnapshot = {
          fetchedAt,
          updatedAt: new Date(fetchedAt).toISOString(),
          stats: {
            totalFetched: parsed.items.length,
            deduplicatedCount: curated.deduplicatedCount,
            curatedCount: curated.items.length,
          },
          items: curated.items,
        };
        memorySnapshot = snapshot;
        const persist = writeCacheSnapshot(cacheKey, snapshot);
        if (ctx?.waitUntil) {
          ctx.waitUntil(persist);
        } else {
          await persist;
        }
        return snapshot;
      } finally {
        clearTimeout(timer);
      }
    })();

    inFlight = task;
    try {
      return await task;
    } finally {
      if (inFlight === task) inFlight = null;
    }
  }

  return async function handleNewsRequest(
    request: Request,
    _env?: unknown,
    ctx?: WorkerContextLike,
  ): Promise<Response> {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response(
        JSON.stringify({
          ok: false,
          error: 'METHOD_NOT_ALLOWED',
          message: '仅支持 GET 或 HEAD 请求。',
          updatedAt: null,
          stale: false,
          items: [],
        } satisfies NewsApiErrorResponse),
        {
          status: 405,
          headers: {
            Allow: 'GET, HEAD',
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      );
    }

    const headOnly = request.method === 'HEAD';
    const soft = new URL(request.url).searchParams.get('soft') === '1';
    const currentNow = now();
    const cacheKey = new URL('/__snn_cache/api/news/v1', request.url).toString();
    const existing = await resolveBestSnapshot(cacheKey);

    if (existing && currentNow - existing.fetchedAt < ttlMs) {
      const payload = buildPayload(existing, feedUrl, ttlMs, 'HIT');
      return jsonResponse(payload, 200, 'HIT', 'public, max-age=120, stale-while-revalidate=600', headOnly);
    }

    try {
      const fresh = await refreshFromUpstream(cacheKey, ctx);
      const payload = buildPayload(fresh, feedUrl, ttlMs, 'MISS');
      return jsonResponse(payload, 200, 'MISS', 'public, max-age=120, stale-while-revalidate=600', headOnly);
    } catch (error) {
      console.warn('News RSS refresh failed', error);
      const fallback = existing ?? (await resolveBestSnapshot(cacheKey));
      if (fallback) {
        const payload = buildPayload(fallback, feedUrl, ttlMs, 'STALE');
        return jsonResponse(payload, 200, 'STALE', 'public, max-age=30, must-revalidate', headOnly);
      }
      return jsonResponse(
        {
          ok: false,
          error: 'UPSTREAM_UNAVAILABLE',
          message: '科技资讯订阅源暂时不可用，请稍后再试。',
          updatedAt: null,
          stale: false,
          items: [],
        },
        soft ? 200 : 503,
        'ERROR',
        'no-store',
        headOnly,
      );
    }
  };
}

export const newsAPI = createNewsHandler();
