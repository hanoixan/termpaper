/**
 * Termpaper canvas mode (RFC 9.7.2, 9.7.5): the compositor's arithmetic.
 * TextureRenderer's fragment shader mirrors wrapAxis, sourcePoint and taps.
 */

export type EdgeMode = 'c' | 't';
export type ScaleMode = 'fit' | 'fill' | 'stretch';

/** The image's scale and offset inside the texture's rectangle, in device pixels. */
export interface IPlacement {
  sx: number;
  sy: number;
  ox: number;
  oy: number;
}

/** RFC 9.7.2: scale a w × h source into a rectW × rectH rectangle, then justify it ("lt" … "rb"). */
export function placement(rectW: number, rectH: number, w: number, h: number, scale: ScaleMode, justify: string): IPlacement {
  let sx: number;
  let sy: number;
  if (scale === 'stretch') {
    sx = rectW / w;
    sy = rectH / h;
  } else {
    sx = sy = scale === 'fit' ? Math.min(rectW / w, rectH / h) : Math.max(rectW / w, rectH / h);
  }
  const free = (space: number, used: number, j: string, start: string, end: string): number =>
    j === start ? 0 : j === end ? space - used : (space - used) / 2;
  return { sx, sy, ox: free(rectW, w * sx, justify.charAt(0), 'l', 'r'), oy: free(rectH, h * sy, justify.charAt(1), 't', 'b') };
}

/** One axis of an edge mode: tile is a floor modulo; clamp clamps into [0, size]. */
export function wrapAxis(p: number, size: number, mode: EdgeMode): number {
  return mode === 't' ? p - size * Math.floor(p / size) : Math.min(Math.max(p, 0), size);
}

/** The source position (in source pixels) under a rectangle point, or null where the image does not reach. */
export function sourcePoint(px: number, py: number, place: IPlacement, w: number, h: number): [number, number] | null {
  const u = (px - place.ox) / place.sx;
  const v = (py - place.oy) / place.sy;
  return u < 0 || v < 0 || u > w || v > h ? null : [u, v];
}

/**
 * Bilinear taps along one axis of a source rectangle `size` texels wide:
 * [first texel, second texel, weight of the second]. Both texels are inside
 * [0, size): wrapped when tiling, clamped otherwise (RFC 9.7.5).
 */
export function taps(u: number, size: number, mode: EdgeMode): [number, number, number] {
  const t = u - 0.5;
  const i = Math.floor(t);
  const inside = (k: number): number => (mode === 't' ? ((k % size) + size) % size : Math.min(Math.max(k, 0), size - 1));
  return [inside(i), inside(i + 1), t - i];
}

/** Bound cells that draw as one piece: same handle, offsets continuing one another. */
export interface IRegion {
  handle: number;
  /** Row offset minus the cell's row, and column offset minus its column: equal for every cell. */
  dr: number;
  dc: number;
  /** Viewport cells, as x, y pairs. */
  cells: number[];
}

/** Group the viewport's bound cells (3 ints per cell: handle, row offset, column offset; handle 0 = unbound). */
export function buildRegions(bindings: Int32Array, cols: number, rows: number): IRegion[] {
  const seen = new Uint8Array(cols * rows);
  const regions: IRegion[] = [];
  // A cell past the end of `bindings` (a caller's mistake) reads as unbound.
  const binding = (i: number): number => bindings[i] ?? 0;
  for (let start = 0; start < cols * rows; start++) {
    const handle = binding(start * 3);
    if (seen[start] || handle === 0) continue;
    const dr = binding(start * 3 + 1) - Math.floor(start / cols);
    const dc = binding(start * 3 + 2) - (start % cols);
    const cells: number[] = [];
    const stack = [start];
    seen[start] = 1;
    while (stack.length) {
      const i = stack.pop()!;
      const x = i % cols;
      const y = Math.floor(i / cols);
      cells.push(x, y);
      for (const [nx, ny] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]] as const) {
        if (nx < 0 || ny < 0 || nx >= cols || ny >= rows) continue;
        const j = ny * cols + nx;
        if (seen[j] || binding(j * 3) !== handle || binding(j * 3 + 1) - ny !== dr || binding(j * 3 + 2) - nx !== dc) continue;
        seen[j] = 1;
        stack.push(j);
      }
    }
    regions.push({ handle, dr, dc, cells });
  }
  return regions;
}

export function regionKey(region: IRegion): string {
  return `${region.handle}:${region.dr}:${region.dc}:${region.cells.join(',')}`;
}

export interface IMesh {
  /** Device pixels, two per vertex. */
  positions: Float32Array;
  /** The vertex's corner in the texture's unwrapped rectangle, in cells (column, row). */
  rect: Float32Array;
  indices: Uint32Array;
}

/**
 * One indexed grid mesh per region. Cells share the vertices at their common
 * corners, and every edge is computed once from its integer index, so
 * neighbouring cells meet exactly (RFC 9.7.5).
 */
export function buildMesh(region: IRegion, cellW: number, cellH: number): IMesh {
  const index = new Map<number, number>();
  const positions: number[] = [];
  const rect: number[] = [];
  const indices: number[] = [];
  const vertex = (x: number, y: number): number => {
    const key = y * 65536 + x;
    let i = index.get(key);
    if (i === undefined) {
      i = positions.length / 2;
      index.set(key, i);
      positions.push(x * cellW, y * cellH);
      rect.push(x + region.dc, y + region.dr);
    }
    return i;
  };
  const { cells } = region;
  for (let k = 0; k + 1 < cells.length; k += 2) {
    const x = cells[k]!; // k + 1 < cells.length
    const y = cells[k + 1]!;
    const a = vertex(x, y);
    const b = vertex(x + 1, y);
    const c = vertex(x, y + 1);
    const d = vertex(x + 1, y + 1);
    indices.push(a, b, c, b, d, c);
  }
  return { positions: new Float32Array(positions), rect: new Float32Array(rect), indices: new Uint32Array(indices) };
}
