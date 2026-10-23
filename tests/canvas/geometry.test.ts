// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { buildMesh, buildRegions, placement, sourcePoint, taps, wrapAxis } from 'xterm-webgl/canvas/Geometry';

function bindings(cols: number, rows: number, cells: [number, number, number, number, number][]): Int32Array {
  const b = new Int32Array(cols * rows * 3);
  for (const [x, y, h, r, c] of cells) b.set([h, r, c], (y * cols + x) * 3);
  return b;
}

describe('placement (RFC 9.7.2)', () => {
  it('fits, fills and stretches, centred by default', () => {
    expect(placement(80, 40, 100, 100, 'fit', 'cc')).toEqual({ sx: 0.4, sy: 0.4, ox: 20, oy: 0 });
    expect(placement(80, 40, 100, 100, 'fill', 'cc')).toEqual({ sx: 0.8, sy: 0.8, ox: 0, oy: -20 });
    expect(placement(80, 40, 100, 100, 'stretch', 'cc')).toEqual({ sx: 0.8, sy: 0.4, ox: 0, oy: 0 });
  });

  it('justifies left, right, top and bottom', () => {
    expect(placement(80, 40, 100, 100, 'fit', 'lt')).toMatchObject({ ox: 0, oy: 0 });
    expect(placement(80, 40, 100, 100, 'fit', 'rb')).toMatchObject({ ox: 40, oy: 0 });
    expect(placement(80, 40, 100, 100, 'fill', 'cb')).toMatchObject({ oy: -40 });
  });
});

describe('edge modes, per axis (RFC 9.7.2)', () => {
  it('tiles by floor modulo, also at negative positions', () => {
    expect(wrapAxis(5, 4, 't')).toBe(1);
    expect(wrapAxis(-0.5, 4, 't')).toBe(3.5);
    expect(wrapAxis(-4, 4, 't')).toBe(0);
  });

  it('clamps into the rectangle', () => {
    expect(wrapAxis(-3, 4, 'c')).toBe(0);
    expect(wrapAxis(9, 4, 'c')).toBe(4);
    expect(wrapAxis(2.5, 4, 'c')).toBe(2.5);
  });
});

describe('sampling', () => {
  it('maps a rectangle point to a source pixel, or nothing in a gap that fit leaves', () => {
    const place = placement(80, 40, 100, 100, 'fit', 'cc');
    expect(sourcePoint(40, 20, place, 100, 100)).toEqual([50, 50]);
    expect(sourcePoint(10, 20, place, 100, 100)).toBeNull();
  });

  it('keeps bilinear taps inside the source rectangle: clamped, or wrapped when tiling', () => {
    expect(taps(0.2, 4, 'c')).toEqual([0, 0, expect.closeTo(0.7)]);
    expect(taps(0.2, 4, 't')).toEqual([3, 0, expect.closeTo(0.7)]);
    expect(taps(3.9, 4, 'c')).toEqual([3, 3, expect.closeTo(0.4)]);
    expect(taps(3.9, 4, 't')).toEqual([3, 0, expect.closeTo(0.4)]);
    for (let u = -2; u < 6; u += 0.13) {
      for (const mode of ['c', 't'] as const) {
        const [a, b] = taps(u, 4, mode);
        expect(a >= 0 && a < 4 && b >= 0 && b < 4).toBe(true);
      }
    }
  });
});

describe('regions and meshes (RFC 9.7.5)', () => {
  it('joins 4-connected cells whose offsets continue, and only those', () => {
    const b = bindings(4, 2, [
      [0, 0, 7, 0, 0], [1, 0, 7, 0, 1], [0, 1, 7, 1, 0], [1, 1, 7, 1, 1],   // one 2×2 region
      [3, 0, 7, 0, 0],                                                     // same texture, separate draw
      [3, 1, 8, 1, 0],                                                     // another texture
    ]);
    const regions = buildRegions(b, 4, 2);
    expect(regions.map((r) => [r.handle, r.cells.length / 2])).toEqual([[7, 4], [7, 1], [8, 1]]);
    expect(regions[1]).toMatchObject({ dr: 0, dc: -3 });
  });

  it('builds one mesh whose neighbouring cells share their corner vertices', () => {
    const [region] = buildRegions(bindings(2, 2, [[0, 0, 7, 0, 0], [1, 0, 7, 0, 1], [0, 1, 7, 1, 0], [1, 1, 7, 1, 1]]), 2, 2);
    const mesh = buildMesh(region, 9, 17);
    expect(mesh.positions.length / 2).toBe(9);
    expect(mesh.indices.length).toBe(24);
    const vertex = (i: number) => [mesh.positions[2 * i], mesh.positions[2 * i + 1], mesh.rect[2 * i], mesh.rect[2 * i + 1]];
    const all = [...Array(9).keys()].map(vertex);
    expect(all).toContainEqual([9, 17, 1, 1]);
    expect(new Set(all.map((v) => v.join())).size).toBe(9);
  });

  it('computes every edge from its integer index, so neighbours meet exactly at any cell size', () => {
    for (const cellW of [7, 8.4, 9.333, 12.5]) {
      const [region] = buildRegions(bindings(40, 1, [...Array(40).keys()].map((x) => [x, 0, 1, 0, x] as [number, number, number, number, number])), 40, 1);
      const mesh = buildMesh(region, cellW, 10);
      const xs = new Set<number>();
      for (let i = 0; i < mesh.positions.length; i += 2) xs.add(mesh.positions[i]);
      expect(xs.size).toBe(41);
    }
  });
});
