"use client";

import { useEffect, useState } from 'react';
import IntentLink from '../_sections/IntentLink';
import {
  LEARNING_PROGRESS_EVENT,
  formatLearningStatusLabel,
  getResumeTarget,
  readLearningState,
  resetLearningProgress,
  type LearningRoute,
  type LearningState,
} from '../../lib/ai-handoff';
import { formatBeijingDateTime } from '../../lib/news/feed';
import s from './learn-center.module.css';

type ModuleSpec = {
  step: string;
  route: LearningRoute;
  title: string;
  subtitle: string;
  goal: string;
  prerequisite: string;
  structure: string;
  truthNote: string;
  actionLabel: string;
};

const MODULES: ModuleSpec[] = [
  {
    step: '01',
    route: '/learn/neural-networks',
    title: '从分类线到神经网络',
    subtitle: '15 节交互式几何与反向传播笔记',
    goal: '理解线性决策边界、偏置平移、Softmax 概率、交叉熵损失、梯度下降与 ReLU 非线性折叠。',
    prerequisite: '初中平面直角坐标系与一次函数直觉（无需微积分先修）',
    structure: '5 个章节组 · 15 节独立可复位实验 · 随页 AI 答疑',
    truthNote: '所有分数面、损失值与梯度均在浏览器实时计算；每节参数互相独立。',
    actionLabel: '进入神经网络课程',
  },
  {
    step: '02',
    route: '/play/rocket',
    title: '火箭回收 · 人机同场控制',
    subtitle: '连续油门物理仿真与强化学习策略对比',
    goal: '通过手动控制连续油门完成 50m 软着陆（|v| ≤ 2.0 m/s），直观理解状态约束、燃料代价与刹车时机。',
    prerequisite: '建议先理解输入与加权决策的基本概念，也可直接试飞体验',
    structure: '3 个难度阶段 · 可调初始高度与倍速 · 赛后自动诊断复盘',
    truthNote: '运行公开 Energy PPO 策略权重与 0.01s 物理步长实时仿真，非预设录像。',
    actionLabel: '开始回收挑战',
  },
  {
    step: '03',
    route: '/play/rocket/explain',
    title: '策略网络怎样推理',
    subtitle: '沿飞行时间轴拆解 7 → 128 → 128 → 1 前向计算',
    goal: '观察高度、速度、燃料等 7 个状态输入如何经过两层 128 神经元加权求和与 Tanh 激活算出连续油门。',
    prerequisite: '建议先在「02 火箭回收」完成至少一次试飞',
    structure: '4 个计算阶段 · 257 个可点击神经元 · 飞行时间轴与随页 AI 答疑',
    truthNote: '基于真实飞行轨迹逐帧运行策略前向传播，展示真实权重与逐项乘积贡献。',
    actionLabel: '拆解网络推理',
  },
  {
    step: '04',
    route: '/play/rocket/train',
    title: '网络怎样通过反馈学习',
    subtitle: '50 轮真实 PPO 训练记录回放与梯度归因',
    goal: '观察从初始化开始的 50 轮策略更新中，前向动作、反向梯度传播与权重热图如何随样本反馈变化。',
    prerequisite: '已完成「01 神经网络」第 10 节梯度更新与「03 火箭推理」',
    structure: '50 轮真实记录 · 17,408 个连接权重热图 · 独立 y = x² 教学沙盒',
    truthNote: '主热图回放真实保存的早期 50 轮 PPO 记录（非浏览器实时训练）；上方 y = x² 仅为简化原理演示。',
    actionLabel: '观察 PPO 训练',
  },
];

const COURSE_CHAPTER_GROUPS = [
  { range: '01–04', title: '分类线、正负分数与分数面', href: '/learn/neural-networks#classification-demo' },
  { range: '05–07', title: '可调网络与引入偏置 b', href: '/learn/neural-networks#network-forward' },
  { range: '08–10', title: 'Softmax、损失与梯度下降', href: '/learn/neural-networks#normalization' },
  { range: '11–12', title: '对角任务与线性结构局限', href: '/learn/neural-networks#linear-limit' },
  { range: '13–15', title: 'ReLU 折叠与 7 参数折面训练', href: '/learn/neural-networks#nonlinear-space' },
];

const CLASSROOM_DEMOS = [
  {
    tag: '课堂演示 01',
    title: '为什么多层线性仍解不开异或？',
    prompt: '先展示第 11–12 节线性自动学习卡在损失 ~0.693，再切到第 13 节点击“把负半边压到 0”，直观呈现三维折痕。',
    href: '/learn/neural-networks#nonlinear-space',
    cta: '打开第 13 节演示 ›',
  },
  {
    tag: '课堂演示 02',
    title: '人机同场对比：早点火 vs 卡点点火',
    prompt: '使用 0.25× 慢速和“平衡油门”刻度线演示人类手动着陆，再对比 Energy PPO 在低空才精准点刹的燃料优势。',
    href: '/play/rocket',
    cta: '打开火箭驾驶舱 ›',
  },
  {
    tag: '课堂演示 03',
    title: '把黑盒拆成初中生也能算的加法',
    prompt: '在火箭推理时间轴跳转到首次点火帧，点选第 2 层任意神经元展开 S = a₁ + a₂ + … + aₙ + b 与 Tanh 输出。',
    href: '/play/rocket/explain',
    cta: '打开推理视图 ›',
  },
];

export default function LearnCenter() {
  const [learningState, setLearningState] = useState<LearningState | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);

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

  const resume = learningState ? getResumeTarget(learningState) : null;
  const completedCount = learningState
    ? MODULES.filter((m) => learningState.modules[m.route]?.status === 'completed').length
    : 0;
  const activeCount = learningState
    ? MODULES.filter((m) => learningState.modules[m.route]?.status === 'in_progress').length
    : 0;
  const nnRecord = learningState?.modules['/learn/neural-networks'];
  const nnChaptersReached = nnRecord?.maxChapterIndex !== undefined ? nnRecord.maxChapterIndex + 1 : 0;

  return (
    <div className={s.page} id="top">
      <main className={s.container}>
        <div className={s.breadcrumb}>
          <span className={s.crumbPath}>
            <IntentLink href="/">SNN</IntentLink>
            <span aria-hidden="true">/</span>
            <span>学习中心</span>
          </span>
          <span className={s.crumbScope}>神经网络 · 强化学习控制 · PPO 推理与训练</span>
        </div>

        <header className={s.header}>
          <div className={s.headerCopy}>
            <p className={s.kicker}>SNN 学习中心</p>
            <h1>从几何直觉走进智能控制</h1>
            <p className={s.lead}>
              这里整合了 SNN 当前全部可实时操作的交互课程与强化学习实验。无论你是零基础入门、连续自学的同学，还是准备课堂演示的老师，都可以按路径逐步推进或直接跳入目标实验。
            </p>
          </div>

          <aside className={s.progressPanel} aria-label="学习进度概览">
            <div className={s.statsRow}>
              <div>
                <span>已完成模块</span>
                <strong>{completedCount} / {MODULES.length}</strong>
              </div>
              <div>
                <span>正在学习</span>
                <strong>{activeCount}</strong>
              </div>
              <div>
                <span>神经网络笔记</span>
                <strong>{nnChaptersReached} / 15 节</strong>
              </div>
            </div>

            {resume ? (
              <div className={s.resumeBox}>
                <div className={s.resumeMeta}>
                  <span className={s.statusBadge} data-status={resume.status}>
                    {formatLearningStatusLabel(resume.status)}
                  </span>
                  <time>{formatBeijingDateTime(new Date(resume.updatedAt).toISOString())}</time>
                </div>
                <strong>{resume.title}</strong>
                <p>{resume.detail}</p>
                <div className={s.resumeActions}>
                  <IntentLink href={resume.href} className={s.primaryBtn}>
                    继续上次学习 →
                  </IntentLink>
                  {!confirmReset ? (
                    <button
                      type="button"
                      className={s.ghostBtn}
                      onClick={() => setConfirmReset(true)}
                    >
                      重新开始
                    </button>
                  ) : (
                    <>
                      <button
                        type="button"
                        className={s.dangerBtn}
                        onClick={() => {
                          resetLearningProgress();
                          setConfirmReset(false);
                        }}
                      >
                        确认清空进度
                      </button>
                      <button
                        type="button"
                        className={s.ghostBtn}
                        onClick={() => setConfirmReset(false)}
                      >
                        取消
                      </button>
                    </>
                  )}
                </div>
              </div>
            ) : (
              <div className={s.resumeBox}>
                <strong>尚未开始学习记录</strong>
                <p>零基础建议从第 01 节分类线开始；开发者也可直接试飞火箭强化学习实验。</p>
                <div className={s.resumeActions}>
                  <IntentLink href="/learn/neural-networks" className={s.primaryBtn}>
                    从第 01 课开始 →
                  </IntentLink>
                  <IntentLink href="/play/rocket" className={s.ghostBtn}>
                    直接试飞火箭
                  </IntentLink>
                </div>
              </div>
            )}
          </aside>
        </header>

        <section className={s.section} aria-labelledby="modules-heading">
          <div className={s.sectionHead}>
            <div>
              <span className={s.kicker}>完整路径</span>
              <h2 id="modules-heading">四步核心课程与交互实验</h2>
            </div>
            <p>
              每个模块均区分真实实时计算与训练记录回放，点击即可直接进入并保留独立本地进度。
            </p>
          </div>

          <div className={s.moduleList}>
            {MODULES.map((mod) => {
              const record = learningState?.modules[mod.route];
              const status = record?.status ?? 'unstarted';
              const targetHref =
                mod.route === '/learn/neural-networks' && record?.chapterId && (record.chapterIndex ?? 0) > 0
                  ? `/learn/neural-networks#${record.chapterId}`
                  : mod.route;
              const actionText =
                status === 'in_progress'
                  ? `继续：${mod.title} →`
                  : status === 'completed'
                    ? `复习：${mod.title} →`
                    : `${mod.actionLabel} →`;

              return (
                <article key={mod.route} className={s.moduleCard}>
                  <div className={s.moduleTop}>
                    <div className={s.moduleHeading}>
                      <span className={s.stepCode}>MODULE {mod.step}</span>
                      <h3>{mod.title}</h3>
                      <p className={s.moduleSubtitle}>{mod.subtitle}</p>
                    </div>
                    <span className={s.statusBadge} data-status={status}>
                      {formatLearningStatusLabel(status)}
                    </span>
                  </div>

                  <dl className={s.metaGrid}>
                    <div>
                      <dt>学习目标</dt>
                      <dd>{mod.goal}</dd>
                    </div>
                    <div>
                      <dt>前置知识</dt>
                      <dd>{mod.prerequisite}</dd>
                    </div>
                    <div>
                      <dt>内容构成</dt>
                      <dd>{mod.structure}</dd>
                    </div>
                    <div>
                      <dt>实验真实性</dt>
                      <dd>{mod.truthNote}</dd>
                    </div>
                  </dl>

                  {mod.route === '/learn/neural-networks' && (
                    <div className={s.chapterRail} aria-label="神经网络课程章节分组">
                      {COURSE_CHAPTER_GROUPS.map((group) => (
                        <IntentLink key={group.range} href={group.href} className={s.chapterChip}>
                          <span>{group.range}</span>
                          <strong>{group.title}</strong>
                        </IntentLink>
                      ))}
                    </div>
                  )}

                  <div className={s.moduleFoot}>
                    <span className={s.recordSummary}>
                      {record?.summary ? `当前记录：${record.summary}` : '尚未产生交互记录'}
                    </span>
                    <div className={s.moduleActions}>
                      {mod.route === '/learn/neural-networks' && (
                        <IntentLink href="/learn/neural-networks/archive" className={s.textLink}>
                          查看归档完整长文 ›
                        </IntentLink>
                      )}
                      <IntentLink href={targetHref} className={s.primaryBtn}>
                        {actionText}
                      </IntentLink>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>

        <section className={s.section} aria-labelledby="teaching-demos-heading">
          <div className={s.sectionHead}>
            <div>
              <span className={s.kicker}>课堂与分享</span>
              <h2 id="teaching-demos-heading">适合直接投屏演示的 3 个关键切入点</h2>
            </div>
            <p>无需配置账号或本地环境，课堂讲授或技术分享时可直接打开对应场景现场演示。</p>
          </div>

          <div className={s.demoGrid}>
            {CLASSROOM_DEMOS.map((demo) => (
              <article key={demo.tag} className={s.demoCard}>
                <span>{demo.tag}</span>
                <h3>{demo.title}</h3>
                <p>{demo.prompt}</p>
                <IntentLink href={demo.href} className={s.textLink}>
                  {demo.cta}
                </IntentLink>
              </article>
            ))}
          </div>
        </section>

        <footer className={s.footer}>
          <strong>SNN</strong>
          <span>Interactive AI Learning &amp; Lab</span>
          <IntentLink href="/">首页</IntentLink>
          <IntentLink href="/ai">SNN AI</IntentLink>
          <a href="#top">回到顶部 ↑</a>
        </footer>
      </main>
    </div>
  );
}
