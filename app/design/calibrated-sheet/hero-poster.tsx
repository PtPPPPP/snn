"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import IntentLink from '../../_sections/IntentLink';
import { valueColor } from '../../../lib/design/value-color';
import s from './calibrated-sheet.module.css';

type Point = [number, number];
type Sample = { point: Point; label: 0 | 1 };

const SPLIT_SAMPLES: Sample[] = [
  { point: [0.125, 0.125], label: 0 },
  { point: [0.125, 0.375], label: 0 },
  { point: [0.25, 0.25], label: 0 },
  { point: [0.375, 0.125], label: 0 },
  { point: [0.625, 0.75], label: 1 },
  { point: [0.75, 0.625], label: 1 },
  { point: [0.875, 0.875], label: 1 },
  { point: [0.875, 0.625], label: 1 },
];

const coordinate = (n: number) => 2 * n - 1;
const fmt = (n: number) => (Math.abs(n) < 0.00005 ? '0' : Number(n.toFixed(4)).toString());

const CX = 500;
const CY = 250;
const SCALE = 195;

function toSvg(x1: number, x2: number): [number, number] {
  return [CX + x1 * SCALE, CY - x2 * SCALE];
}

function normalizeDeg(deg: number): number {
  let d = ((deg + 180) % 360 + 360) % 360 - 180;
  if (d === -180) d = 180;
  return Math.round(d);
}

function wrapRadDelta(delta: number): number {
  let d = delta;
  while (d > Math.PI) d -= 2 * Math.PI;
  while (d < -Math.PI) d += 2 * Math.PI;
  return d;
}

export default function HeroPoster() {
  const [angleDeg, setAngleDeg] = useState<number>(-60);
  const [dragging, setDragging] = useState(false);
  const [mobileNetOpen, setMobileNetOpen] = useState(false);
  const [pulsedIndices, setPulsedIndices] = useState<Record<number, number>>({});
  const [sweepKey, setSweepKey] = useState(0);

  const svgRef = useRef<SVGSVGElement>(null);
  const dragRef = useRef<{ startPointerRad: number; startAngleDeg: number } | null>(null);
  const prevLabelsRef = useRef<(0 | 1)[] | null>(null);
  const prevSolvedRef = useRef(false);

  const [w1, w2] = useMemo(() => {
    const rad = (angleDeg * Math.PI) / 180;
    return [Math.cos(rad), Math.sin(rad)] as const;
  }, [angleDeg]);

  const evaluated = useMemo(() => {
    return SPLIT_SAMPLES.map((sample, index) => {
      const x1 = coordinate(sample.point[0]);
      const x2 = coordinate(sample.point[1]);
      const score = w1 * x1 + w2 * x2;
      const predLabel: 0 | 1 = score >= 0 ? 1 : 0;
      const correct = predLabel === sample.label;
      // Foot of perpendicular onto w1*x1 + w2*x2 = 0 (since ||w|| = 1)
      const footX1 = x1 - score * w1;
      const footX2 = x2 - score * w2;
      const [px, py] = toSvg(x1, x2);
      const [fx, fy] = toSvg(footX1, footX2);
      return {
        index,
        trueLabel: sample.label,
        predLabel,
        correct,
        x1,
        x2,
        s: score,
        px,
        py,
        fx,
        fy,
      };
    });
  }, [w1, w2]);

  const misclassified = evaluated.filter((item) => !item.correct).length;
  const solved = misclassified === 0;

  // Detect per-sample flips and solved transitions to emit Quantized Signal Pulses
  useEffect(() => {
    const currentLabels = evaluated.map((item) => item.predLabel);
    if (prevLabelsRef.current) {
      const changed: number[] = [];
      currentLabels.forEach((lbl, idx) => {
        if (prevLabelsRef.current && prevLabelsRef.current[idx] !== lbl) {
          changed.push(idx);
        }
      });
      if (changed.length > 0) {
        const stamp = Date.now();
        setPulsedIndices((prev) => {
          const next = { ...prev };
          changed.forEach((idx) => {
            next[idx] = stamp;
          });
          return next;
        });
      }
    }
    prevLabelsRef.current = currentLabels;

    if (solved && !prevSolvedRef.current) {
      setSweepKey((k) => k + 1);
    }
    prevSolvedRef.current = solved;
  }, [evaluated, solved]);

  const pointerToMathRad = useCallback((clientX: number, clientY: number) => {
    const svg = svgRef.current;
    if (!svg) return 0;
    const rect = svg.getBoundingClientRect();
    const vbX = ((clientX - rect.left) / rect.width) * 1000;
    const vbY = ((clientY - rect.top) / rect.height) * 500;
    const mx = vbX - CX;
    const my = CY - vbY;
    return Math.atan2(my, mx);
  }, []);

  const onLinePointerDown = (event: React.PointerEvent<SVGGElement>) => {
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      startPointerRad: pointerToMathRad(event.clientX, event.clientY),
      startAngleDeg: angleDeg,
    };
    setDragging(true);
  };

  const onLinePointerMove = (event: React.PointerEvent<SVGGElement>) => {
    if (!dragRef.current) return;
    const nowRad = pointerToMathRad(event.clientX, event.clientY);
    const deltaRad = wrapRadDelta(nowRad - dragRef.current.startPointerRad);
    const nextDeg = normalizeDeg(dragRef.current.startAngleDeg + (deltaRad * 180) / Math.PI);
    setAngleDeg(nextDeg);
  };

  const onLinePointerUp = (event: React.PointerEvent<SVGGElement>) => {
    if (!dragRef.current) return;
    try {
      event.currentTarget.releasePointerCapture(event.pointerId);
    } catch {
      /* ignore */
    }
    dragRef.current = null;
    setDragging(false);
  };

  const stepAngle = (delta: number) => setAngleDeg((prev) => normalizeDeg(prev + delta));

  // Tangent direction along w1*x1 + w2*x2 = 0 is (-w2, w1) in math coords -> SVG (-w2, -w1)
  const dirSvgX = -w2;
  const dirSvgY = -w1;
  const lineReach = 620;
  const lineX1 = CX - dirSvgX * lineReach;
  const lineY1 = CY - dirSvgY * lineReach;
  const lineX2 = CX + dirSvgX * lineReach;
  const lineY2 = CY + dirSvgY * lineReach;

  const handleReach = 205;
  const hAx = CX + dirSvgX * handleReach;
  const hAy = CY + dirSvgY * handleReach;
  const hBx = CX - dirSvgX * handleReach;
  const hBy = CY - dirSvgY * handleReach;

  // Half-plane polygon for positive side (w1*x1 + w2*x2 > 0 -> SVG offset +(w1, -w2))
  const normSvgX = w1;
  const normSvgY = -w2;
  const halfExtent = 1200;
  const posPoly = `${lineX1},${lineY1} ${lineX2},${lineY2} ${lineX2 + normSvgX * halfExtent},${lineY2 + normSvgY * halfExtent} ${lineX1 + normSvgX * halfExtent},${lineY1 + normSvgY * halfExtent}`;
  const negPoly = `${lineX1},${lineY1} ${lineX2},${lineY2} ${lineX2 - normSvgX * halfExtent},${lineY2 - normSvgY * halfExtent} ${lineX1 - normSvgX * halfExtent},${lineY1 - normSvgY * halfExtent}`;

  const w1Color = valueColor(w1);
  const w2Color = valueColor(w2);

  return (
    <section className={s.heroWrap} aria-label="SNN 实时计算首屏">
      <div className={s.poster}>
        {/* Top corner metadata & 2->1 character mini-network */}
        <div className={s.posterTopMeta}>
          <span className={s.posterTag}>00 / 实时计算 · (x₁, x₂) ∈ [-1, 1]</span>

          <button
            type="button"
            className={s.mobileNetToggle}
            aria-expanded={mobileNetOpen}
            onClick={() => setMobileNetOpen((v) => !v)}
          >
            {mobileNetOpen ? '收起 2→1' : `w₁ ${fmt(w1)} · w₂ ${fmt(w2)} [2→1]`}
          </button>

          <div className={s.miniNetCard} data-mobile-open={mobileNetOpen ? 'true' : 'false'}>
            <div className={s.miniNetHeader}>
              <span>2 → 1 线性网络</span>
              <span>s = w₁x₁ + w₂x₂</span>
            </div>
            <svg
              className={s.miniNetSvg}
              data-snn-mini-network="true"
              viewBox="0 0 224 76"
              aria-label={`2 到 1 线性网络，w1=${fmt(w1)}，w2=${fmt(w2)}`}
            >
              {/* Character dotted connections */}
              <text x="86" y="25" fill={w1Color} fontSize="11" fontFamily="var(--snn-font-mono)" textAnchor="middle">
                · · {w1 >= 0 ? '+' : '−'} · ·
              </text>
              <text x="86" y="59" fill={w2Color} fontSize="11" fontFamily="var(--snn-font-mono)" textAnchor="middle">
                · · {w2 >= 0 ? '+' : '−'} · ·
              </text>
              {/* Input nodes */}
              <circle cx="22" cy="20" r="13" fill="none" stroke="var(--sheet-rule)" strokeWidth="1.2" />
              <text x="22" y="24" fill="var(--sheet-ink)" fontSize="11" fontFamily="var(--snn-font-mono)" textAnchor="middle">
                x₁
              </text>
              <circle cx="22" cy="56" r="13" fill="none" stroke="var(--sheet-rule)" strokeWidth="1.2" />
              <text x="22" y="60" fill="var(--sheet-ink)" fontSize="11" fontFamily="var(--snn-font-mono)" textAnchor="middle">
                x₂
              </text>
              {/* Live weight readouts */}
              <text x="86" y="13" fill={w1Color} fontSize="10.5" fontFamily="var(--snn-font-mono)" textAnchor="middle">
                w₁ {w1 >= 0 ? '+' : ''}{w1.toFixed(2)}
              </text>
              <text x="86" y="72" fill={w2Color} fontSize="10.5" fontFamily="var(--snn-font-mono)" textAnchor="middle">
                w₂ {w2 >= 0 ? '+' : ''}{w2.toFixed(2)}
              </text>
              {/* Output sum node */}
              <circle
                cx="182"
                cy="38"
                r="17"
                fill="none"
                stroke={solved ? 'var(--opening-class-1)' : 'var(--sheet-ink)'}
                strokeWidth="1.4"
              />
              <text x="182" y="42" fill="var(--sheet-ink)" fontSize="12" fontFamily="var(--snn-font-mono)" textAnchor="middle">
                s
              </text>
            </svg>
          </div>
        </div>

        {/* Center Stage: Staggered Display Typography + Interactive Decision Boundary */}
        <div className={s.posterStage}>
          <svg
            ref={svgRef}
            className={s.fieldSvg}
            data-snn-hero-field="true"
            viewBox="0 0 1000 500"
            preserveAspectRatio="xMidYMid meet"
            role="img"
            aria-label={`可旋转分类边界实验：当前旋转角度 ${angleDeg} 度，误判 ${misclassified} 个，共 8 个样本点。`}
          >
            {/* Half-plane subtle tints */}
            <polygon points={posPoly} fill="var(--sheet-pos-tint)" />
            <polygon points={negPoly} fill="var(--sheet-neg-tint)" />

            {/* Coordinate axes */}
            <g className={s.entranceAxis} stroke="var(--sheet-rule)" strokeWidth="1">
              <line x1="80" y1={CY} x2="920" y2={CY} />
              <line x1={CX} y1="24" x2={CX} y2="476" />
              {/* Center origin crosshair */}
              <line x1={CX - 8} y1={CY} x2={CX + 8} y2={CY} stroke="var(--sheet-ink)" strokeWidth="1.2" />
              <line x1={CX} y1={CY - 8} x2={CX} y2={CY + 8} stroke="var(--sheet-ink)" strokeWidth="1.2" />
            </g>

            {/* Origin label */}
            <text
              x={CX + 12}
              y={CY + 16}
              fill="var(--sheet-muted)"
              fontSize="11"
              fontFamily="var(--snn-font-mono)"
            >
              +(0,0)
            </text>

            {/* Perpendicular residual dashed lines for misclassified samples */}
            {evaluated.map((item) =>
              !item.correct ? (
                <line
                  key={`err-${item.index}`}
                  x1={item.px}
                  y1={item.py}
                  x2={item.fx}
                  y2={item.fy}
                  stroke="var(--opening-class-0)"
                  strokeWidth="1.35"
                  strokeDasharray="4 4"
                  opacity="0.88"
                />
              ) : null,
            )}

            {/* 8 sample points (0 = hollow red square, 1 = solid green square) */}
            {evaluated.map((item, idx) => {
              const color = item.trueLabel === 1 ? 'var(--opening-class-1)' : 'var(--opening-class-0)';
              const pulseKey = pulsedIndices[item.index];
              return (
                <g
                  key={`pt-${item.index}`}
                  className={s.entrancePoint}
                  style={{ animationDelay: `${50 + idx * 20}ms` }}
                >
                  {pulseKey ? (
                    <g key={`pulse-${pulseKey}`} transform={`translate(${item.px}, ${item.py})`} className={s.pulseRing}>
                      <rect x="-12" y="-12" width="24" height="24" fill="none" stroke={color} strokeWidth="1.4" />
                      <text
                        x="14"
                        y="-10"
                        fill={color}
                        fontSize="12"
                        fontFamily="var(--snn-font-mono)"
                      >
                        {item.predLabel === 1 ? '+' : '−'}
                      </text>
                    </g>
                  ) : null}

                  {item.trueLabel === 0 ? (
                    <rect
                      x={item.px - 7}
                      y={item.py - 7}
                      width="14"
                      height="14"
                      fill="var(--sheet-bg)"
                      stroke={color}
                      strokeWidth="2.2"
                    />
                  ) : (
                    <rect
                      x={item.px - 7}
                      y={item.py - 7}
                      width="14"
                      height="14"
                      fill={color}
                    />
                  )}

                  {!item.correct && (
                    <text
                      x={item.px + 12}
                      y={item.py + 4}
                      fill="var(--opening-class-0)"
                      fontSize="11"
                      fontFamily="var(--snn-font-mono)"
                    >
                      ×
                    </text>
                  )}
                </g>
              );
            })}

            {/* Interactive Decision Boundary */}
            <g
              className={s.interactiveLineZone}
              tabIndex={0}
              role="slider"
              aria-label="旋转分类边界直线（支持左右方向键调整）"
              aria-valuemin={-180}
              aria-valuemax={180}
              aria-valuenow={angleDeg}
              onPointerDown={onLinePointerDown}
              onPointerMove={onLinePointerMove}
              onPointerUp={onLinePointerUp}
              onPointerCancel={onLinePointerUp}
              onKeyDown={(event) => {
                if (event.key === 'ArrowLeft') {
                  event.preventDefault();
                  stepAngle(event.shiftKey ? -15 : -5);
                } else if (event.key === 'ArrowRight') {
                  event.preventDefault();
                  stepAngle(event.shiftKey ? 15 : 5);
                } else if (event.key.toLowerCase() === 'r') {
                  event.preventDefault();
                  setAngleDeg(-60);
                }
              }}
            >
              {/* Wide invisible hit target for easy touch/mouse grabbing */}
              <line x1={lineX1} y1={lineY1} x2={lineX2} y2={lineY2} stroke="transparent" strokeWidth="44" />

              {/* Visible decision line */}
              <line
                key={`line-${sweepKey}`}
                className={sweepKey > 0 ? s.lineSweep : undefined}
                x1={lineX1}
                y1={lineY1}
                x2={lineX2}
                y2={lineY2}
                stroke={solved ? 'var(--opening-class-1)' : 'var(--sheet-line-stroke)'}
                strokeWidth={dragging ? '2.6' : '1.75'}
              />

              {/* Two large 48px-equivalent handle rings */}
              <circle cx={hAx} cy={hAy} r="24" fill="transparent" />
              <circle
                cx={hAx}
                cy={hAy}
                r="11"
                fill="var(--sheet-paper)"
                stroke={solved ? 'var(--opening-class-1)' : 'var(--sheet-ink)'}
                strokeWidth={dragging ? '2.2' : '1.6'}
              />
              <circle cx={hAx} cy={hAy} r="2.5" fill={solved ? 'var(--opening-class-1)' : 'var(--sheet-ink)'} />

              <circle cx={hBx} cy={hBy} r="24" fill="transparent" />
              <circle
                cx={hBx}
                cy={hBy}
                r="11"
                fill="var(--sheet-paper)"
                stroke={solved ? 'var(--opening-class-1)' : 'var(--sheet-ink)'}
                strokeWidth={dragging ? '2.2' : '1.6'}
              />
              <circle cx={hBx} cy={hBy} r="2.5" fill={solved ? 'var(--opening-class-1)' : 'var(--sheet-ink)'} />

              {/* Drag / angle callout near handle */}
              <g transform={`translate(${hAx + 16}, ${hAy + 6})`}>
                <rect
                  x="0"
                  y="-14"
                  width={dragging ? 78 : 96}
                  height="22"
                  rx="4"
                  fill="var(--sheet-paper)"
                  stroke="var(--sheet-rule)"
                />
                <text
                  x="8"
                  y="1"
                  fill="var(--sheet-ink)"
                  fontSize="11"
                  fontFamily="var(--snn-font-mono)"
                >
                  {dragging ? `θ = ${angleDeg}°` : '↻ 拖动旋转'}
                </text>
              </g>
            </g>
          </svg>

          {/* Staggered Display Typography crossing the poster */}
          <div className={s.heroTitleLayer}>
            <div className={s.titleBlockTop}>
              <h1 className={s.displayWord}>从一条线，</h1>
              <p className={s.subtitleLine}>SNN 学生科技社团 · 神经网络、火箭控制与开源共创</p>
            </div>
            <div className={s.titleBlockBottom}>
              <p className={s.displayWord} aria-hidden="true">
                看见智能。
              </p>
            </div>
          </div>
        </div>

        {/* Live calculation & tactile step controls */}
        <div className={s.posterControls}>
          <div className={s.readoutCluster}>
            <span className={s.statusBadge} data-solved={solved ? 'true' : 'false'}>
              {solved ? '✓' : '×'} θ = {angleDeg}° · 误判 {misclassified} / {evaluated.length}
            </span>
            <span className={s.mono} style={{ fontSize: 12, color: 'var(--sheet-muted)' }}>
              s = {fmt(w1)}x₁ {w2 < 0 ? '−' : '+'} {fmt(Math.abs(w2))}x₂
            </span>
          </div>

          <div className={s.stepControls} role="group" aria-label="角度步进控制">
            <button type="button" className={s.tactileBtn} onClick={() => stepAngle(-15)}>
              −15°
            </button>
            <button type="button" className={s.tactileBtn} onClick={() => stepAngle(15)}>
              +15°
            </button>
            <button type="button" className={s.tactileBtn} onClick={() => setAngleDeg(-60)}>
              复位 −60°
            </button>
          </div>

          {solved && (
            <div className={s.solvedCallout} role="status">
              <p className={s.solvedQuestion}>
                <strong className={s.mono} style={{ color: 'var(--opening-class-1)', marginRight: 8 }}>
                  8/8 全部分开
                </strong>
                “只靠绕中心旋转就够了——如果两组点都在中心同一侧呢？”
              </p>
              <div className={s.solvedActions}>
                <IntentLink href="/learn/neural-networks#classification-demo" className={s.btnPrimary}>
                  带着问题进第 01 课 →
                </IntentLink>
                <IntentLink href="/play/rocket" className={s.btnGhost}>
                  试试火箭回收 →
                </IntentLink>
              </div>
            </div>
          )}
        </div>

        {/* Steady-state bottom rail: zero-interaction visitors can go anywhere immediately */}
        <div className={s.posterBottomRail}>
          <div className={s.railActions}>
            <IntentLink href="/learn/neural-networks" className={s.btnPrimary}>
              进入神经网络课 →
            </IntentLink>
            <IntentLink href="/play/rocket" className={s.btnGhost}>
              火箭回收实验
            </IntentLink>
            <IntentLink href="/ai" className={s.btnGhost}>
              SNN AI 工作台
            </IntentLink>
          </div>
          <a href="#learning-lab" className={s.scrollHint}>
            ↓ 向下看正在运行的现场
          </a>
        </div>
      </div>
    </section>
  );
}
