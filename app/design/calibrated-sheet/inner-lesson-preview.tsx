"use client";

import { useMemo, useState } from 'react';
import IntentLink from '../../_sections/IntentLink';
import {
  coordinate,
  fmt,
  shiftedSamples,
  trace,
  type CourseModel,
} from '../../../lib/learning/geometry-course';
import { valueColor } from '../../../lib/design/value-color';
import p from './prototype-only.module.css';
import s from './calibrated-sheet.module.css';

const CHAPTERS = [
  { num: '01', title: '先只绕中心转', group: '01 / 先找到一条分类线' },
  { num: '02', title: '哪一侧才是类别 1' },
  { num: '03', title: '给位置一个正负分数' },
  { num: '04', title: '把分数立起来' },
  { num: '05', title: '怎样找到合适的面', group: '02 / 设计一台可调的机器' },
  { num: '06', title: '只绕中心转，不够了', active: true },
  { num: '07', title: '让它平移：引入 b' },
  { num: '08', title: '从分数到概率', group: '03 / 让数据帮助找面' },
  { num: '09', title: '给预测记下损失' },
  { num: '10', title: '让网络自己调参数' },
  { num: '11', title: '新任务，手调解不开', group: '04 / 线性局限与 ReLU' },
  { num: '13', title: '这次改变计算：ReLU' },
];

export default function InnerLessonPreview({ onBackHome }: { onBackHome: () => void }) {
  const [angleDeg, setAngleDeg] = useState(18);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const model: CourseModel = useMemo(() => {
    const rad = (angleDeg * Math.PI) / 180;
    return {
      linear: [Math.cos(rad), Math.sin(rad), 0],
      hinge: [1, 1, 0],
      gain: 0,
      activation: 'linear',
    };
  }, [angleDeg]);

  const w1 = model.linear[0];
  const w2 = model.linear[1];

  const points = useMemo(() => {
    const cx = 140;
    const cy = 140;
    const scale = 110;
    return shiftedSamples.map((sample, idx) => {
      const x1 = coordinate(sample.point[0]);
      const x2 = coordinate(sample.point[1]);
      const t = trace(model, sample.point);
      return {
        idx,
        trueLabel: sample.label,
        correct: t.label === sample.label,
        px: cx + x1 * scale,
        py: cy - x2 * scale,
      };
    });
  }, [model]);

  const correctCount = points.filter((p) => p.correct).length;
  const cx = 140;
  const cy = 140;
  const reach = 150;
  const lx1 = cx - -w2 * reach;
  const ly1 = cy - -w1 * reach;
  const lx2 = cx + -w2 * reach;
  const ly2 = cy + -w1 * reach;

  return (
    <div className={p.innerShell}>
      {/* Left 208px vertical ruler */}
      <aside className={p.innerToc} aria-label="课程章节目录">
        <span className={s.mono} style={{ fontSize: 11, color: 'var(--sheet-muted)' }}>
          15 节交互笔记 · 节选示例
        </span>
        {CHAPTERS.map((ch) => (
          <div key={ch.num}>
            {ch.group && <p className={p.tocGroup}>{ch.group}</p>}
            <IntentLink
              href={ch.active ? '/learn/neural-networks#center-limit' : '/learn/neural-networks'}
              className={p.tocItem}
              data-active={ch.active ? 'true' : 'false'}
            >
              <span className={s.mono}>{ch.num}</span>
              <span>{ch.title}</span>
            </IntentLink>
          </div>
        ))}
      </aside>

      {/* Center quiet reading column (66ch) */}
      <main className={p.innerArticle}>
        <article>
        <p className={p.articleEyebrow}>06 / 只绕中心转，不够了 · CAL-NOTEBOOK</p>
        <h1 className={p.articleTitle}>为什么一条必过原点的线，有时分不开两组点？</h1>
        <p className={p.articleProse}>
          换一组点，仍用刚才的机器。红点与绿点都在中心右侧，近处是红，远处是绿。先保持规则不变，只调整两个连接系数 <code>w₁</code> 与 <code>w₂</code>：这次还能只靠旋转分开吗？
        </p>

        {/* Hairline-bounded frameless inline experiment */}
        <section className={p.inlineLab} aria-label="第 06 节实时实验">
          <div className={s.paneHeader}>
            <span className={s.mono} style={{ fontSize: 12, color: 'var(--sheet-muted)' }}>
              LAB 06 / SHIFTED SAMPLES（共 6 个样本 · 无偏置 b = 0）
            </span>
            <span className={s.mono} style={{ fontSize: 13 }}>
              分对 <strong>{correctCount} / {points.length}</strong>
            </span>
          </div>

          <div className={p.inlineLabGrid}>
            <svg className={p.inlineSvg} viewBox="0 0 280 280" role="img" aria-label={`同侧样本分类测试，当前分对 ${correctCount} 个，共 6 个`}>
              <line x1="16" y1={cy} x2="264" y2={cy} stroke="var(--sheet-rule)" />
              <line x1={cx} y1="16" x2={cx} y2="264" stroke="var(--sheet-rule)" />
              <text x={cx + 6} y={cy + 14} fill="var(--sheet-muted)" fontSize="10" fontFamily="var(--snn-font-mono)">
                (0,0)
              </text>

              <line x1={lx1} y1={ly1} x2={lx2} y2={ly2} stroke="var(--sheet-ink)" strokeWidth="1.75" />

              {points.map((pt) => {
                const color = pt.trueLabel === 1 ? 'var(--opening-class-1)' : 'var(--opening-class-0)';
                return pt.trueLabel === 0 ? (
                  <rect
                    key={pt.idx}
                    x={pt.px - 6}
                    y={pt.py - 6}
                    width="12"
                    height="12"
                    fill="var(--sheet-paper)"
                    stroke={color}
                    strokeWidth="2"
                  />
                ) : (
                  <rect key={pt.idx} x={pt.px - 6} y={pt.py - 6} width="12" height="12" fill={color} />
                );
              })}
            </svg>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 14, minWidth: 0 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
                <span className={s.mono}>
                  旋转角度 θ = {angleDeg}°
                </span>
                <input
                  type="range"
                  min={-180}
                  max={180}
                  step={3}
                  value={angleDeg}
                  onChange={(event) => setAngleDeg(Number(event.target.value))}
                  style={{ width: '100%' }}
                />
              </label>

              <div className={s.mono} style={{ fontSize: 13, lineHeight: 1.7 }}>
                <div>
                  w₁ = <strong style={{ color: valueColor(w1) }}>{w1 >= 0 ? '+' : ''}{fmt(w1)}</strong>
                </div>
                <div>
                  w₂ = <strong style={{ color: valueColor(w2) }}>{w2 >= 0 ? '+' : ''}{fmt(w2)}</strong>
                </div>
                <div style={{ color: 'var(--sheet-muted)', fontSize: 12 }}>
                  s = w₁x₁ + w₂x₂（b = 0 锁定）
                </div>
              </div>

              <div className={s.stepControls}>
                <button type="button" className={s.tactileBtn} onClick={() => setAngleDeg((a) => a - 15)}>
                  −15°
                </button>
                <button type="button" className={s.tactileBtn} onClick={() => setAngleDeg((a) => a + 15)}>
                  +15°
                </button>
              </div>
            </div>
          </div>
        </section>

        <p className={p.observationNote}>
          观察结论：这组点中，同一条射线上的一近一远分别属于两类。无论把穿过原点的线转到哪个角度，最好也只能分对 5/6。接下来第 07 节只增加一种能力：把边界平移开（引入偏置 b）。
        </p>

        <div className={s.railActions} style={{ marginTop: 28 }}>
          <IntentLink href="/learn/neural-networks#center-limit" className={s.btnPrimary}>
            打开完整 15 节真实课程 →
          </IntentLink>
          <button type="button" className={s.btnGhost} onClick={onBackHome}>
            ← 返回首页实验海报
          </button>
        </div>
        </article>
      </main>

      {/* Right column: Default-collapsed AI Drawer */}
      <aside className={p.drawerSlot} aria-label="随页 AI 问答">
        <button
          type="button"
          className={s.tactileBtn}
          aria-expanded={drawerOpen}
          onClick={() => setDrawerOpen((v) => !v)}
        >
          {drawerOpen ? '[ 收起随页 AI ↓ ]' : '[ 随页 AI · 带本节参数 ↑ ]'}
        </button>

        {drawerOpen && (
          <div className={p.aiDrawer}>
            <div className={s.paneHeader}>
              <strong style={{ fontSize: 14 }}>随页助教 · 已读本节快照</strong>
              <span className={s.mono} style={{ fontSize: 11, color: 'var(--sheet-muted)' }}>
                06/15
              </span>
            </div>
            <div className={s.mono} style={{ fontSize: 12, color: 'var(--sheet-secondary)', lineHeight: 1.6 }}>
              θ = {angleDeg}° · w₁ = {fmt(w1)} · w₂ = {fmt(w2)}
              <br />
              当前分对 {correctCount}/6（偏置未开启）
            </div>
            <p style={{ margin: 0, fontSize: 13, lineHeight: 1.65, color: 'var(--sheet-secondary)' }}>
              示例提问：“为什么点 (0.25, -0.25) 与 (0.75, -0.75) 落在同一条射线上时，任何过原点的线都分不开它们？”
            </p>
            <IntentLink href="/ai" className={s.btnPrimary} style={{ justifyContent: 'center' }}>
              带着这组参数进 /ai 继续问 ↗
            </IntentLink>
          </div>
        )}
      </aside>
    </div>
  );
}
