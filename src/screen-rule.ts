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
