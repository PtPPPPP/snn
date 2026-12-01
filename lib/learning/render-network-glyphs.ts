import {computeNetworkGlyphLayout} from './network-glyph-layout.ts';
import type {CourseModel,Point} from './geometry-course.ts';
import {valueColor} from '../design/value-color.ts';

export type GlyphHit = { x: number; y: number; index: number };

export function paintNetworkGlyphs({
  canvas,
  width,
  height,
  ratio,
  model,
  input,
  phase,
  bias,
  lightBackground,
}: {
  canvas: HTMLCanvasElement;
  width: number;
  height: number;
  ratio: number;
  model: CourseModel;
  input: Point;
  phase: number;
  bias: boolean;
  lightBackground: string;
}): GlyphHit[] {
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  const ctx = canvas.getContext('2d');
  if (!ctx) return [];

  ctx.scale(ratio, ratio);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';

  const dark = document.documentElement.dataset.theme === 'dark';
  const bg = dark ? '#151515' : lightBackground;
  const ink = dark ? '#E8E8E2' : '#202630';
  const sub = dark ? '#BCBCB5' : '#505b6b';
  const dim = dark ? '#62625e' : '#8796aa';
  const idle = dark ? '#454541' : '#b3becd';

  const layout = computeNetworkGlyphLayout({ width, height, model, input, phase, bias });
  const radius = layout.radius;
  const hits: GlyphHit[] = [];

  for (const r of layout.routes) {
    ctx.font = '8px "Courier New", monospace';
    ctx.fillStyle = r.ready ? valueColor(r.weight) : idle;
    const start = r.ax + radius * 0.9;
    const end = r.bx - radius * 0.9;
    for (let i = 0; i < 18; i++) {
      const f = i / 17;
      const px = start + (end - start) * f;
      const py = r.ay + (r.by - r.ay) * (f * f * (3 - 2 * f));
      ctx.fillText(i % 3 === 1 ? '.' : r.by < r.ay ? '/' : r.by > r.ay ? '\\' : '-', px, py);
      if (phase === 1 && i === 10) ctx.fillText('>', px, py);
    }
    ctx.font = `${r.labelFontSize}px "Courier New", monospace`;
    ctx.fillStyle = r.ready ? sub : dim;
    ctx.fillText(r.labelText, r.labelX, r.labelY);
    hits.push({ x: r.labelX, y: r.labelY, index: r.index });
  }

  const shade = ' .:-=+*#%@';
  for (const n of layout.nodes) {
    const color = n.ready ? valueColor(n.value) : idle;
    const cw = radius / 8;
    const ch = radius / 5.2;
    ctx.font = `${layout.full ? 5.7 : 6}px "Courier New", monospace`;
    ctx.fillStyle = color;
    for (let row = -5; row <= 5; row++) {
      for (let col = -8; col <= 8; col++) {
        const nx = col / 8;
        const ny = row / 5;
        const dist = nx * nx + ny * ny;
        if (dist > 1) continue;
        const z = Math.sqrt(1 - dist);
        const light = Math.max(0, Math.min(1, 0.25 - 0.25 * nx - 0.22 * ny + 0.72 * z));
        ctx.fillText(shade[Math.round(light * (shade.length - 1))], n.cx + col * cw, n.cy + row * ch);
      }
    }
    const text = n.ready ? Number(n.value.toFixed(3)).toString() : '.';
    ctx.fillStyle = bg;
    ctx.fillRect(n.cx - text.length * 3.5 - 2, n.cy - 7, text.length * 7 + 4, 14);
    ctx.fillStyle = n.ready ? ink : dim;
    ctx.font = '11px "Courier New", monospace';
    ctx.fillText(text, n.cx, n.cy);
    ctx.font = `${n.nameFontSize}px "Courier New", monospace`;
    ctx.fillText(n.name, n.nameX, n.nameY);
    hits.push({ x: n.cx, y: n.cy, index: n.index });
  }

  for (const a of layout.annotations) {
    ctx.textAlign = a.align;
    ctx.font = `${a.fontSize}px "Courier New", monospace`;
    ctx.fillStyle = a.active ? sub : dim;
    ctx.fillText(a.text, a.x, a.y);
  }
  ctx.textAlign = 'center';
  return hits;
}
