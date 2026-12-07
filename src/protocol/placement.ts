/**
 * Line feed content's rectangle, reserved rows, order and blending (RFC 8.2 to 8.4): what a `c` asks for, and
 * where it lies once the terminal knows its anchor row, its end row, the pane and the page's natural size.
 * Pure functions: src/segment-manager.ts places content by them, the renderer's content layers read the cells
 * they cover, and the clients reserve rows by the same rule.
 */
import type { DrawMask, Scale } from '../canvas/types';
import { parseBlendKeys, parseMask } from '../canvas/keys';
import { type Edge, edge, type KeyValue } from './wire';
import { FREE_SIDE_MAX_PX } from './limits';

export type { Edge } from './wire';

/** Where content lies (RFC 8.2), whether it reserves rows (8.3) and its order (8.4). */
export interface Placement {
  /** Rows of its span and columns of the pane, inclusive; null: a free side (its page's natural size). */
  ct: Edge | null;
  cb: Edge | null;
  cl: Edge | null;
  cr: Edge | null;
  /** nr: the program prints no line feeds for it. */
  noReserve: boolean;
  /** ov: drawn over the text; otherwise under it. */
  over: boolean;
}

/** How content blends with the text (RFC 8.4): a texture's keys (9.3) with its rectangle for its cells. */
export interface Blend {
  /** Under the text only: the cells whose stored background is transparent over the content (9.7.1). */
  mask: DrawMask;
  noFg: boolean;
  tint: boolean;
  scale: Scale;
  /** Horizontal l/c/r, then vertical t/c/b. */
  justify: string;
}

const START = (n: number): Edge => ({ from: 'start', n });
const END = (n: number): Edge => ({ from: 'end', n });

/** The defaults per side (RFC 8.2): `ct=0`, `cl=0`, `cr=-0`; `cb` has none. */
export const DEFAULT_BLEND: Blend = { mask: { kind: 'any' }, noFg: false, tint: false, scale: 'fit', justify: 'cc' };

/** What `cb=rows-1` with every other key at its default places: today's `h=rows`, and old carried content. */
export function placementOfRows(rows: number): Placement {
  return { ct: START(0), cb: START(Math.max(1, rows) - 1), cl: START(0), cr: END(0), noReserve: false, over: false };
}

/** Whether `a` may be the upper (or left) side of `b` before either resolves (RFC 8.2's static errors). */
function staticOrder(a: Edge | null, b: Edge | null): boolean {
  if (!a || !b) return true;
  if (a.from === b.from) return a.from === 'start' ? a.n <= b.n : a.n >= b.n;
  // From the end above one from the anchor would cross as soon as the program prints.
  return a.from === 'start';
}

/** One edge key: absent takes its default, an empty value is free; undefined when malformed. */
function edgeKey(keys: ReadonlyMap<string, KeyValue>, key: string, fallback: Edge): Edge | null | undefined {
  return keys.has(key) ? edge(keys.get(key)) : fallback;
}

/** A `c`'s placement (RFC 8.2, 8.3, 8.4), or null when malformed: `cb` missing, an edge malformed, a static error. */
export function parsePlacement(keys: ReadonlyMap<string, KeyValue>): Placement | null {
  if (!keys.has('cb')) return null;
  const cb = edge(keys.get('cb'));
  const ct = edgeKey(keys, 'ct', START(0));
  const cl = edgeKey(keys, 'cl', START(0));
  const cr = edgeKey(keys, 'cr', END(0));
  if (cb === undefined || ct === undefined || cl === undefined || cr === undefined) return null;
  if (!staticOrder(ct, cb) || !staticOrder(cl, cr)) return null;
  for (const flag of ['nr', 'ov']) if (keys.has(flag) && keys.get(flag) !== true) return null;
  return { ct, cb, cl, cr, noReserve: keys.has('nr'), over: keys.has('ov') };
}

/** A `c`'s blending (RFC 8.4), the `td` parsers' (9.3); null when one is malformed. `ed` is accepted and ignored. */
export function parseBlend(keys: ReadonlyMap<string, KeyValue>): Blend | null {
  const out: Blend = { ...DEFAULT_BLEND };
  if (keys.has('m')) {
    const mask = parseMask(keys.get('m'));
    if (!mask) return null;
    out.mask = mask;
  }
  const rest = parseBlendKeys(keys);
  if (!rest) return null;
  if (rest.noFg) out.noFg = true;
  if (rest.tint) out.tint = out.noFg = true; // tn implies nf (9.7.4)
  if (rest.scale) out.scale = rest.scale;
  if (rest.justify) out.justify = rest.justify;
  return out;
}

/** Content whose rows follow the program's output (a row edge counted from the end, RFC 8.2). */
export function endTied(p: Placement): boolean {
  return p.ct?.from === 'end' || p.cb?.from === 'end';
}

/** Both row edges count from the end: its anchor leaving the scrollback does not remove it (RFC 8.7). */
export function endOnly(p: Placement): boolean {
  return p.ct?.from === 'end' && p.cb?.from === 'end';
}

/**
 * The line feeds the program prints after `c` (RFC 8.3): `cb + 1` when both row edges count from the anchor and it
 * has no `nr`, else none (end-tied, a free side).
 */
export function reserved(p: Placement): number {
  if (p.noReserve || p.ct?.from !== 'start' || p.cb?.from !== 'start') return 0;
  return p.cb.n + 1;
}

/** A page's natural size (RFC 8.2), CSS px: what it states (setSize) or, else, what its document measures. */
export interface Natural {
  width: number | null;
  height: number | null;
  /** Sides the page stated, which `a` and `j` scale; a measured side is laid out at the rectangle's extent. */
  statedWidth: boolean;
  statedHeight: boolean;
}

interface ResolveInput {
  /** The anchor row and the end row, buffer lines. */
  anchor: number;
  end: number;
  cols: number;
  /** The cell's CSS size. */
  cell: { width: number; height: number };
  /** The pane's screen, CSS px: a free side's cap is the larger of it and FREE_SIDE_MAX_PX. */
  screen: { width: number; height: number };
  natural?: Natural | null;
  blend?: Pick<Blend, 'scale' | 'justify'>;
}

/** Where content lies, in CSS px from the top of buffer line 0 and the pane's left edge. */
export interface Resolved {
  top: number;
  left: number;
  width: number;
  height: number;
  /** The buffer lines and columns any part of it covers, inclusive (RFC 8.4: partial cells count). */
  lines: [number, number];
  columns: [number, number];
  /** False for a resolved error (`ct` below `cb`, columns crossed): live, not shown (RFC 8.2). */
  ok: boolean;
  /** The page as laid out (CSS px) and how it is scaled and placed in the rectangle (`a`, `j`). */
  page: { width: number; height: number; x: number; y: number; sx: number; sy: number };
}

const JUSTIFY: Record<string, number> = { l: 0, t: 0, c: 0.5, r: 1, b: 1 };

/** A free extent's bounds (RFC 8.2, 3.8): at least 1 CSS px, at most the cap or the pane's extent if more. */
function capped(extent: number, pane: number): number {
  return Math.min(Math.max(extent, 1), Math.max(FREE_SIDE_MAX_PX, pane));
}

/**
 * The rectangle (RFC 8.2): rows `row(+n) = A + n`, `row(-n) = max(A, E - n)`; columns `n` and `C - 1 - n`, each
 * inclusive; a free side the page's natural extent from the other side (from row 0 or column 0 with both free).
 */
export function resolve(p: Placement, input: ResolveInput): Resolved {
  const { anchor, end, cols, cell, screen } = input;
  const natural = input.natural ?? null;
  const blend = input.blend ?? DEFAULT_BLEND;
  const row = (e: Edge) => (e.from === 'start' ? anchor + e.n : Math.max(anchor, end - e.n));
  const column = (e: Edge) => (e.from === 'start' ? e.n : cols - 1 - e.n);
  const top = p.ct ? row(p.ct) * cell.height : null;
  const bottom = p.cb ? (row(p.cb) + 1) * cell.height : null;
  const left = p.cl ? column(p.cl) * cell.width : null;
  const right = p.cr ? (column(p.cr) + 1) * cell.width : null;
  const freeH = top === null || bottom === null;
  const freeW = left === null || right === null;
  // The page's own size: what it states, else on a constrained axis the rectangle's extent, on a free one measured.
  const pageW = (constrained: number | null) => (natural?.statedWidth && natural.width ? natural.width : constrained ?? natural?.width ?? screen.width);
  const pageH = (constrained: number | null) => (natural?.statedHeight && natural.height ? natural.height : constrained ?? natural?.height ?? cell.height);
  const w = pageW(freeW ? null : right! - left!);
  const h = pageH(freeH ? null : bottom! - top!);
  // The scale of each axis: a free axis takes the constrained one's (fit, fill), or 1 (stretch, or both free).
  let sx = 1;
  let sy = 1;
  if (!freeW && !freeH) {
    const W = right! - left!;
    const H = bottom! - top!;
    if (blend.scale === 'stretch') {
      sx = W / w;
      sy = H / h;
    } else {
      sx = sy = (blend.scale === 'fill' ? Math.max : Math.min)(W / w, H / h);
    }
  } else if (!freeW) {
    sx = (right! - left!) / w;
    sy = blend.scale === 'stretch' ? 1 : sx;
  } else if (!freeH) {
    sy = (bottom! - top!) / h;
    sx = blend.scale === 'stretch' ? 1 : sy;
  }
  const extentW = capped(w * sx, screen.width);
  const extentH = capped(h * sy, screen.height);
  const [x0, x1] = axis(left, right, extentW, 0);
  const [y0, y1] = axis(top, bottom, extentH, anchor * cell.height);
  const width = x1 - x0;
  const height = y1 - y0;
  // A free axis's extent is capped: the page's image is clipped to it, never squeezed.
  const jx = JUSTIFY[blend.justify[0] ?? 'c'] ?? 0.5;
  const jy = JUSTIFY[blend.justify[1] ?? 'c'] ?? 0.5;
  const x = freeW ? 0 : (width - w * sx) * jx;
  const y = freeH ? 0 : (height - h * sy) * jy;
  const ok = width > 0 && height > 0;
  return {
    top: y0, left: x0, width, height, ok,
    lines: [Math.floor(y0 / cell.height + 1e-9), Math.ceil(y1 / cell.height - 1e-9) - 1],
    columns: [Math.floor(x0 / cell.width + 1e-9), Math.ceil(x1 / cell.width - 1e-9) - 1],
    page: { width: w, height: h, x, y, sx, sy },
  };
}

/** One axis: both ends given, or one end and the extent, or from `origin` the extent long. */
function axis(start: number | null, end: number | null, extent: number, origin: number): [number, number] {
  if (start !== null && end !== null) return [start, end];
  if (start !== null) return [start, start + extent];
  if (end !== null) return [end - extent, end];
  return [origin, origin + extent];
}

/**
 * The viewport cells content covers, as [row, firstCol, lastCol] runs (RFC 8.4: a cell any part of which counts);
 * the renderer's cover (SegmentManager.contentCover) is built by the same rule.
 * @internal Exported for its tests.
 */
export function coverage(r: Resolved, viewportY: number, rows: number, cols: number): [number, number, number][] {
  if (!r.ok) return [];
  const out: [number, number, number][] = [];
  const first = Math.max(r.lines[0], viewportY);
  const last = Math.min(r.lines[1], viewportY + rows - 1);
  const c0 = Math.max(r.columns[0], 0);
  const c1 = Math.min(r.columns[1], cols - 1);
  if (c0 > c1) return out;
  for (let line = first; line <= last; line++) out.push([line - viewportY, c0, c1]);
  return out;
}
