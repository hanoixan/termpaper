/**
 * Termpaper canvas mode (RFC 9): the draw pen. Mirrored by Termpaper's
 * src/canvas/types.ts; keep the two identical.
 */
export type DrawMask =
  | { kind: 'any' }
  | { kind: 'default' }
  | { kind: 'palette'; index: number }
  | { kind: 'rgb'; rgb: number };

export interface IDrawGlyphs {
  base: number;
  count?: number;
  handles: number[];
  masks: DrawMask[];
}

export interface IDrawPen {
  handle: number;
  mask: DrawMask;
  offset: [number, number];
  glyph?: IDrawGlyphs;
}
