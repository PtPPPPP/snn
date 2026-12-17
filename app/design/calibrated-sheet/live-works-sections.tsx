"use client";

import { useEffect, useMemo, useState } from 'react';
import IntentLink from '../../_sections/IntentLink';
import { activities } from '../../_sections/data';
import {
  NEWS_TOPICS,
  formatBeijingDate,
  formatBeijingDateTime,
  type NewsApiErrorResponse,
  type NewsApiResponse,
  type NewsItem,
  type NewsTopic,
} from '../../../lib/news/feed';
import type { Policy } from '../../../lib/rocket/physics.mjs';
import s from './calibrated-sheet.module.css';

type PhysicsMod = typeof import('../../../lib/rocket/physics.mjs');

type RocketPoint = {
  t: number;
  h: number;
  v: number;
  fuel: number;
  thrust: number;
};

type RocketSim = {
  points: RocketPoint[];
  firstBurnHeight: number | null;
  landingV: number;
  remainingFuel: number;
  duration: number;
  result: string | null;
};

type NewsPreviewState =
  | { status: 'loading' }
  | { status: 'ready'; items: NewsItem[]; updatedAt: string | null; stale: boolean; notice: string | null }
  | { status: 'unavailable'; message: string };

const TOPIC_LABELS: Record<NewsTopic, string> = Object.fromEntries(
  NEWS_TOPICS.map((topic) => [topic.key, topic.shortLabel]),
) as Record<NewsTopic, string>;

const ACTIVITY_LABELS = ['技术分享', '项目冲刺', '开放交流'];

const COURSE_MILESTONES = [
  { num: '第 01 课', label: '绕中心旋转', href: '/learn/neural-networks' },
  { num: '第 06 课', label: '为什么需要偏置 b', href: '/learn/neural-networks#center-limit' },
  { num: '第 10 课', label: '梯度怎样调参数', href: '/learn/neural-networks#backprop' },
  { num: '第 11 课', label: '线性模型的局限', href: '/learn/neural-networks#linear-limit' },
  { num: '第 13 课', label: '用 ReLU 折出曲线', href: '/learn/neural-networks#nonlinear-space' },
];

const DEFAULT_STALE_NOTICE = '上游订阅源暂时不可用，当前展示最近一次成功获取的资讯列表。';
const DEFAULT_UNAVAILABLE_MESSAGE = '科技资讯订阅源暂时不可用，请稍后再试。';

function formatNewsPreviewUpdated(updatedAt: string | null, stale: boolean): string {
  const valid = updatedAt && Number.isFinite(Date.parse(updatedAt));
  if (valid) {
    const formatted = formatBeijingDateTime(updatedAt);
    return stale ? `上次更新 ${formatted}` : `更新于 ${formatted}`;
  }
  return stale ? '最近一次缓存列表' : '精选订阅已同步';
}

function simulateEnergyPpo(model: Policy, physics: PhysicsMod): RocketSim {
  let state = physics.initialState(50);
  let throttle = 0;
  let firstBurnHeight: number | null = null;
  const points: RocketPoint[] = [{ t: state.t, h: state.h, v: state.v, fuel: state.fuel, thrust: state.thrust }];

  for (let i = 0; i < 1500 && !state.result; i++) {
    if (i % 5 === 0) {
      throttle = physics.policyThrottle(state, model);
    }
    state = physics.step(state, throttle, physics.DT);
    if (firstBurnHeight === null && state.thrust > 5) {
      firstBurnHeight = state.h;
    }
    if (i % 4 === 0 || state.result) {
      points.push({ t: state.t, h: state.h, v: state.v, fuel: state.fuel, thrust: state.thrust });
    }
  }

  return {
    points,
    firstBurnHeight,
    landingV: Math.abs(state.v),
    remainingFuel: state.fuel,
    duration: state.t,
    result: state.result,
  };
}

export function CalibratedFooter({
  footerSubtitle = 'Smart Neural Network · 学生科技社团',
}: {
  footerSubtitle?: string;
}) {
  return (
    <div className={s.mainWrap} style={{ paddingBottom: 0 }}>
      <footer className={s.footer}>
        <strong>SNN</strong>
        <span>{footerSubtitle}</span>
        <a href="mailto:1074897559@qq.com">联系邮箱</a>
        <a href="https://github.com/PtPPPPP" target="_blank" rel="noreferrer">
          GitHub ↗
        </a>
        <a href="#top">回到顶部 ↑</a>
      </footer>
    </div>
  );
}

export default function LiveWorksSections({
  footerSubtitle = 'Smart Neural Network · 学生科技社团',
  includeFooter = true,
}: {
  footerSubtitle?: string;
  includeFooter?: boolean;
}) {
  const [sim, setSim] = useState<RocketSim | null>(null);
  const [rocketError, setRocketError] = useState('');
  const [newsState, setNewsState] = useState<NewsPreviewState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      fetch('/rocket/energy.json', { signal: controller.signal }).then((res) => {
        if (!res.ok) throw new Error('模型权重未能加载');
        return res.json() as Promise<Policy>;
      }),
      import('../../../lib/rocket/physics.mjs'),
    ])
      .then(([policy, physics]) => {
        if (!controller.signal.aborted) {
          setSim(simulateEnergyPpo(policy, physics));
        }
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setRocketError('Energy PPO 模型权重未能加载，可点击下方按钮进入完整火箭实验室重试。');
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/news?soft=1', {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    })
      .then(async (res) => {
        let payload: NewsApiResponse | NewsApiErrorResponse | null = null;
        try {
          payload = (await res.json()) as NewsApiResponse | NewsApiErrorResponse;
        } catch {
          payload = null;
        }
        if (controller.signal.aborted) return;
        if (res.ok && payload && payload.ok && Array.isArray(payload.items)) {
          setNewsState({
            status: 'ready',
            items: payload.items.slice(0, 4),
            updatedAt: payload.updatedAt ?? null,
            stale: Boolean(payload.stale),
            notice: typeof payload.notice === 'string' && payload.notice.trim() ? payload.notice.trim() : null,
          });
        } else {
          const message =
            payload && !payload.ok && typeof payload.message === 'string' && payload.message.trim()
              ? payload.message.trim()
              : DEFAULT_UNAVAILABLE_MESSAGE;
          setNewsState({ status: 'unavailable', message });
        }
      })
      .catch((err: unknown) => {
        if (err instanceof Error && err.name === 'AbortError') return;
        setNewsState({ status: 'unavailable', message: DEFAULT_UNAVAILABLE_MESSAGE });
      });
    return () => controller.abort();
  }, []);

  const trajectory = useMemo(() => {
    if (!sim || sim.points.length < 2) return null;
    const maxT = Math.max(sim.duration, 1);
    const maxH = 52;
    const width = 560;
    const height = 160;
    const padX = 28;
    const padY = 16;
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;

    const toXY = (p: RocketPoint): [number, number] => [
      padX + (p.t / maxT) * innerW,
      padY + (1 - Math.min(maxH, Math.max(0, p.h)) / maxH) * innerH,
    ];

    const polyPoints = sim.points.map((p) => toXY(p).map((n) => n.toFixed(1)).join(',')).join(' ');
    const burnPoints = sim.points
      .filter((p) => p.thrust > 20)
      .map((p) => toXY(p));
    const burnStart = burnPoints[0];
    const lastXY = toXY(sim.points[sim.points.length - 1]);

    return { width, height, padX, padY, innerW, innerH, polyPoints, burnStart, lastXY };
  }, [sim]);

  return (
    <div className={s.mainWrap} style={includeFooter ? undefined : { paddingBottom: 0 }}>
      {/* 1. 科技资讯精选（首屏下方最高优先级板块） */}
      <section className={s.section} id="news-briefing" aria-labelledby="news-briefing-title">
        <div className={s.sectionHead}>
          <div>
            <span className={s.sectionCode}>科技资讯</span>
            <h2 id="news-briefing-title">前沿动态，每日速览</h2>
          </div>
          <IntentLink href="/news" className={s.btnLink}>
            查看全部资讯 ›
          </IntentLink>
        </div>

        <div className={s.newsCard}>
          {newsState.status === 'loading' && (
            <div className={s.newsSkeleton} aria-label="正在读取近期科技资讯">
              {[0, 1, 2].map((key) => (
                <div key={key}>
                  <span />
                  <span />
                </div>
              ))}
            </div>
          )}

          {newsState.status === 'ready' && (
            <>
              {newsState.stale && (
                <div className={s.newsStaleNotice} role="status">
                  <strong>缓存展示中：</strong>
                  <span>{newsState.notice ?? DEFAULT_STALE_NOTICE}</span>
                </div>
              )}
              {newsState.items.length > 0 ? (
                <div className={s.newsList}>
                  {newsState.items.map((item) => {
                    const formattedDate = formatBeijingDate(item.publishedAt);
                    return (
                      <a
                        key={item.id}
                        href={item.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={s.newsRow}
                      >
                        <div>
                          <div className={s.newsMeta}>
                            <span>{item.author}</span>
                            {formattedDate !== '日期未知' && (
                              <>
                                <span aria-hidden="true">·</span>
                                <time dateTime={item.publishedAt}>{formattedDate}</time>
                              </>
                            )}
                            {item.topics.length > 0 && (
                              <>
                                <span aria-hidden="true">·</span>
                                <b>
                                  {item.topics.map((t) => TOPIC_LABELS[t]).join(' / ')}
                                </b>
                              </>
                            )}
                          </div>
                          <h3>{item.title}</h3>
                          {item.summary && <p>{item.summary}</p>}
                        </div>
                        <span aria-hidden="true">
                          阅读 ›
                        </span>
                      </a>
                    );
                  })}
                </div>
              ) : (
                <div className={s.newsFallback}>
                  <div>
                    <h3>近期精选列表暂无匹配条目</h3>
                    <p>当前订阅中没有命中 AI、机器人、芯片或开发工具主题的文章，可前往资讯页刷新查看。</p>
                  </div>
                  <IntentLink href="/news" className={s.btnPrimary}>
                    进入科技资讯 →
                  </IntentLink>
                </div>
              )}
              <div className={s.newsFoot}>
                <span>
                  {formatNewsPreviewUpdated(newsState.updatedAt, newsState.stale)}
                </span>
                <IntentLink href="/news" className={s.btnLink}>
                  按 AI / 机器人 / 芯片 / 开发工具筛选 ›
                </IntentLink>
              </div>
            </>
          )}

          {newsState.status === 'unavailable' && (
            <div className={s.newsFallback} role="status">
              <div>
                <h3>暂时无法读取最新科技资讯</h3>
                <p>{newsState.message}</p>
              </div>
              <IntentLink href="/news" className={s.btnPrimary}>
                进入科技资讯 →
              </IntentLink>
            </div>
          )}
        </div>
      </section>

      {/* 2. 正在运行的现场 */}
      <section className={s.section} id="learning-lab" aria-labelledby="live-works-title">
        <div className={s.sectionHead}>
          <div>
            <span className={s.sectionCode}>正在运行</span>
            <h2 id="live-works-title">正在运行的现场</h2>
          </div>
          <p>
            社团当前的交互课程、控制实验与 AI 工作台——打开就能直接上手验证。
          </p>
        </div>

        <div className={s.liveSplit}>
          {/* Left: Rocket PPO simulation card */}
          <div className={s.liveCard}>
            <div className={s.paneHeader}>
              <h3>火箭回收 · Energy PPO</h3>
              <span className={s.subtleMeta}>50m 初始高度</span>
            </div>

            <div className={s.stage}>
              {rocketError ? (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--sheet-muted)' }}>{rocketError}</p>
              ) : !sim || !trajectory ? (
                <p className={s.mono} style={{ margin: 0, fontSize: 12, color: 'var(--sheet-muted)' }}>
                  正在运行 Energy PPO 真实物理轨迹…
                </p>
              ) : (
                <>
                  <svg
                    className={s.rocketSvg}
                    viewBox={`0 0 ${trajectory.width} ${trajectory.height}`}
                    role="img"
                    aria-label={`Energy PPO 50 米着陆真实轨迹：历时 ${sim.duration.toFixed(2)} 秒，着陆速度 ${sim.landingV.toFixed(2)} 米每秒`}
                  >
                    <line
                      x1={trajectory.padX}
                      y1={trajectory.padY}
                      x2={trajectory.width - trajectory.padX}
                      y2={trajectory.padY}
                      stroke="var(--sheet-rule)"
                      strokeDasharray="3 3"
                    />
                    <line
                      x1={trajectory.padX}
                      y1={trajectory.height - trajectory.padY}
                      x2={trajectory.width - trajectory.padX}
                      y2={trajectory.height - trajectory.padY}
                      stroke="var(--sheet-ink)"
                      strokeWidth="1.2"
                    />
                    <text x={trajectory.padX} y={trajectory.padY - 4} fill="var(--sheet-muted)" fontSize="10" fontFamily="var(--snn-font-mono)">
                      h = 50.0 m
                    </text>
                    <text
                      x={trajectory.padX}
                      y={trajectory.height - trajectory.padY + 12}
                      fill="var(--sheet-muted)"
                      fontSize="10"
                      fontFamily="var(--snn-font-mono)"
                    >
                      0 m · 地面
                    </text>

                    <polyline
                      fill="none"
                      stroke="var(--accent)"
                      strokeWidth="2.2"
                      points={trajectory.polyPoints}
                    />

                    {trajectory.burnStart && (
                      <g>
                        <circle
                          cx={trajectory.burnStart[0]}
                          cy={trajectory.burnStart[1]}
                          r="4.5"
                          fill="var(--opening-class-0)"
                        />
                        <text
                          x={trajectory.burnStart[0] + 8}
                          y={trajectory.burnStart[1] - 4}
                          fill="var(--opening-class-0)"
                          fontSize="10"
                          fontFamily="var(--snn-font-mono)"
                        >
                          点火 h={sim.firstBurnHeight?.toFixed(1)}m
                        </text>
                      </g>
                    )}

                    <circle
                      cx={trajectory.lastXY[0]}
                      cy={trajectory.lastXY[1]}
                      r="4.5"
                      fill="var(--opening-class-1)"
                    />
                  </svg>

                  <div className={s.telemetryRow}>
                    <div>
                      <span>着陆垂速 |v|</span>
                      <strong>{sim.landingV.toFixed(2)} m/s</strong>
                    </div>
                    <div>
                      <span>剩余燃料</span>
                      <strong>{sim.remainingFuel.toFixed(2)} kg</strong>
                    </div>
                    <div>
                      <span>状态结果</span>
                      <strong>{sim.result === 'success' ? '安全着陆' : sim.result ?? '完成'}</strong>
                    </div>
                  </div>
                </>
              )}
            </div>

            <div className={s.railActions}>
              <IntentLink href="/play/rocket" className={s.btnPrimary}>
                接管油门挑战 AI →
              </IntentLink>
              <IntentLink href="/play/rocket/explain" className={s.btnLink}>
                看 128 神经元推理 ›
              </IntentLink>
              <IntentLink href="/play/rocket/train" className={s.btnLink}>
                看网络训练梯度 ›
              </IntentLink>
            </div>
          </div>

          {/* Right: SNN AI Workbench card */}
          <div className={s.liveCard}>
            <div className={s.paneHeader}>
              <h3>SNN AI · 学习与工程工作台</h3>
              <span className={s.subtleMeta}>流式对话 · 本地历史</span>
            </div>

            <div className={s.aiStage}>
              <span>带着实验快照直接提问</span>
              <blockquote>
                “当前线性模型旋转在 +12°，样本 3 和 6 的分数符号刚翻转，但无论怎么转都没法把第 06 节这组同侧点分开——为什么只绕中心转不够？”
              </blockquote>
              <p>
                课程与火箭实验的实时参数快照可直接移交进 SNN AI 对话，保留思考过程、联网检索与本地会话记录，安静阅读不受干扰。
              </p>
            </div>

            <div className={s.railActions}>
              <IntentLink href="/ai" className={s.btnPrimary}>
                打开 SNN AI 工作台 ↗
              </IntentLink>
              <IntentLink href="/news" className={s.btnLink}>
                科技资讯 ›
              </IntentLink>
            </div>
          </div>
        </div>

        {/* 5-step Course Index Grouped Card */}
        <nav className={s.indexRail} aria-label="神经网络课程阶梯入口">
          {COURSE_MILESTONES.map((item) => (
            <IntentLink key={item.num} href={item.href}>
              <span>{item.num}</span>
              <strong>{item.label} ›</strong>
            </IntentLink>
          ))}
        </nav>
      </section>

      {/* 3. 社团节奏与加入 */}
      <section className={s.section} id="activities" aria-labelledby="cadence-join-title">
        <div className={s.sectionHead}>
          <div>
            <span className={s.sectionCode}>社团日常</span>
            <h2 id="cadence-join-title">从一次小课到一次交付</h2>
          </div>
          <p>不需要一开始就很厉害。按 20 分钟方法分享和 2–4 周项目冲刺的节奏，把手头的想法做出来。</p>
        </div>

        <div className={s.cadenceRuler}>
          {activities.map((act, index) => (
            <article key={act.code}>
              <span>{ACTIVITY_LABELS[index] ?? '社团活动'}</span>
              <h3>{act.title}</h3>
              <p>{act.detail}</p>
            </article>
          ))}
        </div>

        <div id="join" className={s.dispatchRow}>
          <div>
            <span className={s.sectionCode}>加入我们</span>
            <h2>带上一个问题，来参加入社笔试。</h2>
            <p>笔试不考死记硬背，重点看你拆解问题、动手验证与表达思路的方式。</p>
            <div className={s.railActions}>
              <IntentLink href="/join/interview" className={s.btnPrimary}>
                参加入社笔试 →
              </IntentLink>
              <IntentLink href="/learn/neural-networks" className={s.btnLink}>
                先看神经网络笔记 ›
              </IntentLink>
            </div>
          </div>

          <div className={s.qrBox}>
            <img
              src="/assets/snn-wechat.jpg"
              width={96}
              height={96}
              loading="lazy"
              decoding="async"
              alt="SNN 社团公众号二维码"
            />
            <div>
              <strong>SNN 社团公众号</strong>
              <p>活动通知、技术分享与招新动态同步更新</p>
            </div>
          </div>
        </div>
      </section>

      {includeFooter && (
        <footer className={s.footer}>
          <strong>SNN</strong>
          <span>{footerSubtitle}</span>
          <a href="mailto:1074897559@qq.com">联系邮箱</a>
          <a href="https://github.com/PtPPPPP" target="_blank" rel="noreferrer">
            GitHub ↗
          </a>
          <a href="#top">回到顶部 ↑</a>
        </footer>
      )}
    </div>
  );
}
