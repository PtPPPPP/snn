"use client";

import type {MouseEvent} from 'react';
import {coordinate,fmt,trace,type CourseModel,type Point} from '../../../lib/learning/geometry-course';
import {buildNetworkGlyphSvgScene,type NetworkGlyphSvgScene} from '../../../lib/learning/render-network-glyphs';
import s from './unified-preview.module.css';

const GLYPH_FONT = '"Courier New", monospace';

function svgPoint(event: MouseEvent<SVGSVGElement>, width: number, height: number): {x: number; y: number} {
  const svg = event.currentTarget;
  const ctm = svg.getScreenCTM?.();
  if (ctm) {
    const pt = svg.createSVGPoint();
    pt.x = event.clientX;
    pt.y = event.clientY;
    const mapped = pt.matrixTransform(ctm.inverse());
    return {x: mapped.x, y: mapped.y};
  }
  const rect = svg.getBoundingClientRect();
  const scale = Math.min(rect.width / width, rect.height / height) || 1;
  const offsetX = (rect.width - width * scale) / 2;
  const offsetY = (rect.height - height * scale) / 2;
  return {
    x: (event.clientX - rect.left - offsetX) / scale,
    y: (event.clientY - rect.top - offsetY) / scale,
  };
}

function handleSvgClick(
  event: MouseEvent<SVGSVGElement>,
  scene: NetworkGlyphSvgScene,
  onSelect: (index: number) => void,
) {
  const hitTarget = event.target instanceof Element ? event.target.closest('[data-hit-index]') : null;
  if (hitTarget) {
    const directIndex = Number(hitTarget.getAttribute('data-hit-index'));
    if (Number.isInteger(directIndex) && directIndex >= 0) {
      onSelect(directIndex);
      return;
    }
  }
  const {x, y} = svgPoint(event, scene.width, scene.height);
  let bestIndex = -1;
  let bestDist = Infinity;
  for (const hit of scene.hits) {
    const d = (hit.x - x) ** 2 + (hit.y - y) ** 2;
    if (d < bestDist) {
      bestDist = d;
      bestIndex = hit.index;
    }
  }
  if (bestIndex >= 0 && bestDist < 1600) onSelect(bestIndex);
}

function NetworkSvgView({
  scene,
  variant,
  className,
  onSelect,
}: {
  scene: NetworkGlyphSvgScene;
  variant: 'wide' | 'compact';
  className: string;
  onSelect: (index: number) => void;
}) {
  const sphereId = `snn-home-glyph-${variant}`;
  return (
    <svg
      className={className}
      data-snn-network-svg={variant}
      viewBox={`0 0 ${scene.width} ${scene.height}`}
      preserveAspectRatio="xMidYMid meet"
      aria-hidden="true"
      onClick={(event) => handleSvgClick(event, scene, onSelect)}
    >
      <defs>
        <g
          id={sphereId}
          fontFamily={GLYPH_FONT}
          fontSize={scene.sphereFontSize}
          textAnchor="middle"
          dominantBaseline="central"
        >
          {scene.sphereRows.map((row) => (
            <text key={row.y} x={row.xs} y={row.y}>{row.chars}</text>
          ))}
        </g>
      </defs>
      {scene.routes.map((route) => (
        <g
          key={route.key}
          data-route-key={route.key}
          data-hit-index={route.index}
          pointerEvents="bounding-box"
        >
          <text
            x={route.xs}
            y={route.ys}
            fill={route.ready ? route.color : 'var(--glyph-idle)'}
            fontFamily={GLYPH_FONT}
            fontSize={8}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {route.chars}
          </text>
          {route.arrow && (
            <text
              x={route.arrow.x}
              y={route.arrow.y}
              fill={route.ready ? route.color : 'var(--glyph-idle)'}
              fontFamily={GLYPH_FONT}
              fontSize={8}
              textAnchor="middle"
              dominantBaseline="central"
            >
              &gt;
            </text>
          )}
          <text
            x={route.labelX}
            y={route.labelY}
            fill={route.ready ? 'var(--glyph-sub)' : 'var(--glyph-dim)'}
            fontFamily={GLYPH_FONT}
            fontSize={route.labelFontSize}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {route.labelText}
          </text>
        </g>
      ))}
      {scene.nodes.map((node) => (
        <g
          key={`${node.name}-${node.index}`}
          data-node-name={node.name}
          data-hit-index={node.index}
          pointerEvents="bounding-box"
        >
          <use
            href={`#${sphereId}`}
            x={node.cx}
            y={node.cy}
            fill={node.ready ? node.color : 'var(--glyph-idle)'}
          />
          <rect
            x={node.badgeX}
            y={node.badgeY}
            width={node.badgeW}
            height={node.badgeH}
            fill="var(--glyph-bg)"
          />
          <text
            x={node.cx}
            y={node.cy}
            fill={node.ready ? 'var(--glyph-ink)' : 'var(--glyph-dim)'}
            fontFamily={GLYPH_FONT}
            fontSize={11}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {node.valueText}
          </text>
          <text
            x={node.nameX}
            y={node.nameY}
            fill={node.ready ? 'var(--glyph-ink)' : 'var(--glyph-dim)'}
            fontFamily={GLYPH_FONT}
            fontSize={node.nameFontSize}
            textAnchor="middle"
            dominantBaseline="central"
          >
            {node.name}
          </text>
        </g>
      ))}
      {scene.annotations.map((ann) => (
        <text
          key={ann.key}
          x={ann.x}
          y={ann.y}
          fill={ann.active ? 'var(--glyph-sub)' : 'var(--glyph-dim)'}
          fontFamily={GLYPH_FONT}
          fontSize={ann.fontSize}
          textAnchor={ann.align === 'left' ? 'start' : ann.align === 'right' ? 'end' : 'middle'}
          dominantBaseline="central"
        >
          {ann.text}
        </text>
      ))}
    </svg>
  );
}

// SSR-rendered static first frame that hydrates in-place for interactive node/route selection.
export default function NetworkGlyphs({
  model,
  input,
  phase,
  onSelect,
  bias,
}: {
  model: CourseModel;
  input: Point;
  phase: number;
  onSelect: (index: number) => void;
  bias: boolean;
}) {
  const wideScene = buildNetworkGlyphSvgScene({width: 520, height: 240, model, input, phase, bias});
  const compactScene = buildNetworkGlyphSvgScene({width: 340, height: 260, model, input, phase, bias});
  const ariaLabel = `${model.activation === 'relu' ? '带 ReLU 的 2→3→1' : '两个输入到一个 Linear 输出的'}字符网络，输入 (${input.map(coordinate).map(fmt).join(', ')})，当前分数 ${fmt(trace(model, input).s)}。点击球体或连接选择对应参数。`;

  return (
    <div className={s.networkCanvas} data-snn-network-figure="true" role="img" aria-label={ariaLabel}>
      <NetworkSvgView scene={wideScene} variant="wide" className={s.networkSvgWide} onSelect={onSelect} />
      <NetworkSvgView scene={compactScene} variant="compact" className={s.networkSvgCompact} onSelect={onSelect} />
    </div>
  );
}
