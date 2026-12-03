"use client";

import { useEffect, useMemo, useState } from 'react';
import IntentLink from '../../_sections/IntentLink';
import { activities, projects } from '../../_sections/data';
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

const PROJECT_CONTRIBUTORS: Record<string, { roles: string[]; starter: string }> = {
  '01': {
    roles: ['大二 · Prompt / Agent 工程', '大一 · 前端交互'],
    starter: '补充常见科研场景的结构化提示词模版与回归测试用例',
  },
  '02': {
    roles: ['大三 · 视觉感知', '大二 · 嵌入式与追踪'],
    starter: '接入真实低空无人机目标框标注脚本并验证边缘推理延迟',
  },
  '03': {
    roles: ['研一 / 大三 · 强化学习仿真', '大二 · 控台界面'],
    starter: '编写基础物理环境的基准策略评估脚本与观测曲线导出',
  },
};

const COURSE_MILESTONES = [
  { num: '01', label: '绕中心旋转', href: '/learn/neural-networks' },
  { num: '06', label: '为什么需要偏置 b', href: '/learn/neural-networks#center-limit' },
  { num: '10', label: '梯度怎样调参数', href: '/learn/neural-networks#backprop' },
  { num: '11', label: '线性模型的局限', href: '/learn/neural-networks#linear-limit' },
  { num: '13', label: '用 ReLU 折出曲线', href: '/learn/neural-networks#nonlinear-space' },
];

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
  footerSubtitle = 'SMART NEURAL NETWORK / 学生共建',
}: {
  footerSubtitle?: string;
}) {
  return (
    <div className={s.mainWrap} style={{ paddingBottom: 0 }}>
      <footer className={s.footer}>
        <strong style={{ color: 'var(--sheet-ink)', fontWeight: 600 }}>SNN</strong>
        <span className={s.mono}>{footerSubtitle}</span>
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
  footerSubtitle = 'SMART NEURAL NETWORK / 学生共建',
  includeFooter = true,
}: {
  footerSubtitle?: string;
  includeFooter?: boolean;
}) {
  const [sim, setSim] = useState<RocketSim | null>(null);
  const [rocketError, setRocketError] = useState('');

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
        setRocketError('Energy PPO 模型权重未能加载，可点击右侧按钮进入完整火箭实验室重试。');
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
      {/* 01 / 正在运行的现场 */}
      <section className={s.section} id="learning-lab" aria-labelledby="live-works-title">
        <div className={s.sectionHead}>
          <span className={s.sectionCode}>01 / LIVE WORKS</span>
          <h2 id="live-works-title">正在运行的现场</h2>
          <p>
            正在运行的课程、实验与工作台——点开就能直接上手。
          </p>
        </div>

        <div className={s.liveSplit}>
          {/* Left 60%: Real Rocket PPO simulation trace */}
          <div className={s.livePane}>
            <div className={s.paneHeader}>
              <h3>火箭回收 · 人与 Energy PPO 同场</h3>
              <span className={s.mono} style={{ fontSize: 11, color: 'var(--sheet-muted)' }}>
                50m 初始高度 · DT 0.01s
              </span>
            </div>

            <div className={s.rocketCanvasBox}>
              {rocketError ? (
                <p style={{ margin: 0, fontSize: 13, color: 'var(--sheet-muted)' }}>{rocketError}</p>
              ) : !sim || !trajectory ? (
                <p className={s.mono} style={{ margin: 0, fontSize: 12, color: 'var(--sheet-muted)' }}>
                  正在运行 Energy PPO 真实物理轨迹...
                </p>
              ) : (
                <>
                  <svg
                    className={s.rocketSvg}
                    viewBox={`0 0 ${trajectory.width} ${trajectory.height}`}
                    role="img"
                    aria-label={`Energy PPO 50 米着陆真实轨迹：历时 ${sim.duration.toFixed(2)} 秒，着陆速度 ${sim.landingV.toFixed(2)} 米每秒`}
                  >
                    {/* Ground & 50m reference lines */}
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

                    {/* Trajectory polyline */}
                    <polyline
                      fill="none"
                      stroke="var(--sheet-ink)"
                      strokeWidth="2"
                      points={trajectory.polyPoints}
                    />

                    {/* First burn marker */}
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

                    {/* Touchdown marker */}
                    <circle
                      cx={trajectory.lastXY[0]}
                      cy={trajectory.lastXY[1]}
                      r="4"
                      fill="var(--opening-class-1)"
                    />
                  </svg>

                  <div className={s.telemetryRow}>
                    <div className={s.telemetryCell}>
                      <span>着陆垂速 |v|</span>
                      <strong>{sim.landingV.toFixed(2)} m/s</strong>
                    </div>
                    <div className={s.telemetryCell}>
                      <span>剩余燃料</span>
                      <strong>{sim.remainingFuel.toFixed(2)} kg</strong>
                    </div>
                    <div className={s.telemetryCell}>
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
              <IntentLink href="/play/rocket/explain" className={s.btnGhost}>
                看 128 神经元推理
              </IntentLink>
              <IntentLink href="/play/rocket/train" className={s.btnGhost}>
                看网络训练梯度
              </IntentLink>
            </div>
          </div>

          {/* Right 40%: SNN AI Workbench slice */}
          <div className={s.livePaneRight}>
            <div className={s.paneHeader}>
              <h3>SNN AI · 学习与工程工作台</h3>
              <span className={s.aiStatusChip}>[SSE 流式 · 本地历史]</span>
            </div>

            <div className={s.aiSlice}>
              <span className={s.mono} style={{ fontSize: 11, color: 'var(--sheet-muted)' }}>
                CONTEXT HANDOFF / 带着实验快照去提问
              </span>
              <div className={s.aiPromptBox}>
                “当前线性模型旋转在 +12°，样本 3 和 6 的分数符号刚翻转，但无论怎么转都没法把第 06 节这组同侧点分开——为什么只绕中心转不够？”
              </div>
              <p style={{ margin: 0, fontSize: 13, lineHeight: 1.7, color: 'var(--sheet-secondary)' }}>
                课程与火箭实验的实时参数快照可直接移交进 SNN AI 对话，保留思考过程、联网检索与本地会话记录，安静阅读不受干扰。
              </p>
              <div className={s.railActions}>
                <IntentLink href="/ai" className={s.btnPrimary}>
                  打开 SNN AI 工作台 ↗
                </IntentLink>
                <IntentLink href="/news" className={s.btnGhost}>
                  科技资讯
                </IntentLink>
              </div>
            </div>
          </div>
        </div>

        {/* 5-step Course Index Rail */}
        <nav className={s.indexRail} aria-label="神经网络课程阶梯入口">
          {COURSE_MILESTONES.map((item) => (
            <IntentLink key={item.num} href={item.href}>
              <span>{item.num} / LEARN</span>
              <strong>{item.label} →</strong>
            </IntentLink>
          ))}
        </nav>
      </section>

      {/* 02 / 谁在做，做了什么 */}
      <section className={s.section} id="projects" aria-labelledby="projects-people-title">
        <div className={s.sectionHead}>
          <span className={s.sectionCode}>02 / PROJECTS × PEOPLE</span>
          <h2 id="projects-people-title">谁在做，做了什么</h2>
          <p>
            社团吸引力来自看得见的作品与一起写代码的人。每个开源项目都列出当前协作分工与适合新生认领的切入口。
          </p>
        </div>

        <div className={s.archiveTable}>
          {projects.map((project) => {
            const meta = PROJECT_CONTRIBUTORS[project.index];
            return (
              <article key={project.index} className={s.archiveRow}>
                <div className={s.archiveIdx}>
                  <span>{project.index}</span>
                  <svg width="36" height="18" viewBox="0 0 36 18" aria-hidden="true">
                    <line x1="2" y1="9" x2="34" y2="9" stroke="var(--sheet-rule)" />
                    <circle cx="8" cy="9" r="3" fill="none" stroke="var(--sheet-ink)" strokeWidth="1.2" />
                    <circle cx="28" cy="9" r="3" fill="var(--sheet-ink)" />
                  </svg>
                </div>

                <div className={s.archiveTitle}>
                  <h3>{project.title}</h3>
                  <p>{project.summary}</p>
                </div>

                <div className={s.archivePeople}>
                  <div className={s.rolePills}>
                    {meta?.roles.map((role) => (
                      <span key={role} className={s.rolePill}>
                        {role}
                      </span>
                    ))}
                  </div>
                  {meta && (
                    <p className={s.openTask}>
                      <span className={s.openTaskTag}>[开放认领方向]</span>
                      {meta.starter}
                    </p>
                  )}
                </div>

                <a
                  href={project.href}
                  target="_blank"
                  rel="noreferrer"
                  className={s.btnGhost}
                >
                  GitHub ↗
                </a>
              </article>
            );
          })}
        </div>
      </section>

      {/* 03 / 社团节奏与加入 */}
      <section className={s.section} id="activities" aria-labelledby="cadence-join-title">
        <div className={s.sectionHead}>
          <span className={s.sectionCode}>03 / CADENCE & JOIN</span>
          <h2 id="cadence-join-title">从一次小课到一次交付</h2>
          <p>不需要一开始就很厉害。按 20 分钟方法分享和 2–4 周项目冲刺的节奏，把手头的想法做出来。</p>
        </div>

        <div className={s.cadenceRuler}>
          {activities.map((act) => (
            <article key={act.code} className={s.cadenceNode}>
              <span>{act.code}</span>
              <h3>{act.title}</h3>
              <p>{act.detail}</p>
            </article>
          ))}
        </div>

        <div id="join" className={s.dispatchRow}>
          <div className={s.dispatchCopy}>
            <span className={s.sectionCode}>JOIN / SNN</span>
            <h2>带上一个问题，来参加入社笔试。</h2>
            <p>笔试不考死记硬背，重点看你拆解问题、动手验证与表达思路的方式。</p>
            <div className={s.railActions}>
              <IntentLink href="/join/interview" className={s.btnPrimary}>
                参加入社笔试 →
              </IntentLink>
              <IntentLink href="/learn/neural-networks" className={s.btnGhost}>
                先看神经网络笔记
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
              <strong style={{ color: 'var(--sheet-ink)', display: 'block', marginBottom: 4 }}>
                SNN 社团公众号
              </strong>
              活动通知、项目招募与<br />
              开源进展同步更新
            </div>
          </div>
        </div>
      </section>

      {includeFooter && (
        <footer className={s.footer}>
          <strong style={{ color: 'var(--sheet-ink)', fontWeight: 600 }}>SNN</strong>
          <span className={s.mono}>{footerSubtitle}</span>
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
