"use client";

import { useEffect, useMemo, useState } from 'react';
import IntentLink from '../../_sections/IntentLink';
import { activities } from '../../_sections/data';
import {
  LEARNING_PROGRESS_EVENT,
  formatLearningStatusLabel,
  getResumeTarget,
  readLearningState,
  resetLearningProgress,
  stageAiHandoff,
  type LearningRoute,
  type LearningState,
} from '../../../lib/ai-handoff';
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

const ACTIVITY_LABELS = ['方法分享', '工程冲刺', '开放交流'];

const LEARNING_PATH_STEPS: {
  step: string;
  route: LearningRoute;
  title: string;
  goal: string;
  meta: string;
}[] = [
  {
    step: '01',
    route: '/learn/neural-networks',
    title: '神经网络基础',
    goal: '从过原点分类线出发，逐节引入偏置 b、交叉熵损失、梯度更新与 ReLU 折面。',
    meta: '15 节交互笔记 · 实时计算',
  },
  {
    step: '02',
    route: '/play/rocket',
    title: '火箭回收挑战',
    goal: '在 50m 连续油门物理仿真中与 Energy PPO 同场对比，直觉感受控制代价与燃料约束。',
    meta: '人机同场 · 连续控制',
  },
  {
    step: '03',
    route: '/play/rocket/explain',
    title: '策略网络推理',
    goal: '沿真实飞行时间轴拆解 7 个物理输入如何经 128×128 神经元算出当前油门百分比。',
    meta: '实时前向推理 · 128 神经元',
  },
  {
    step: '04',
    route: '/play/rocket/train',
    title: 'PPO 训练回放',
    goal: '追踪从初始化开始的 50 轮真实训练记录，观察反向梯度与权重热图的逐轮演变。',
    meta: '50 轮训练记录 · 梯度归因',
  },
];

const COURSE_MILESTONES = [
  { num: '第 01 节', label: '绕中心旋转', href: '/learn/neural-networks' },
  { num: '第 06 节', label: '为什么需要偏置 b', href: '/learn/neural-networks#center-limit' },
  { num: '第 10 节', label: '梯度怎样调参数', href: '/learn/neural-networks#backprop' },
  { num: '第 11 节', label: '线性模型的局限', href: '/learn/neural-networks#linear-limit' },
  { num: '第 13 节', label: '用 ReLU 折出曲线', href: '/learn/neural-networks#nonlinear-space' },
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
  footerSubtitle = 'Interactive AI Learning & Lab · 源于 SNN 科技社区',
}: {
  footerSubtitle?: string;
}) {
  return (
    <div className={s.mainWrap} style={{ paddingBottom: 0 }}>
      <footer className={s.footer}>
        <strong>SNN</strong>
        <span>{footerSubtitle}</span>
        <IntentLink href="/learn">学习中心</IntentLink>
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
  footerSubtitle = 'Interactive AI Learning & Lab · 源于 SNN 科技社区',
  includeFooter = true,
}: {
  footerSubtitle?: string;
  includeFooter?: boolean;
}) {
  const [sim, setSim] = useState<RocketSim | null>(null);
  const [rocketError, setRocketError] = useState('');
  const [newsState, setNewsState] = useState<NewsPreviewState>({ status: 'loading' });
  const [learningState, setLearningState] = useState<LearningState | null>(null);

  useEffect(() => {
    const sync = () => setLearningState(readLearningState());
    sync();
    window.addEventListener(LEARNING_PROGRESS_EVENT, sync);
    window.addEventListener('storage', sync);
    return () => {
      window.removeEventListener(LEARNING_PROGRESS_EVENT, sync);
      window.removeEventListener('storage', sync);
    };
  }, []);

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

  const resumeTarget = learningState ? getResumeTarget(learningState) : null;

  const openSampleInAi = () => {
    const heroAngle = learningState?.heroLine?.angleDeg ?? -60;
    const ok = stageAiHandoff({
      title: '首页分类线问题 · 为什么旋转不够？',
      draft: `我在 SNN 首页尝试用过原点分类线（当前 θ = ${heroAngle}°）分开两组样本点。如果两组点都落在原点同一侧，为什么只调整 w₁、w₂ 旋转直线无法解决，必须引入偏置 b？`,
      returnHref: '/',
      returnLabel: '首页实验',
    });
    if (ok) window.location.assign('/ai');
  };

  return (
    <div className={s.mainWrap} style={includeFooter ? undefined : { paddingBottom: 0 }}>
      {/* 1. 继续学习（仅当存在真实学习记录时渲染，且位于 Hero 下方保障零 CLS） */}
      {resumeTarget && (
        <section className={s.section} id="continue-learning" aria-labelledby="continue-learning-title">
          <div className={s.resumeCard}>
            <div className={s.resumeCopy}>
              <div className={s.resumeMeta}>
                <span className={s.resumeStatus} data-status={resumeTarget.status}>
                  {formatLearningStatusLabel(resumeTarget.status)}
                </span>
                <span>最近学习 · {formatBeijingDateTime(new Date(resumeTarget.updatedAt).toISOString())}</span>
              </div>
              <h2 id="continue-learning-title">{resumeTarget.title}</h2>
              <p>{resumeTarget.detail}</p>
            </div>
            <div className={s.resumeActions}>
              <IntentLink href={resumeTarget.href} className={s.btnPrimary}>
                继续学习 →
              </IntentLink>
              <IntentLink href="/learn" className={s.btnSecondary}>
                学习中心
              </IntentLink>
              <button
                type="button"
                className={s.tactileBtn}
                onClick={() => resetLearningProgress()}
              >
                重置记录
              </button>
            </div>
          </div>
        </section>
      )}

      {/* 2. 精选交互实验 */}
      <section className={s.section} id="learning-lab" aria-labelledby="live-works-title">
        <div className={s.sectionHead}>
          <div>
            <span className={s.sectionCode}>精选实验</span>
            <h2 id="live-works-title">亲手操作的交互实验室</h2>
          </div>
          <p>
            不看静态结论。所有几何变换、物理仿真与神经网络前向推理均在浏览器中实时计算，打开即可试错与验证。
          </p>
        </div>

        <div className={s.liveSplit}>
          {/* Left: Neural Network Geometry & ReLU Lab */}
          <div className={s.liveCard}>
            <div className={s.paneHeader}>
              <h3>神经网络几何与 ReLU 折面</h3>
              <span className={s.subtleMeta}>15 节交互长文 · 实时计算</span>
            </div>

            <div className={s.stage}>
              <div className={s.nnPreviewGrid}>
                <div>
                  <span>01–04 · 空间直觉</span>
                  <strong>分类线 → 偏置与分数面</strong>
                  <p>把二维决策线抬升为三维分数面，亲眼看见线性网络为何只能旋转而不能平移。</p>
                </div>
                <div>
                  <span>08–10 · 参数更新</span>
                  <strong>Softmax 与梯度下降</strong>
                  <p>手动分开执行“计算梯度”与“应用更新”，观察损失函数如何把平面拉向正确一侧。</p>
                </div>
                <div>
                  <span>11–15 · 折面突破</span>
                  <strong>线性失效与 ReLU 折叠</strong>
                  <p>体验对角点异或任务为何无解，再接入 ReLU 单元把空间折出一条可分边界。</p>
                </div>
              </div>
            </div>

            <div className={s.railActions}>
              <IntentLink href="/learn/neural-networks" className={s.btnPrimary}>
                进入 15 节交互课 →
              </IntentLink>
              <IntentLink href="/learn/neural-networks#nonlinear-space" className={s.btnLink}>
                直接体验 ReLU 折面 ›
              </IntentLink>
            </div>
          </div>

          {/* Right: Rocket PPO simulation card */}
          <div className={s.liveCard}>
            <div className={s.paneHeader}>
              <h3>火箭回收 · Energy PPO</h3>
              <span className={s.subtleMeta}>50m 初始高度 · 实时物理仿真</span>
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
                看训练回放 ›
              </IntentLink>
            </div>
          </div>
        </div>
      </section>

      {/* 3. 学习路径 */}
      <section className={s.section} id="learning-path" aria-labelledby="learning-path-title">
        <div className={s.sectionHead}>
          <div>
            <span className={s.sectionCode}>学习路径</span>
            <h2 id="learning-path-title">从几何直觉到智能控制</h2>
          </div>
          <IntentLink href="/learn" className={s.btnLink}>
            进入学习中心查看全部路径 ›
          </IntentLink>
        </div>

        <div className={s.pathGrid}>
          {LEARNING_PATH_STEPS.map((item) => {
            const record = learningState?.modules[item.route];
            const status = record?.status ?? 'unstarted';
            return (
              <IntentLink key={item.route} href={item.route} className={s.pathCard}>
                <div className={s.pathCardTop}>
                  <span className={s.pathStep}>STEP {item.step}</span>
                  <span className={s.pathStatus} data-status={status}>
                    {formatLearningStatusLabel(status)}
                  </span>
                </div>
                <h3>{item.title}</h3>
                <p>{item.goal}</p>
                <span className={s.pathMeta}>{item.meta}</span>
              </IntentLink>
            );
          })}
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

      {/* 4. SNN AI 能力展示 */}
      <section className={s.section} id="ai-showcase" aria-labelledby="ai-showcase-title">
        <div className={s.sectionHead}>
          <div>
            <span className={s.sectionCode}>SNN AI 导师与工作台</span>
            <h2 id="ai-showcase-title">带着实验现场与问题直接提问</h2>
          </div>
          <p>
            不仅回答通用问题——SNN AI 能读取你当前停留在哪一节课程、调整了哪些参数、选中了哪个神经元，陪你把推导演算清楚。
          </p>
        </div>

        <div className={s.aiFeatureCard}>
          <div className={s.aiStage}>
            <span>实时实验快照移交示例</span>
            <blockquote>
              “当前线性模型旋转在 {learningState?.heroLine ? `${learningState.heroLine.angleDeg}°` : '+12°'}，但如果两组点落在原点同一侧，无论怎么转都没法分开——为什么只绕中心转不够？”
            </blockquote>
            <div className={s.aiCapabilities}>
              <div>
                <strong>随页公式与章节答疑</strong>
                <span>选中课程正文或公式即可提问，自动附带当前章节与实验数值。</span>
              </div>
              <div>
                <strong>128 神经元与训练诊断</strong>
                <span>冻结提问时刻的飞行状态与权重更新数据，避免脱离现场空谈。</span>
              </div>
              <div>
                <strong>受控文件与工程工作区</strong>
                <span>支持代码、PDF、Word 与 Excel 阅读分析，流式回复与本地历史保存。</span>
              </div>
            </div>
          </div>

          <div className={s.railActions}>
            <IntentLink href="/ai" className={s.btnPrimary}>
              打开 SNN AI 工作台 ↗
            </IntentLink>
            <button type="button" className={s.btnSecondary} onClick={openSampleInAi}>
              带当前问题进入 AI 导师 →
            </button>
          </div>
        </div>
      </section>

      {/* 5. 前沿科技资讯 */}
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
                  按 AI / 机器人 / 芯片 / 开发工具筛选与延伸学习 ›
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

      {/* 6. 关于 SNN 与原有社团入口 */}
      <section className={s.section} id="activities" aria-labelledby="cadence-join-title">
        <div className={s.sectionHead}>
          <div>
            <span className={s.sectionCode}>关于 SNN 与社区</span>
            <h2 id="cadence-join-title">从学生科技社团生长出来的开源学习实验室</h2>
          </div>
          <p>
            SNN（Smart Neural Network）起源于高校 AI 与机器人学生科技社团。平台向所有公众免费开放；同时保留社团共创活动与招新入口。
          </p>
        </div>

        <div className={s.cadenceRuler}>
          {activities.map((act, index) => (
            <article key={act.code}>
              <span>{ACTIVITY_LABELS[index] ?? '社区实践'}</span>
              <h3>{act.title}</h3>
              <p>{act.detail}</p>
            </article>
          ))}
        </div>

        <div id="join" className={s.dispatchRow}>
          <div>
            <span className={s.sectionCode}>社团招新</span>
            <h2>如果你是在校同学，欢迎参加线上入社笔试。</h2>
            <p>笔试不考死记硬背，重点看你拆解问题、动手验证与表达思路的方式；已提交同学可随时查询成绩。</p>
            <div className={s.railActions}>
              <IntentLink href="/join/interview" className={s.btnPrimary}>
                参加入社笔试 →
              </IntentLink>
              <IntentLink href="/join/interview/result" className={s.btnLink}>
                查询笔试成绩 ›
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
          <IntentLink href="/learn">学习中心</IntentLink>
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
