"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import IntentLink from '../_sections/IntentLink';
import { stageAiHandoff } from '../../lib/ai-handoff';
import {
  NEWS_TOPICS,
  formatBeijingDate,
  formatBeijingDateTime,
  type NewsApiErrorResponse,
  type NewsApiResponse,
  type NewsItem,
  type NewsTopic,
} from '../../lib/news/feed';
import s from './news.module.css';

type TopicFilter = 'all' | NewsTopic;

type LoadState =
  | { kind: 'loading' }
  | { kind: 'ready'; data: NewsApiResponse; refreshing: boolean }
  | { kind: 'error'; message: string };

const TOPIC_LABEL_MAP: Record<NewsTopic, string> = {
  ai: 'AI',
  robotics: '机器人',
  chips: '芯片',
  devtools: '开发工具',
};

async function fetchNewsPayload(signal?: AbortSignal, bypassBrowserCache = false): Promise<NewsApiResponse> {
  const response = await fetch('/api/news', {
    method: 'GET',
    headers: { Accept: 'application/json' },
    ...(bypassBrowserCache ? { cache: 'no-cache' as RequestCache } : {}),
    signal,
  });
  let payload: NewsApiResponse | NewsApiErrorResponse | null = null;
  try {
    payload = (await response.json()) as NewsApiResponse | NewsApiErrorResponse;
  } catch {
    payload = null;
  }
  if (!response.ok || !payload || !payload.ok) {
    const message = payload && !payload.ok && payload.message ? payload.message : '暂时无法获取最新资讯，请稍后再试。';
    throw new Error(message);
  }
  return payload;
}

export default function NewsBoard() {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [selectedTopic, setSelectedTopic] = useState<TopicFilter>('all');
  const activeRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    activeRequest.current = controller;

    fetchNewsPayload(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'ready', data, refreshing: false });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : '暂时无法获取最新资讯，请稍后再试。';
        setState({ kind: 'error', message });
      });

    return () => {
      controller.abort();
      if (activeRequest.current === controller) {
        activeRequest.current = null;
      }
    };
  }, []);

  const handleRefresh = useCallback(() => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;

    setState((prev) => {
      if (prev.kind === 'ready') {
        return { kind: 'ready', data: prev.data, refreshing: true };
      }
      return { kind: 'loading' };
    });

    fetchNewsPayload(controller.signal, true)
      .then((data) => {
        if (!controller.signal.aborted) {
          setState({ kind: 'ready', data, refreshing: false });
        }
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : '暂时无法获取最新资讯，请稍后再试。';
        setState((prev) => {
          if (prev.kind === 'ready') {
            return {
              kind: 'ready',
              data: {
                ...prev.data,
                stale: true,
                notice: message,
              },
              refreshing: false,
            };
          }
          return { kind: 'error', message };
        });
      });
  }, []);

  const items = useMemo<NewsItem[]>(() => {
    if (state.kind !== 'ready') return [];
    return state.data.items;
  }, [state]);

  const topicCounts = useMemo(() => {
    const counts: Record<TopicFilter, number> = {
      all: items.length,
      ai: 0,
      robotics: 0,
      chips: 0,
      devtools: 0,
    };
    for (const item of items) {
      for (const topic of item.topics) {
        counts[topic] += 1;
      }
    }
    return counts;
  }, [items]);

  const filteredItems = useMemo(() => {
    if (selectedTopic === 'all') return items;
    return items.filter((item) => item.topics.includes(selectedTopic));
  }, [items, selectedTopic]);

  const filterOptions = useMemo(
    () => [
      { key: 'all' as const, label: '全部精选', count: topicCounts.all },
      ...NEWS_TOPICS.map((topic) => ({
        key: topic.key,
        label: topic.label,
        count: topicCounts[topic.key],
      })),
    ],
    [topicCounts],
  );

  const explainNewsInAi = useCallback((item: NewsItem) => {
    const ok = stageAiHandoff({
      title: `资讯解读 · ${item.title}`,
      draft: `我看到这条技术资讯，请结合提供的公开摘要帮我梳理核心技术背景与值得延伸学习的原理（注意：仅基于以下摘要与通用背景分析，不要编造原文未提及的实验数据或细节）：\n- 标题：${item.title}\n- 来源：${item.author}\n- 主题：${item.topics.map((t) => TOPIC_LABEL_MAP[t]).join(' / ') || '综合'}\n${item.summary ? `- 摘要：${item.summary}` : ''}`,
      returnHref: '/news',
      returnLabel: '科技资讯',
    });
    if (ok) window.location.assign('/ai');
  }, []);

  return (
    <div className={s.page} id="top">
      <main className={s.container}>
        <div className={s.breadcrumb}>
          <span className={s.crumbPath}>
            <IntentLink href="/">SNN</IntentLink>
            <span aria-hidden="true">/</span>
            <span>科技资讯</span>
          </span>
          <span className={s.crumbScope}>AI · 机器人 · 芯片 · 开发工具</span>
        </div>

        <header className={s.header}>
          <div className={s.headerCopy}>
            <p className={s.kicker}>精选订阅</p>
            <h1>科技资讯</h1>
            <p className={s.lead}>
              从 Elsewhere 公开中文订阅中按主题轻量筛选，过滤融资通稿、机构活动与播客，按发布时间倒序展示近期值得读的技术与产品报道。
            </p>
          </div>
          <div className={s.statusCard} aria-live="polite">
            <div className={s.statusRow}>
              <span>数据来源</span>
              <a href="https://elsewhere.news" target="_blank" rel="noopener noreferrer">
                Elsewhere ↗
              </a>
            </div>
            <div className={s.statusRow}>
              <span>最近更新</span>
              <strong>
                {state.kind === 'ready'
                  ? formatBeijingDateTime(state.data.updatedAt)
                  : state.kind === 'loading'
                    ? '正在读取…'
                    : '暂未取得'}
              </strong>
            </div>
            <div className={s.statusRow}>
              <span>精选条目</span>
              <strong>
                {state.kind === 'ready' ? `${state.data.stats.curatedCount} 篇` : '--'}
              </strong>
            </div>
            <div className={s.statusActions}>
              <button
                type="button"
                className={s.refreshButton}
                onClick={handleRefresh}
                disabled={state.kind === 'loading' || (state.kind === 'ready' && state.refreshing)}
              >
                {state.kind === 'ready' && state.refreshing ? '刷新中…' : '刷新列表'}
              </button>
              <IntentLink href="/" className={s.backLink}>
                返回首页
              </IntentLink>
            </div>
          </div>
        </header>

        {state.kind === 'ready' && state.data.stale && (
          <div className={s.staleNotice} role="status">
            <strong>缓存展示中：</strong>
            <span>
              {state.data.notice ?? '上游订阅源暂时不可用，当前展示最近一次成功获取的资讯列表。'}
              {`（上次更新：${formatBeijingDateTime(state.data.updatedAt)}）`}
            </span>
          </div>
        )}

        <section className={s.toolbar} aria-label="主题筛选">
          <div className={s.filters} role="tablist" aria-label="按技术主题筛选资讯">
            {filterOptions.map((option) => {
              const active = selectedTopic === option.key;
              return (
                <button
                  key={option.key}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active={active ? 'true' : undefined}
                  className={s.filterChip}
                  onClick={() => setSelectedTopic(option.key)}
                >
                  <span>{option.label}</span>
                  <small>{option.count}</small>
                </button>
              );
            })}
          </div>
        </section>

        {state.kind === 'loading' && (
          <section className={s.skeletonList} aria-label="正在加载科技资讯" aria-busy="true">
            {Array.from({ length: 5 }, (_, index) => (
              <div className={s.skeletonRow} key={index}>
                <span className={s.skeletonLineShort} />
                <span className={s.skeletonLineTitle} />
                <span className={s.skeletonLineMeta} />
              </div>
            ))}
          </section>
        )}

        {state.kind === 'error' && (
          <section className={s.statePanel} role="alert">
            <h2>暂时无法读取科技资讯</h2>
            <p>{state.message}</p>
            <div className={s.stateActions}>
              <button type="button" className={s.retryButton} onClick={handleRefresh}>
                重新加载
              </button>
              <IntentLink href="/" className={s.backLink}>
                回到首页
              </IntentLink>
            </div>
          </section>
        )}

        {state.kind === 'ready' && filteredItems.length === 0 && (
          <section className={s.statePanel}>
            <h2>当前主题暂无符合条件的文章</h2>
            <p>
              {selectedTopic === 'all'
                ? '近期订阅中没有命中 AI、机器人、芯片或开发工具主题的文章。'
                : '该主题下暂时没有近期报道，可以切换回「全部精选」查看全部内容。'}
            </p>
            {selectedTopic !== 'all' && (
              <div className={s.stateActions}>
                <button
                  type="button"
                  className={s.retryButton}
                  onClick={() => setSelectedTopic('all')}
                >
                  查看全部精选
                </button>
              </div>
            )}
          </section>
        )}

        {state.kind === 'ready' && filteredItems.length > 0 && (
          <section className={s.list} aria-label="科技资讯列表">
            {filteredItems.map((item) => {
              const learningLink = item.topics.includes('robotics')
                ? { href: '/play/rocket', label: '延伸实验：火箭控制 ›' }
                : item.topics.includes('ai')
                  ? { href: '/learn/neural-networks', label: '延伸课程：神经网络 ›' }
                  : null;
              return (
                <article className={s.item} key={item.id}>
                  <div className={s.itemRow}>
                    <a
                      className={s.itemLink}
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      <div className={s.itemBody}>
                        <div className={s.itemMetaTop}>
                          <span className={s.itemAuthor}>{item.author}</span>
                          <span className={s.metaDot} aria-hidden="true">·</span>
                          <time className={s.itemDate} dateTime={item.publishedAt}>
                            {formatBeijingDate(item.publishedAt)}
                          </time>
                          <div className={s.itemTags}>
                            {item.topics.map((topic) => (
                              <span className={s.topicTag} key={topic}>
                                {TOPIC_LABEL_MAP[topic]}
                              </span>
                            ))}
                          </div>
                        </div>
                        <h2 className={s.itemTitle}>{item.title}</h2>
                        {item.summary && <p className={s.itemSummary}>{item.summary}</p>}
                      </div>
                    </a>
                    <div className={s.itemActions}>
                      <a
                        className={s.itemAction}
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        阅读原文 ↗
                      </a>
                      <button
                        type="button"
                        className={s.itemAiBtn}
                        onClick={() => explainNewsInAi(item)}
                      >
                        用 SNN AI 解读 ↗
                      </button>
                      {learningLink && (
                        <IntentLink href={learningLink.href} className={s.itemLearnLink}>
                          {learningLink.label}
                        </IntentLink>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        )}

        <footer className={s.footer}>
          <strong>SNN</strong>
          <span>科技资讯 · 来自 Elsewhere 公开订阅</span>
          <IntentLink href="/">首页</IntentLink>
          <IntentLink href="/ai">SNN AI</IntentLink>
          <a href="#top">回到顶部 ↑</a>
        </footer>
      </main>
    </div>
  );
}
