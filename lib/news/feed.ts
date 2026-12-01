export const ELSEWHERE_FEED_URL = 'https://elsewhere.news/feed.xml';
export const ELSEWHERE_SITE_URL = 'https://elsewhere.news';
export const NEWS_CACHE_TTL_MS = 30 * 60 * 1000;

export type NewsTopic = 'ai' | 'robotics' | 'chips' | 'devtools';

export interface NewsTopicMeta {
  key: NewsTopic;
  label: string;
  shortLabel: string;
}

export const NEWS_TOPICS: readonly NewsTopicMeta[] = [
  { key: 'ai', label: 'AI 与模型', shortLabel: 'AI' },
  { key: 'robotics', label: '机器人与具身', shortLabel: '机器人' },
  { key: 'chips', label: '芯片与算力', shortLabel: '芯片' },
  { key: 'devtools', label: '开发工具与工程', shortLabel: '开发工具' },
] as const;

export interface RawFeedItem {
  guid: string;
  title: string;
  url: string;
  author: string;
  publishedAt: string;
  publishedMs: number;
  summary: string;
  categories: string[];
}

export interface ParsedFeed {
  channelTitle: string;
  items: RawFeedItem[];
}

export interface NewsItem {
  id: string;
  title: string;
  url: string;
  author: string;
  publishedAt: string;
  summary: string;
  topic: NewsTopic;
  topics: NewsTopic[];
}

export interface NewsStats {
  totalFetched: number;
  deduplicatedCount: number;
  curatedCount: number;
}

export interface NewsApiResponse {
  ok: true;
  source: {
    name: string;
    url: string;
    feedUrl: string;
  };
  updatedAt: string;
  nextRefreshAt: string;
  stale: boolean;
  notice: string | null;
  cacheStatus: 'HIT' | 'MISS' | 'STALE';
  stats: NewsStats;
  items: NewsItem[];
}

export interface NewsApiErrorResponse {
  ok: false;
  error: string;
  message: string;
  updatedAt: null;
  stale: false;
  items: [];
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const TRACKING_PARAM_PREFIXES = ['utm_', 'spm', 'from', 'ref'];

const PODCAST_CATEGORY_RE = /podcast|播客|音频/i;
const PODCAST_TITLE_RE = /(?:^|[\s｜|【\[])(?:vol\.?\s*\d+|e\d+\.|ep\.?\s*\d+)|播客|podcast/i;
const FUNDING_TITLE_RE =
  /(?:完成|获得?|宣布|再完成|斩获).{0,18}(?:融资|天使轮|种子轮|pre-?[a-z]|战略投资|[a-f]\+?轮)|(?:[数近超]\s*[千万亿]|[\d.]+\s*[千万亿]).{0,8}(?:元|美元).{0,6}融资|被.{1,16}投了|持续加注|融资捷报|估值[超破达]/i;
const FUNDING_SUMMARY_RE = /^喜报来了$/i;
const ORG_EVENT_TITLE_RE =
  /(?:入选|荣获|获评|上榜|斩获).{0,20}(?:名册|榜单|top\s*\d+|青年投资人|投资机构|年度企业)|投后赋能|\besg\b|捷报|科技峰会|艺术展|闭门会|沙龙报名|活动回顾|年度峰会|年会|路演|宣讲会|招募令/i;
const NON_TECH_ORG_SUMMARY_RE = /投资新范式|投资机构top|投后赋能|临床试验|适应症获批|药品监督管理局/i;
const NON_STUDENT_INDUSTRY_TITLE_RE =
  /生物|乳铁蛋白|蛋白质|细胞|肿瘤|临床|药|医院|投资人|资本|基金|创投|消费|零售/i;

const TOPIC_PATTERNS: Record<NewsTopic, RegExp> = {
  robotics:
    /\b(?:robot|robotics|robomaster|ros\s*2?|slam|vla|lidar|humanoid|embodied|drone|uav|autonomous)\b|机器人|具身智能|具身|机器生命|机械臂|灵巧手|人形|无人机|自动驾驶|飞控|运动控制/i,
  chips:
    /\b(?:gpu|npu|tpu|cpu|fpga|asic|cuda|soc|risc-?v|tsmc|asml|nvidia|amd|intel|hbm|photonic)\b|芯片|半导体|光计算|算力|晶圆|光刻|制程|显存|英伟达|黄仁勋|昇腾|端侧算力|异构计算/i,
  devtools:
    /\b(?:claude code|codex|cursor|copilot|github|git|vscode|ide|sdk|api|cli|compiler|infra|devops|docker|kubernetes|wasm|rust|python|typescript|linux|kernel|open\s*source|benchmark|eval|personal agent|skill)\b|开发工具|编程|代码|开源|编译器|调试|基础设施|工程化|框架|评测|基准测试|操作系统|内核|工作流/i,
  ai:
    /\b(?:ai|llm|gpt|claude|gemini|deepseek|openai|anthropic|kimi|qwen|suno|agent|agents|rag|mcp|rlhf|agi|ai4s|artificial analysis|scaling|transformer|diffusion|magi-?\d*|sora)\b|人工智能|大模型|语言模型|多模态|智能体|后训练|预训练|世界模型|推理模型|生成式|深度学习|神经网络|机器学习|算法/i,
};

const TOPIC_PRIORITY: readonly NewsTopic[] = ['robotics', 'chips', 'devtools', 'ai'];

function decodeXmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (full, entity: string) => {
    const lower = entity.toLowerCase();
    if (lower in NAMED_ENTITIES) return NAMED_ENTITIES[lower];
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : full;
    }
    return full;
  });
}

function unwrapCdata(raw: string): string {
  return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
}

function cleanText(raw: string, stripMarkdownEmphasis = false): string {
  const unwrapped = unwrapCdata(raw);
  const decoded = decodeXmlEntities(unwrapped);
  const noTags = decoded.replace(/<[^>]*>/g, ' ');
  const noBold = stripMarkdownEmphasis ? noTags.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1') : noTags;
  return noBold.replace(/\s+/g, ' ').trim();
}

function extractTagValues(block: string, tagName: string): string[] {
  const escaped = tagName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${escaped}>`, 'gi');
  const values: string[] = [];
  for (const match of block.matchAll(pattern)) {
    values.push(match[1]);
  }
  return values;
}

function extractFirstTag(block: string, tagName: string): string {
  return extractTagValues(block, tagName)[0] ?? '';
}

function normalizeHttpUrl(raw: string): string | null {
  const trimmed = cleanText(raw);
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

export function normalizeUrlForDedup(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = '';
    for (const key of [...parsed.searchParams.keys()]) {
      const lower = key.toLowerCase();
      if (TRACKING_PARAM_PREFIXES.some((prefix) => lower === prefix || lower.startsWith(prefix))) {
        parsed.searchParams.delete(key);
      }
    }
    parsed.searchParams.sort();
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    parsed.pathname = pathname;
    return `${parsed.protocol}//${parsed.host.toLowerCase()}${parsed.pathname}${parsed.search}`;
  } catch {
    return rawUrl.trim().toLowerCase();
  }
}

export function normalizeTitleForDedup(title: string): string {
  return title
    .toLowerCase()
    .replace(/[\s\u3000·｜|【】\[\]()（）「」『』《》“”"'.,!?:;，。！？：；\-—–_\/\\]/g, '');
}

function parsePublishedDate(rawPubDate: string): { iso: string; ms: number } {
  const text = cleanText(rawPubDate);
  if (!text) return { iso: new Date(0).toISOString(), ms: 0 };
  const parsed = Date.parse(text);
  if (!Number.isFinite(parsed)) return { iso: new Date(0).toISOString(), ms: 0 };
  return { iso: new Date(parsed).toISOString(), ms: parsed };
}

function createItemId(url: string, title: string): string {
  const seed = `${normalizeUrlForDedup(url)}|${title}`;
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `news-${(hash >>> 0).toString(36)}`;
}

export function parseRssFeed(xml: string): ParsedFeed {
  if (typeof xml !== 'string' || !/<rss\b/i.test(xml) || !/<channel\b/i.test(xml)) {
    throw new Error('Invalid RSS 2.0 XML document');
  }

  const channelMatch = xml.match(/<channel\b[^>]*>([\s\S]*?)<\/channel>/i);
  if (!channelMatch) {
    throw new Error('Missing RSS channel element');
  }
  const channelBody = channelMatch[1];
  const channelWithoutItems = channelBody.replace(/<item\b[\s\S]*?<\/item>/gi, '');
  const channelTitle = cleanText(extractFirstTag(channelWithoutItems, 'title')) || 'elsewhere';

  const items: RawFeedItem[] = [];
  for (const match of channelBody.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)) {
    const block = match[1];
    const title = cleanText(extractFirstTag(block, 'title'));
    const link = normalizeHttpUrl(extractFirstTag(block, 'link')) ?? normalizeHttpUrl(extractFirstTag(block, 'guid'));
    if (!title || !link) continue;

    const guid = cleanText(extractFirstTag(block, 'guid')) || link;
    const summary = cleanText(extractFirstTag(block, 'description'), true);
    const author =
      cleanText(extractFirstTag(block, 'author')) ||
      cleanText(extractFirstTag(block, 'dc:creator')) ||
      channelTitle;
    const { iso: publishedAt, ms: publishedMs } = parsePublishedDate(extractFirstTag(block, 'pubDate'));
    const categories = extractTagValues(block, 'category')
      .map((value) => cleanText(value))
      .filter(Boolean);

    items.push({
      guid,
      title,
      url: link,
      author,
      publishedAt,
      publishedMs,
      summary,
      categories,
    });
  }

  return { channelTitle, items };
}

export function deduplicateItems(items: readonly RawFeedItem[]): RawFeedItem[] {
  const sorted = [...items].sort((a, b) => b.publishedMs - a.publishedMs || a.title.localeCompare(b.title, 'zh-CN'));
  const seenUrls = new Set<string>();
  const seenTitles = new Set<string>();
  const result: RawFeedItem[] = [];

  for (const item of sorted) {
    const urlKey = normalizeUrlForDedup(item.url);
    const titleKey = normalizeTitleForDedup(item.title);
    if (seenUrls.has(urlKey) || (titleKey && seenTitles.has(titleKey))) {
      continue;
    }
    seenUrls.add(urlKey);
    if (titleKey) seenTitles.add(titleKey);
    result.push(item);
  }

  return result;
}

function matchTopics(text: string): NewsTopic[] {
  const matched: NewsTopic[] = [];
  for (const topic of TOPIC_PRIORITY) {
    if (TOPIC_PATTERNS[topic].test(text)) {
      matched.push(topic);
    }
  }
  return matched;
}

function isExcludedItem(item: RawFeedItem, titleTopics: NewsTopic[]): boolean {
  if (item.categories.some((category) => PODCAST_CATEGORY_RE.test(category))) {
    return true;
  }
  if (PODCAST_TITLE_RE.test(item.title)) {
    return true;
  }
  if (FUNDING_TITLE_RE.test(item.title) || FUNDING_SUMMARY_RE.test(item.summary)) {
    return true;
  }
  if (ORG_EVENT_TITLE_RE.test(item.title)) {
    return true;
  }
  if (titleTopics.length === 0 && NON_TECH_ORG_SUMMARY_RE.test(item.summary)) {
    return true;
  }
  return false;
}

function trimSummary(summary: string, title: string): string {
  if (!summary) return '';
  if (normalizeTitleForDedup(summary) === normalizeTitleForDedup(title)) return '';
  return summary.length > 140 ? `${summary.slice(0, 139).trimEnd()}…` : summary;
}

export function curateStudentNews(items: readonly RawFeedItem[]): {
  deduplicatedCount: number;
  items: NewsItem[];
} {
  const deduplicated = deduplicateItems(items);
  const curated: NewsItem[] = [];

  for (const item of deduplicated) {
    const titleTopics = matchTopics(item.title);
    if (isExcludedItem(item, titleTopics)) {
      continue;
    }

    let topics = titleTopics;
    if (topics.length === 0) {
      if (NON_STUDENT_INDUSTRY_TITLE_RE.test(item.title)) {
        continue;
      }
      topics = matchTopics(item.summary);
    }

    if (topics.length === 0) {
      continue;
    }

    curated.push({
      id: createItemId(item.url, item.title),
      title: item.title,
      url: item.url,
      author: item.author,
      publishedAt: item.publishedAt,
      summary: trimSummary(item.summary, item.title),
      topic: topics[0],
      topics,
    });
  }

  return {
    deduplicatedCount: deduplicated.length,
    items: curated,
  };
}

function toBeijingParts(iso: string): { year: string; month: string; day: string; hour: string; minute: string } | null {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  const shifted = new Date(ms + 8 * 60 * 60 * 1000);
  return {
    year: String(shifted.getUTCFullYear()),
    month: String(shifted.getUTCMonth() + 1).padStart(2, '0'),
    day: String(shifted.getUTCDate()).padStart(2, '0'),
    hour: String(shifted.getUTCHours()).padStart(2, '0'),
    minute: String(shifted.getUTCMinutes()).padStart(2, '0'),
  };
}

export function formatBeijingDate(iso: string): string {
  const parts = toBeijingParts(iso);
  if (!parts) return '日期未知';
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function formatBeijingDateTime(iso: string): string {
  const parts = toBeijingParts(iso);
  if (!parts) return '时间未知';
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}
