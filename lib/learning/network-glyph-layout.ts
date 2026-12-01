import {coordinate,fmt,trace,type CourseModel,type Point} from './geometry-course.ts';

export type NodeLayout = {
  cx: number;
  cy: number;
  value: number;
  name: string;
  index: number;
  ready: boolean;
  nameX: number;
  nameY: number;
  nameFontSize: number;
};

export type RouteLayout = {
  ax: number;
  ay: number;
  bx: number;
  by: number;
  weight: number;
  name: string;
  index: number;
  ready: boolean;
  labelX: number;
  labelY: number;
  labelText: string;
  labelFontSize: number;
};

export type AnnotationLayout = {
  key: string;
  x: number;
  y: number;
  text: string;
  align: 'center' | 'left' | 'right';
  fontSize: number;
  active: boolean;
};

export type LabelBox = {
  key: string;
  text: string;
  left: number;
  right: number;
  top: number;
  bottom: number;
};

export type NetworkGlyphLayout = {
  width: number;
  height: number;
  full: boolean;
  compact: boolean;
  radius: number;
  nodes: NodeLayout[];
  routes: RouteLayout[];
  annotations: AnnotationLayout[];
  labelBoxes: LabelBox[];
};

const CHAR_WIDTH_FACTOR = 0.62;

function measureLabelBox(
  key: string,
  text: string,
  x: number,
  y: number,
  fontSize: number,
  align: 'center' | 'left' | 'right' = 'center',
): LabelBox {
  const width = text.length * fontSize * CHAR_WIDTH_FACTOR;
  const halfH = fontSize * 0.5;
  const left = align === 'left' ? x : align === 'right' ? x - width : x - width / 2;
  const right = left + width;
  return {
    key,
    text,
    left,
    right,
    top: y - halfH,
    bottom: y + halfH,
  };
}

function fmtShort(value: number, compact: boolean): string {
  const s = fmt(value);
  if (!compact || s.length <= 6) return s;
  return Number(value.toFixed(2)).toString();
}

export function computeNetworkGlyphLayout({
  width,
  height,
  model,
  input,
  phase,
  bias,
}: {
  width: number;
  height: number;
  model: CourseModel;
  input: Point;
  phase: number;
  bias: boolean;
}): NetworkGlyphLayout {
  const traceResult = trace(model, input);
  const full = model.activation === 'relu';
  const compact = width < 460;
  const x = coordinate(input[0]);
  const y = coordinate(input[1]);

  const radius = full
    ? compact
      ? Math.max(14, Math.min(18, Math.floor(Math.min(width / 19, height / 13.5))))
      : Math.min(24, Math.floor(height / 10))
    : compact
      ? Math.max(17, Math.min(22, Math.floor(width / 15)))
      : Math.min(27, Math.floor(height / 9));

  const outFont = compact ? 8.5 : 9;
  const outLabelOffset = radius + (compact ? 6 : 8);
  const rightReserve = outLabelOffset + 46;
  const outX = Math.min(width * (full ? 0.78 : 0.68), width - rightReserve);
  const inputX = Math.max(radius + 10, width * (full ? 0.11 : 0.17));
  const inY1 = height * 0.28;
  const inY2 = height * 0.72;
  const outY = height * 0.5;

  const nodes: NodeLayout[] = [];
  const routes: RouteLayout[] = [];
  const annotations: AnnotationLayout[] = [];
  const labelBoxes: LabelBox[] = [];

  const nameFontSize = compact ? 10 : 11;
  const routeFontSize = compact ? 9 : 10;

  const addNode = (cx: number, cy: number, value: number, name: string, index: number, ready: boolean) => {
    const nameOffset = radius + (compact ? 7 : 10);
    const nameY = Math.max(nameFontSize * 0.6 + 1, cy - nameOffset);
    nodes.push({ cx, cy, value, name, index, ready, nameX: cx, nameY, nameFontSize });
    labelBoxes.push(measureLabelBox(`node:${name}`, name, cx, nameY, nameFontSize, 'center'));
  };

  const addRoute = (
    key: string,
    ax: number,
    ay: number,
    bx: number,
    by: number,
    weight: number,
    name: string,
    index: number,
    ready: boolean,
    labelFrac = 0.5,
    yShift?: number,
  ) => {
    const start = ax + radius * 0.9;
    const end = bx - radius * 0.9;
    const labelX = start + (end - start) * labelFrac;
    const smooth = labelFrac * labelFrac * (3 - 2 * labelFrac);
    const lineY = ay + (by - ay) * smooth;
    const offset = yShift !== undefined ? yShift : by > ay ? -10 : 11;
    const labelY = Math.max(
      routeFontSize * 0.6 + 1,
      Math.min(height - routeFontSize * 0.6 - 1, lineY + offset),
    );
    const labelText = name ? `${name} ${fmtShort(weight, compact)}` : fmtShort(weight, compact);
    routes.push({
      ax,
      ay,
      bx,
      by,
      weight,
      name,
      index,
      ready,
      labelX,
      labelY,
      labelText,
      labelFontSize: routeFontSize,
    });
    labelBoxes.push(measureLabelBox(`route:${key}`, labelText, labelX, labelY, routeFontSize, 'center'));
  };

  if (full) {
    const hx = inputX + (outX - inputX) * (compact ? 0.44 : 0.43);
    const ys = [height * 0.19, height * 0.5, height * 0.81];

    addRoute('in1-h1', inputX, inY1, hx, ys[0], 1, '', 0, phase >= 1, 0.45, -10);
    addRoute('in2-h2', inputX, inY2, hx, ys[1], 1, '', 1, phase >= 1, 0.36, -10);
    addRoute('w1', inputX, inY1, hx, ys[2], model.hinge[0], 'w₁', 3, phase >= 1, 0.40, -10);
    addRoute('w2', inputX, inY2, hx, ys[2], model.hinge[1], 'w₂', 4, phase >= 1, 0.46, 11);

    const hiddenValues = [x, y, traceResult.h];
    hiddenValues.forEach((v, i) => {
      const cy = ys[i];
      const outFrac = i === 0 ? (compact ? 0.72 : 0.64) : i === 1 ? (compact ? 0.50 : 0.72) : compact ? 0.58 : 0.64;
      const outOffset = i === 0 ? (compact ? -13 : -11) : i === 1 ? -11 : 12;
      addRoute(
        `v${i + 1}`,
        hx,
        cy,
        outX,
        outY,
        i === 2 ? model.gain : model.linear[i],
        `v${i + 1}`,
        i === 2 ? 6 : i,
        phase >= 3,
        outFrac,
        outOffset,
      );
      addNode(hx, cy, i === 2 ? traceResult.a : v, i === 2 ? 'a' : `h${i + 1}`, i === 2 ? 5 : i, phase >= 1);

      const opLabel = i === 2 ? '[ReLU]' : '[Linear]';
      const valText = `h=${fmtShort(i === 2 ? traceResult.h : v, compact)}`;
      if (compact) {
        const opFont = 8;
        const text = `${opLabel} ${valText}`;
        const opY = Math.min(height - opFont * 0.6 - 1, cy + radius + 8);
        annotations.push({
          key: `h-op-${i}`,
          x: hx,
          y: opY,
          text,
          align: 'center',
          fontSize: opFont,
          active: phase >= 2,
        });
        labelBoxes.push(measureLabelBox(`ann:h-op-${i}`, text, hx, opY, opFont, 'center'));
      } else {
        const opFont = 9;
        const opX = hx + radius + 6;
        const line1Y = cy - (i === 1 ? 18 : 6);
        const line2Y = cy - (i === 1 ? 6 : -7);
        annotations.push(
          { key: `h-op-${i}`, x: opX, y: line1Y, text: opLabel, align: 'left', fontSize: opFont, active: phase >= 2 },
          { key: `h-val-${i}`, x: opX, y: line2Y, text: valText, align: 'left', fontSize: opFont, active: phase >= 2 },
        );
        labelBoxes.push(
          measureLabelBox(`ann:h-op-${i}`, opLabel, opX, line1Y, opFont, 'left'),
          measureLabelBox(`ann:h-val-${i}`, valText, opX, line2Y, opFont, 'left'),
        );
      }
    });
  } else {
    addRoute('w1', inputX, inY1, outX, outY, model.linear[0], 'w₁', 0, phase >= 1, 0.5, -12);
    addRoute('w2', inputX, inY2, outX, outY, model.linear[1], 'w₂', 1, phase >= 1, 0.5, 12);
  }

  addNode(inputX, inY1, x, 'x₁', 0, true);
  addNode(inputX, inY2, y, 'x₂', 1, true);
  addNode(outX, outY, traceResult.s, 's', 2, phase >= (full ? 3 : 2));

  const outLabelX = outX + outLabelOffset;
  annotations.push(
    { key: 'out-op', x: outLabelX, y: outY - 6, text: '[Linear]', align: 'left', fontSize: outFont, active: phase >= 3 },
    { key: 'out-fn', x: outLabelX, y: outY + 7, text: 'f(z)=z', align: 'left', fontSize: outFont, active: phase >= 3 },
  );
  labelBoxes.push(
    measureLabelBox('ann:out-op', '[Linear]', outLabelX, outY - 6, outFont, 'left'),
    measureLabelBox('ann:out-fn', 'f(z)=z', outLabelX, outY + 7, outFont, 'left'),
  );

  if (bias) {
    const biasText = `+ ${full ? 'b₀' : 'b'} ${fmtShort(model.linear[2], compact)}`;
    const biasY = Math.min(height - outFont * 0.6 - 1, outY + radius + (compact ? 12 : 16));
    annotations.push({
      key: 'out-bias',
      x: outX,
      y: biasY,
      text: biasText,
      align: 'center',
      fontSize: outFont,
      active: phase >= 3,
    });
    labelBoxes.push(measureLabelBox('ann:out-bias', biasText, outX, biasY, outFont, 'center'));
  }

  return { width, height, full, compact, radius, nodes, routes, annotations, labelBoxes };
}
