/**
 * Termpaper canvas mode (RFC 9.11): the buffer cell under a point of the
 * viewport, for input to interactive textures. No imports, so Termpaper's
 * own type check can compile it (tsconfig.json paths).
 */

export interface ICellHit {
  /** Absolute buffer line: the viewport's first line plus the row. */
  line: number;
  col: number;
  /** The point inside the cell, in CSS pixels from its top-left corner. */
  x: number;
  y: number;
  /** The cell size, in CSS pixels. */
  width: number;
  height: number;
}

export function cellAtPoint(
  rect: { left: number; top: number },
  cell: { width: number; height: number },
  cols: number,
  rows: number,
  viewportY: number,
  clientX: number,
  clientY: number,
): ICellHit | undefined {
  if (!(cell.width > 0) || !(cell.height > 0)) return undefined;
  const px = clientX - rect.left;
  const py = clientY - rect.top;
  if (px < 0 || py < 0) return undefined;
  const col = Math.floor(px / cell.width);
  const row = Math.floor(py / cell.height);
  if (col >= cols || row >= rows) return undefined;
  return { line: viewportY + row, col, x: px - col * cell.width, y: py - row * cell.height, width: cell.width, height: cell.height };
}
