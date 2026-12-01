import test from 'node:test';
import assert from 'node:assert/strict';
import {
  curateStudentNews,
  deduplicateItems,
  formatBeijingDate,
  formatBeijingDateTime,
  parseRssFeed,
} from '../lib/news/feed.ts';

const SAMPLE_RSS = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>elsewhere</title>
    <link>https://elsewhere.news</link>
    <item>
      <title><![CDATA[AI互动的伪人感为什么这么重 &amp; 记忆系统思考]]></title>
      <link>https://elsewhere.news/zh/elsewhere/why-ai-memory?utm_source=rss</link>
      <guid>https://elsewhere.news/zh/elsewhere/why-ai-memory</guid>
      <description>**核心观察**：记忆决定交互质感。</description>
      <pubDate>Tue, 01 Dec 2026 04:33:11 GMT</pubDate>
      <author>elsewhere别处发生</author>
      <category>article</category>
    </item>
    <item>
      <title>AI互动的伪人感为什么这么重 &amp; 记忆系统思考</title>
      <link>https://elsewhere.news/zh/elsewhere/why-ai-memory/</link>
      <description>重复推送条目</description>
      <pubDate>Tue, 01 Dec 2026 04:30:00 GMT</pubDate>
      <author>elsewhere别处发生</author>
      <category>article</category>
    </item>
    <item>
      <title>21 岁，RoboMaster 三连冠队长，创业做机器生命</title>
      <link>https://elsewhere.news/zh/zhenfund/21-robomaster</link>
      <description>日拱一卒，功不唐捐。</description>
      <pubDate>Tue, 01 Dec 2026 01:06:03 GMT</pubDate>
      <author>真格基金</author>
      <category>article</category>
    </item>
    <item>
      <title>重读黄仁勋演讲：相信那些尚未被探索的事</title>
      <link>https://elsewhere.news/zh/linearcapital/huang</link>
      <description>算力与加速计算底座演进。</description>
      <pubDate>Mon, 23 Nov 2026 14:43:00 GMT</pubDate>
      <author>线性资本</author>
      <category>article</category>
    </item>
    <item>
      <title>东半球首个 Personal Agent 大评测</title>
      <link>https://elsewhere.news/zh/funeralai/personal-agent-eval</link>
      <description>覆盖本地工具调用与工作流。</description>
      <pubDate>Wed, 25 Nov 2026 02:00:00 GMT</pubDate>
      <author>葬AI</author>
      <category>article</category>
    </item>
    <item>
      <title>人类拓界计划 HFM 面向全球发布：一场人类与AI协作的科研挑战赛</title>
      <link>https://elsewhere.news/zh/unityventures/hfm-ai</link>
      <description>让每一份好奇心获得支点。</description>
      <pubDate>Fri, 27 Nov 2026 11:02:00 GMT</pubDate>
      <author>九合创投</author>
      <category>article</category>
    </item>
    <item>
      <title>码刻｜Sand.ai发布MAGI-2：效果接近顶级模型1080P每秒仅0.5元</title>
      <link>https://elsewhere.news/zh/sourcecodecapital/sand-magi-2</link>
      <description>某机构曾领投该公司早期融资，现正式发布视频生成模型。</description>
      <pubDate>Wed, 25 Nov 2026 03:03:00 GMT</pubDate>
      <author>源码资本</author>
      <category>article</category>
    </item>
    <item>
      <title>真格天使项目「奇算光启」完成累计近 10 亿元融资，加速光计算走向 AI 应用</title>
      <link>https://elsewhere.news/zh/zhenfund/10-ai</link>
      <description>融资新闻</description>
      <pubDate>Mon, 30 Nov 2026 08:43:39 GMT</pubDate>
      <author>真格基金</author>
      <category>article</category>
    </item>
    <item>
      <title>恭喜LibTV被DST投了</title>
      <link>https://elsewhere.news/zh/funeralai/libtvdst</link>
      <description>喜报来了</description>
      <pubDate>Fri, 27 Nov 2026 09:52:00 GMT</pubDate>
      <author>葬AI</author>
      <category>article</category>
    </item>
    <item>
      <title>在3000人的科技峰会现场，办一场只存在一天的AI艺术展</title>
      <link>https://elsewhere.news/zh/ainow/3000ai</link>
      <description>活动现场记录。</description>
      <pubDate>Fri, 27 Nov 2026 02:51:00 GMT</pubDate>
      <author>AI闹</author>
      <category>article</category>
    </item>
    <item>
      <title>Vol.20 当 AI 开始走进实验室：谁来把科学假说变成真实答案？</title>
      <link>https://elsewhere.news/zh/yunqipartners/vol20-ai</link>
      <description></description>
      <pubDate>Wed, 04 Nov 2026 09:17:22 GMT</pubDate>
      <author>云启资本</author>
      <category>podcast</category>
    </item>
    <item>
      <title>造物者们｜乳铁蛋白不必非从牛奶里来</title>
      <link>https://elsewhere.news/zh/daltonventure/milk</link>
      <description>越来越多过程开始被人工智能模拟、设计与优化。</description>
      <pubDate>Tue, 01 Dec 2026 03:31:09 GMT</pubDate>
      <author>道彤投资</author>
      <category>article</category>
    </item>
    <item>
      <title>危险链接测试</title>
      <link>javascript:alert(1)</link>
      <description>AI</description>
      <pubDate>Tue, 01 Dec 2026 05:00:00 GMT</pubDate>
      <author>Bad</author>
      <category>article</category>
    </item>
  </channel>
</rss>`;

test('parseRssFeed extracts items, decodes entities/CDATA, cleans markdown, and drops unsafe URLs', () => {
  const parsed = parseRssFeed(SAMPLE_RSS);
  assert.equal(parsed.channelTitle, 'elsewhere');
  assert.equal(parsed.items.length, 12);
  assert.equal(parsed.items[0].title, 'AI互动的伪人感为什么这么重 & 记忆系统思考');
  assert.equal(parsed.items[0].summary, '核心观察：记忆决定交互质感。');
  assert.ok(parsed.items.every((item) => item.url.startsWith('https://')));
});

test('parseRssFeed throws on invalid XML payloads', () => {
  assert.throws(() => parseRssFeed('<html><body>error</body></html>'), /Invalid RSS/);
});

test('deduplicateItems removes UTM/trailing-slash and normalized title duplicates while keeping newest', () => {
  const parsed = parseRssFeed(SAMPLE_RSS);
  const deduped = deduplicateItems(parsed.items);
  const matching = deduped.filter((item) => item.title.includes('AI互动的伪人感'));
  assert.equal(matching.length, 1);
  assert.equal(matching[0].publishedAt, '2026-12-01T04:33:11.000Z');
});

test('curateStudentNews filters podcasts, funding press, org events, and non-tech bio posts while sorting desc', () => {
  const parsed = parseRssFeed(SAMPLE_RSS);
  const { deduplicatedCount, items } = curateStudentNews(parsed.items);

  assert.equal(deduplicatedCount, 11);
  assert.deepEqual(
    items.map((item) => item.title),
    [
      'AI互动的伪人感为什么这么重 & 记忆系统思考',
      '21 岁，RoboMaster 三连冠队长，创业做机器生命',
      '人类拓界计划 HFM 面向全球发布：一场人类与AI协作的科研挑战赛',
      '码刻｜Sand.ai发布MAGI-2：效果接近顶级模型1080P每秒仅0.5元',
      '东半球首个 Personal Agent 大评测',
      '重读黄仁勋演讲：相信那些尚未被探索的事',
    ],
  );

  // Verify topic classification
  assert.equal(items[1].topic, 'robotics');
  assert.equal(items[4].topic, 'devtools');
  assert.equal(items[5].topic, 'chips');

  // Verify strict descending publishedAt order
  for (let i = 1; i < items.length; i += 1) {
    assert.ok(Date.parse(items[i - 1].publishedAt) >= Date.parse(items[i].publishedAt));
  }
});

test('Beijing time formatters output deterministic UTC+8 strings', () => {
  assert.equal(formatBeijingDate('2026-12-01T04:33:11.000Z'), '2026-12-01');
  assert.equal(formatBeijingDateTime('2026-12-01T04:33:11.000Z'), '2026-12-01 12:33');
  assert.equal(formatBeijingDate('2026-11-30T18:00:00.000Z'), '2026-12-01');
});
