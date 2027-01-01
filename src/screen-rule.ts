/**
 * A pane's screen (its rows and columns, the pty's size) with Maximize Focused Pane on: the focused pane's
 * fits its box; an unfocused pane's keeps its last size, grown along an axis where its box is larger, never
 * shrunk, so a focus passing through panes does not resize their programs. A screen larger than its box
 * shows its lower-left corner (split-view-leaf.ts).
 */

export interface Dims {
  cols: number;
  rows: number;
}

/** The screen a pane takes: `proposed` (what fits its box) when `fitting`, else `current` grown where the box is larger. */
export function screenFor(proposed: Dims, current: Dims, fitting: boolean): Dims {
  if (fitting) return proposed;
  return { cols: Math.max(proposed.cols, current.cols), rows: Math.max(proposed.rows, current.rows) };
}

/** True when `screen` is larger than what fits the box (`proposed`) along either axis: it is then clipped. */
export function clipped(screen: Dims, proposed: Dims): boolean {
  return screen.cols > proposed.cols || screen.rows > proposed.rows;
}

/** A screen row's cells: each cell's text ("" or a space blank), `null` for a wide character's second cell. */
export type AnchorRow = readonly (string | null)[];

/** How many characters of the anchor row a clipped screen keeps in view, where it has them. */
const ANCHOR_CHARS = 6;

/**
 * Where a screen larger than its box (`box`, in cells) shows: `rowsBelow` rows under the box's bottom and
 * `colsLeft` columns left of its left edge. The lowest row with text is at the box's bottom (the bottom row
 * if none has any, as before; never room above the first row). Across, from column 0 the view moves right
 * until ANCHOR_CHARS characters of that row are in it, or the row's first character is at the left edge;
 * never past the screen's right edge, and never onto a wide character's second cell.
 */
export function clipAnchor(rows: readonly AnchorRow[], screen: Dims, box: Dims): { rowsBelow: number; colsLeft: number } {
  const filled = (c: string | null | undefined) => typeof c === 'string' && c.trim() !== '';
  let anchor = -1;
  for (let y = Math.min(rows.length, screen.rows) - 1; y >= 0 && anchor < 0; y--) if (rows[y]!.some(filled)) anchor = y;
  const rowsBelow = screen.rows > box.rows ? Math.min(anchor < 0 ? 0 : screen.rows - 1 - anchor, screen.rows - box.rows) : 0;
  if (anchor < 0 || screen.cols <= box.cols) return { rowsBelow, colsLeft: 0 };
  const row = rows[anchor]!;
  const first = row.findIndex(filled);
  const last = Math.min(first, screen.cols - box.cols);
  let colsLeft = 0;
  for (let c = 0; c <= last; c++) {
    if (row[c] === null) continue;
    colsLeft = c;
    let count = 0;
    for (let x = c; x < c + box.cols && x < row.length; x++) if (filled(row[x])) count++;
    if (count >= ANCHOR_CHARS) break;
  }
  return { rowsBelow, colsLeft };
}
