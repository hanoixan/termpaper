// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { placement } from 'xterm-webgl/canvas/Geometry';
import { canvasPoint } from '../../src/canvas/input';
import type { Scale } from '../../src/canvas/types';

const CW = 8;
const CH = 16;
const base = { x: 5, y: 7, w: 30, h: 12, rows: 3, cols: 5 };

describe('canvasPoint (RFC 9.11): the compositor\'s placement, inverted', () => {
  const cases: [Scale, string, string][] = [];
  for (const scale of ['fit', 'fill', 'stretch'] as Scale[]) {
    for (const justify of ['lt', 'cc', 'rb', 'lb']) for (const edges of ['cc', 'tt', 'tc']) cases.push([scale, justify, edges]);
  }

  it.each(cases)('%s, justified %s, edges %s: the point a source pixel is drawn at maps back to it', (scale, justify, edges) => {
    const def = { ...base, scale, justify, edges };
    const rectW = def.cols * CW;
    const rectH = def.rows * CH;
    const place = placement(rectW, rectH, def.w, def.h, scale, justify);
    for (const [u, v] of [[0.5, 0.5], [15.25, 6], [29.5, 11.5], [7, 3]]) {
      const px = place.ox + u * place.sx;
      const py = place.oy + v * place.sy;
      if (px < 0 || py < 0 || px >= rectW || py >= rectH) continue; // cropped by fill: never drawn
      const want = [expect.closeTo(5 + u, 6), expect.closeTo(7 + v, 6)];
      expect(canvasPoint(def, px, py, CW, CH)).toEqual(want);
      // A tiled axis repeats the rectangle: the same pixel one, two and minus one rectangles away.
      for (const k of [1, 2, -1]) {
        const qx = edges[0] === 't' ? px + k * rectW : px;
        const qy = edges[1] === 't' ? py + k * rectH : py;
        if (qx !== px || qy !== py) expect(canvasPoint(def, qx, qy, CW, CH)).toEqual(want);
      }
    }
  });

  it('gives null in a gap left by fit, unless clamped, which takes the nearest source edge', () => {
    // A 32 × 32 rectangle; the 80 × 10 source fits as 32 × 4, 14 px from the top.
    const def = { ...base, w: 80, h: 10, rows: 2, cols: 4, scale: 'fit' as Scale, justify: 'cc', edges: 'cc' };
    expect(canvasPoint(def, 16, 2, CW, CH)).toBeNull();
    expect(canvasPoint(def, 16, 2, CW, CH, true)).toEqual([45, 7]);
    expect(canvasPoint(def, 16, 30, CW, CH, true)).toEqual([45, 17]);
  });

  it('clamps a point outside a clamped rectangle to the rectangle\'s edge', () => {
    const def = { ...base, scale: 'stretch' as Scale, justify: 'cc', edges: 'cc' };
    expect(canvasPoint(def, -10, 100, CW, CH)).toEqual([5, 19]);
  });
});
