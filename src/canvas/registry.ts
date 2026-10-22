import type { DrawMask, DrawPen, Scale } from './types';
import { MAX_TEXTURES } from '../protocol/limits';

/** What the registry needs of a canvas. The canvas host's records satisfy it. */
export interface CanvasRef {
  readonly id: number;
  readonly width: number;
  readonly height: number;
}

export interface TextureKeys<C extends CanvasRef> {
  canvas?: C;
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  rows?: number;
  cols?: number;
  /** g=<cols>x<rows>. */
  grid?: [number, number];
  mask?: DrawMask;
  noFg?: true;
  tint?: true;
  interactive?: true;
  scale?: Scale;
  /** Two letters, horizontal then vertical. */
  justify?: string;
  /** Two letters, horizontal then vertical. */
  edges?: string;
}

/** td keys as parsed, before the canvas id is resolved to a canvas. */
export type TextureOptions = Omit<TextureKeys<CanvasRef>, 'canvas'>;

/** Consecutive ids cut from one source rectangle (RFC 9.3.2). A texture without g is a grid of one. */
export interface Grid {
  readonly scope: number;
  first: number;
  cols: number;
  rows: number;
  rect: [number, number, number, number];
  ids: number[];
}

export interface TextureDef<C extends CanvasRef> {
  readonly handle: number;
  readonly scope: number;
  readonly id: number;
  canvas: C;
  x: number;
  y: number;
  w: number;
  h: number;
  rows: number;
  cols: number;
  mask: DrawMask;
  noFg: boolean;
  tint: boolean;
  interactive: boolean;
  scale: Scale;
  justify: string;
  edges: string;
  grid: Grid;
}

/** RFC 3.8: texture definitions per pane, across scopes. */
export { MAX_TEXTURES } from '../protocol/limits';

/** What a td did (RFC 9.3): defined (or updated, or cut), ignored as malformed, or refused because the pane holds MAX_TEXTURES (RFC 3.8). */
export type DefineResult = 'defined' | 'ignored' | 'full';

const key = (scope: number, t: number) => `${scope}:${t}`;
const ANY: DrawMask = { kind: 'any' };

/**
 * One pane's textures (spec 2.1). Cells hold handles, never ids: a handle is
 * never reused, a td update changes its definition in place, and a released
 * definition is kept (an orphan) while cells may still draw it.
 */
export class TextureRegistry<C extends CanvasRef> {
  private nextHandle = 1;
  private readonly defs = new Map<number, TextureDef<C>>();
  private readonly ids = new Map<string, TextureDef<C>>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly max = MAX_TEXTURES) {}

  /** Live definitions. */
  get size(): number {
    return this.ids.size;
  }

  get(handle: number): TextureDef<C> | undefined {
    return this.defs.get(handle);
  }

  lookup(scope: number, t: number): TextureDef<C> | undefined {
    return this.ids.get(key(scope, t));
  }

  onChange(listener: () => void): { dispose(): void } {
    this.listeners.add(listener);
    return { dispose: () => this.listeners.delete(listener) };
  }

  /** td (RFC 9.3): define, update or cut. */
  define(scope: number, t: number, keys: TextureKeys<C>): DefineResult {
    const result = keys.grid ? this.cut(scope, t, keys) : this.single(scope, t, keys);
    if (result === 'defined') this.changed();
    return result;
  }

  release(scope: number, t: number, n = 1): void {
    for (let id = t; id < t + n && id <= 65535; id++) this.ids.delete(key(scope, id));
    this.changed();
  }

  releaseScope(scope: number): void {
    for (const [k, def] of this.ids) if (def.scope === scope) this.ids.delete(k);
    this.changed();
  }

  pen(scope: number, t: number, offset: [number, number]): DrawPen | undefined {
    const def = this.lookup(scope, t);
    return def && { handle: def.handle, mask: def.mask, offset };
  }

  /** A glyph pen (RFC 9.4): texture t + (cp − base), for ids still in t's grid. */
  glyphPen(scope: number, t: number, base: number, count?: number): DrawPen | undefined {
    const def = this.lookup(scope, t);
    if (!def) return undefined;
    const grid = def.grid;
    const handles: number[] = [];
    const masks: DrawMask[] = [];
    for (const id of grid.ids.slice(grid.ids.indexOf(t))) {
      const member = this.lookup(scope, id);
      const inGrid = member !== undefined && member.grid === grid;
      handles.push(inGrid ? member.handle : 0);
      masks.push(inGrid ? member.mask : ANY);
    }
    return { handle: def.handle, mask: def.mask, offset: [0, 0], glyph: { base, count, handles, masks } };
  }

  /** After a canvas shrinks: clip every rectangle that samples it. */
  clip(canvas: C): void {
    for (const def of this.defs.values()) if (def.canvas === canvas) clipRect(def);
    this.changed();
  }

  /** Drop released definitions that no cell uses (spec 2.5). */
  sweep(inUse: ReadonlySet<number>): void {
    for (const [handle, def] of this.defs) {
      if (this.ids.get(key(def.scope, def.id)) !== def && !inUse.has(handle)) this.defs.delete(handle);
    }
  }

  canvasesInUse(): Set<C> {
    return new Set([...this.defs.values()].map((def) => def.canvas));
  }

  /** Every handle, live or released, whose texture samples `canvas`: the cells an l=r canvas leaves (spec 2.1). */
  handlesOf(canvas: C): Set<number> {
    const handles = new Set<number>();
    for (const def of this.defs.values()) if (def.canvas === canvas) handles.add(def.handle);
    return handles;
  }

  private single(scope: number, t: number, keys: TextureKeys<C>): DefineResult {
    const existing = this.lookup(scope, t);
    if (existing) {
      this.apply(existing, keys);
      return 'defined';
    }
    if (!keys.canvas) return 'ignored';
    if (this.ids.size >= this.max) return 'full';
    const grid: Grid = { scope, first: t, cols: 1, rows: 1, rect: [0, 0, 0, 0], ids: [t] };
    const def = this.create(scope, t, keys.canvas, grid);
    this.apply(def, keys);
    grid.rect = [def.x, def.y, def.w, def.h];
    return 'defined';
  }

  /** g on t: a new grid at t, or a re-cut when t is its grid's first id (RFC 9.3.2). */
  private cut(scope: number, t: number, keys: TextureKeys<C>): DefineResult {
    const [cols, rows] = keys.grid!;
    const n = cols * rows;
    if (t + n - 1 > 65535) return 'ignored';
    const existing = this.lookup(scope, t);
    const old = existing && existing.grid.first === t ? existing.grid : undefined;
    const canvas = keys.canvas ?? existing?.canvas;
    if (!canvas) return 'ignored';
    const ids = Array.from({ length: n }, (_, i) => t + i);
    const leaving = old ? old.ids.filter((id) => (id < t || id >= t + n) && this.lookup(scope, id)?.grid === old) : existing ? [t] : [];
    const joining = ids.filter((id) => !this.lookup(scope, id) || (!old && id === t));
    if (this.size - leaving.length + joining.length > this.max) return 'full';

    // A grid of one has no cut rectangle of its own: its texture's current one is the kept source.
    const base: [number, number, number, number] = old
      ? old.ids.length === 1 && existing ? [existing.x, existing.y, existing.w, existing.h] : old.rect
      : [0, 0, canvas.width, canvas.height];
    const rect = clipTo([keys.x ?? base[0], keys.y ?? base[1], keys.w ?? base[2], keys.h ?? base[3]], canvas);
    if (old) {
      for (const id of old.ids) if ((id < t || id >= t + n) && this.lookup(scope, id)?.grid === old) this.ids.delete(key(scope, id));
    } else if (existing) {
      this.ids.delete(key(scope, t));
    }
    const grid: Grid = old ?? { scope, first: t, cols, rows, rect, ids };
    Object.assign(grid, { cols, rows, rect, ids });
    const shared: TextureKeys<C> = { ...keys, x: undefined, y: undefined, w: undefined, h: undefined, grid: undefined };
    ids.forEach((id, i) => {
      let def = this.lookup(scope, id);
      if (!def || def.grid !== grid) {
        def = this.create(scope, id, canvas, grid);
        if (old && existing) copyBlend(existing, def);
      }
      this.apply(def, shared);
      def.canvas = canvas;
      const cx = i % cols;
      const cy = Math.floor(i / cols);
      def.x = rect[0] + Math.round((cx * rect[2]) / cols);
      def.y = rect[1] + Math.round((cy * rect[3]) / rows);
      def.w = rect[0] + Math.round(((cx + 1) * rect[2]) / cols) - def.x;
      def.h = rect[1] + Math.round(((cy + 1) * rect[3]) / rows) - def.y;
    });
    return 'defined';
  }

  private create(scope: number, t: number, canvas: C, grid: Grid): TextureDef<C> {
    const def: TextureDef<C> = {
      handle: this.nextHandle++,
      scope,
      id: t,
      canvas,
      x: 0,
      y: 0,
      w: canvas.width,
      h: canvas.height,
      rows: 1,
      cols: 1,
      mask: ANY,
      noFg: false,
      tint: false,
      interactive: false,
      scale: 'fit',
      justify: 'cc',
      edges: 'cc',
      grid,
    };
    this.defs.set(def.handle, def);
    this.ids.set(key(scope, t), def);
    return def;
  }

  /** Keys present change; keys absent keep their values (RFC 9.3.1). */
  private apply(def: TextureDef<C>, keys: TextureKeys<C>): void {
    if (keys.canvas) def.canvas = keys.canvas;
    if (keys.x !== undefined) def.x = keys.x;
    if (keys.y !== undefined) def.y = keys.y;
    if (keys.w !== undefined) def.w = keys.w;
    if (keys.h !== undefined) def.h = keys.h;
    if (keys.rows !== undefined) def.rows = keys.rows;
    if (keys.cols !== undefined) def.cols = keys.cols;
    if (keys.mask) def.mask = keys.mask;
    if (keys.noFg) def.noFg = true;
    if (keys.tint) def.tint = true;
    if (keys.interactive) def.interactive = true;
    if (keys.scale) def.scale = keys.scale;
    if (keys.justify) def.justify = keys.justify;
    if (keys.edges) def.edges = keys.edges;
    clipRect(def);
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}

function copyBlend<C extends CanvasRef>(from: TextureDef<C>, to: TextureDef<C>): void {
  Object.assign(to, {
    rows: from.rows, cols: from.cols, mask: from.mask, noFg: from.noFg, tint: from.tint,
    interactive: from.interactive, scale: from.scale, justify: from.justify, edges: from.edges,
  });
}

function clipTo(rect: [number, number, number, number], canvas: CanvasRef): [number, number, number, number] {
  const x = Math.min(Math.max(rect[0], 0), canvas.width);
  const y = Math.min(Math.max(rect[1], 0), canvas.height);
  return [x, y, Math.max(0, Math.min(rect[2], canvas.width - x)), Math.max(0, Math.min(rect[3], canvas.height - y))];
}

/** Source rectangles never reach outside their canvas (RFC 9.2, 9.7.5). */
function clipRect<C extends CanvasRef>(def: TextureDef<C>): void {
  [def.x, def.y, def.w, def.h] = clipTo([def.x, def.y, def.w, def.h], def.canvas);
}
