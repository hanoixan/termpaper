/**
 * Canvas address mode (RFC 9), app side. DrawMask and DrawPen mirror the
 * vendored xterm patch (vendor/xterm/src/common/canvas/Types.ts); keep them
 * identical, since values cross that boundary unchanged.
 */
export type DrawMask =
  | { kind: 'any' }
  | { kind: 'default' }
  | { kind: 'palette'; index: number }
  | { kind: 'rgb'; rgb: number };

export interface DrawGlyphs {
  /** u: the code point drawn by the grid's texture t. */
  base: number;
  /** n: how many code points bind; the rest of the grid when undefined. */
  count?: number;
  /** Handles of t, t+1, … to the grid's end; 0 for ids that left the grid. */
  handles: number[];
  masks: DrawMask[];
}

export interface DrawPen {
  handle: number;
  mask: DrawMask;
  /** o=<row>,<col>: the anchor's own offset in the texture. */
  offset: [number, number];
  glyph?: DrawGlyphs;
}

export type Scale = 'fit' | 'fill' | 'stretch';

/** The cell under a viewport point (vendor/xterm/src/browser/canvas/CellAt.ts). CSS pixels. */
export interface CellHit {
  /** Absolute buffer line. */
  line: number;
  col: number;
  /** The point inside the cell. */
  x: number;
  y: number;
  /** The cell size. */
  width: number;
  height: number;
}
