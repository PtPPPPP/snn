import test from 'node:test';
import assert from 'node:assert/strict';
import { computeNetworkGlyphLayout } from '../lib/learning/network-glyph-layout.ts';
import { buildNetworkGlyphSvgScene } from '../lib/learning/render-network-glyphs.ts';

const models = [
  { name: 'homepage-relu', model: { linear: [1, 1, -0.5], hinge: [1, 1, -1], gain: -2, activation: 'relu' }, input: [0.75, 0.625] },
  { name: 'course-relu-decimals', model: { linear: [-0.625, 0.375, -0.125], hinge: [1.25, -0.75, 0.5], gain: -1.5, activation: 'relu' }, input: [0.25, 0.75] },
  { name: 'course-linear', model: { linear: [1.5, -0.75, 0.25], hinge: [1, 1, 0], gain: 0, activation: 'linear' }, input: [0.75, 0.625] },
];

const sizes = [
  [260, 210],
  [300, 210],
  [340, 240], // 844x390 landscape homepage canvas
  [380, 240],
  [420, 240],
  [460, 240],
  [520, 240],
  [540, 240],
  [680, 240],
  [340, 260],
];

function overlaps(a, b, pad = 0.5) {
  return !(
    a.right + pad <= b.left ||
    b.right + pad <= a.left ||
    a.bottom + pad <= b.top ||
    b.bottom + pad <= a.top
  );
}

function hitsCircle(box, cx, cy, r) {
  const nearestX = Math.max(box.left, Math.min(cx, box.right));
  const nearestY = Math.max(box.top, Math.min(cy, box.bottom));
  const dx = nearestX - cx;
  const dy = nearestY - cy;
  return dx * dx + dy * dy < (r - 1) * (r - 1);
}

test('network glyph labels stay inside canvas and never collide across mobile and desktop widths', () => {
  for (const { name, model, input } of models) {
    for (const [width, height] of sizes) {
      const layout = computeNetworkGlyphLayout({ width, height, model, input, phase: 4, bias: true });
      const ctx = `${name} @ ${width}x${height} (r=${layout.radius}, compact=${layout.compact})`;

      for (const box of layout.labelBoxes) {
        assert.ok(box.left >= 0, `${ctx}: ${box.key} clipped left (${box.left})`);
        assert.ok(box.right <= width, `${ctx}: ${box.key} clipped right (${box.right} > ${width})`);
        assert.ok(box.top >= 0, `${ctx}: ${box.key} clipped top (${box.top})`);
        assert.ok(box.bottom <= height, `${ctx}: ${box.key} clipped bottom (${box.bottom} > ${height})`);

        for (const node of layout.nodes) {
          assert.ok(
            !hitsCircle(box, node.cx, node.cy, layout.radius),
            `${ctx}: ${box.key} (${box.text}) intersects node ${node.name}`,
          );
        }
      }

      for (let i = 0; i < layout.labelBoxes.length; i++) {
        for (let j = i + 1; j < layout.labelBoxes.length; j++) {
          const a = layout.labelBoxes[i];
          const b = layout.labelBoxes[j];
          assert.ok(
            !overlaps(a, b, 0.5),
            `${ctx}: ${a.key} ("${a.text}" [${a.left.toFixed(1)}..${a.right.toFixed(1)}, ${a.top.toFixed(1)}..${a.bottom.toFixed(1)}]) overlaps ${b.key} ("${b.text}" [${b.left.toFixed(1)}..${b.right.toFixed(1)}, ${b.top.toFixed(1)}..${b.bottom.toFixed(1)}])`,
          );
        }
      }
    }
  }
});

test('buildNetworkGlyphSvgScene produces aligned SVG glyph coordinates for desktop and mobile', () => {
  const { model, input } = models[0];
  for (const [width, height] of [[520, 240], [340, 260]]) {
    const scene = buildNetworkGlyphSvgScene({ width, height, model, input, phase: 4, bias: true });
    assert.equal(scene.nodes.length, 6);
    assert.equal(scene.routes.length, 7);
    assert.equal(scene.hits.length, 13);
    assert.ok(scene.sphereRows.length > 0);
    for (const row of scene.sphereRows) {
      assert.equal(row.chars.includes(' '), false);
      assert.equal(row.xs.split(' ').length, row.chars.length);
    }
    for (const route of scene.routes) {
      assert.equal(route.xs.split(' ').length, route.chars.length);
      assert.equal(route.ys.split(' ').length, route.chars.length);
    }
  }
});
