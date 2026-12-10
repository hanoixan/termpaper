/**
 * Where a dragged tab or pane lands (pane-drag.ts, tab-drag.ts, tab-drop.ts): over a pane, the edge slice
 * the pointer is in, and the half of that pane it then takes; over a window, which of its parts is under the
 * pointer. Geometry only: no DOM here.
 *
 * A pane's slices: the pane cut by its two diagonals into four triangles, one to each edge, each cut short
 * where it reaches EDGE_BAND of the pane's width (left, right) or height (top, bottom) in from its edge. What
 * is left in the middle (the middle half of the pane both ways) is no slice: a drop there does nothing, and
 * nothing is highlighted. A drop in a slice puts what is dragged in the half of the pane on that side (the
 * pane keeps the other half), with the splitter between them at the pane's middle.
 */

import type { Edge } from './edge-split';
import { overStrip, type StripBox } from './tab-drag';

/** A box in the page, CSS px (a DOMRect's fields). */
interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A rectangle to draw, CSS px. */
export interface Rect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * How far in from its edge a slice reaches, as a share of the pane's width or height: past it, the middle,
 * where a drop does nothing.
 * @internal Exported for its tests.
 */
export const EDGE_BAND = 0.25;

/**
 * The edge slice of `box` the point (x, y) is in, or null: outside the box, or in its middle. Each slice is the
 * triangle between the edge and the box's diagonals (the nearest edge, as a share of the box's width or height:
 * a wide pane's side slices are as wide as its top and bottom slices are high, proportionally), up to EDGE_BAND
 * in from the edge. A point on a diagonal goes to the sides first.
  @internal Exported for its tests. */
export function sliceAt(x: number, y: number, box: Box): Edge | null {
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  if (width <= 0 || height <= 0 || x < box.left || x >= box.right || y < box.top || y >= box.bottom) return null;
  const u = (x - box.left) / width;
  const v = (y - box.top) / height;
  const shares: [Edge, number][] = [['left', u], ['right', 1 - u], ['top', v], ['bottom', 1 - v]];
  let best = shares[0]!;
  for (const s of shares) if (s[1] < best[1]) best = s;
  return best[1] <= EDGE_BAND ? best[0] : null;
}

/** How thick the drawn splitter is (split-view-layout.ts DIVIDER_PX). */
const SPLITTER_PX = 4;

/**
 * What a drop in slice `edge` of `box` shows: the half of the pane what is dragged would take (`half`), and the
 * splitter at the pane's middle between it and the pane (`splitter`, SPLITTER_PX thick): vertical for a side,
 * horizontal for the top or bottom.
 */
export function landing(box: Box, edge: Edge): { half: Rect; splitter: Rect } {
  const width = box.right - box.left;
  const height = box.bottom - box.top;
  const midX = box.left + width / 2;
  const midY = box.top + height / 2;
  switch (edge) {
    case 'left': return { half: { left: box.left, top: box.top, width: width / 2, height }, splitter: { left: midX - SPLITTER_PX / 2, top: box.top, width: SPLITTER_PX, height } };
    case 'right': return { half: { left: midX, top: box.top, width: width / 2, height }, splitter: { left: midX - SPLITTER_PX / 2, top: box.top, width: SPLITTER_PX, height } };
    case 'top': return { half: { left: box.left, top: box.top, width, height: height / 2 }, splitter: { left: box.left, top: midY - SPLITTER_PX / 2, width, height: SPLITTER_PX } };
    case 'bottom': return { half: { left: box.left, top: midY, width, height: height / 2 }, splitter: { left: box.left, top: midY - SPLITTER_PX / 2, width, height: SPLITTER_PX } };
  }
}

/** A pane a drag may land on: its id, its box, and whether it is what is dragged (or in the tab dragged). */
interface DropPane {
  id: string;
  box: Box;
  self: boolean;
}

/**
 * What is under the pointer of a drag over a window:
 * - `outside`: not over the window's page at all;
 * - `strip`: over its tab strip (or within the strip's slack above and below it);
 * - `pane`: in edge slice `edge` of pane `id`, which what is dragged would split;
 * - `center`: in the middle of pane `id` (no slice): a drop there does nothing;
 * - `self`: over what is dragged itself (the pane, or a pane of the tab dragged);
 * - `window`: in the window, over none of those (a divider, the title bar's buttons).
 */
type DropAt =
  | { kind: 'outside' }
  | { kind: 'strip' }
  | { kind: 'pane'; id: string; edge: Edge }
  | { kind: 'center'; id: string }
  | { kind: 'self'; id: string }
  | { kind: 'window' };

/** What is under (x, y), a point in a page `view` wide and high (CSS px), with tab strip `strip` and panes `panes`. */
export function dropAt(x: number, y: number, view: { width: number; height: number }, strip: StripBox | null, panes: DropPane[]): DropAt {
  if (x < 0 || y < 0 || x >= view.width || y >= view.height) return { kind: 'outside' };
  if (strip && overStrip(x, y, strip)) return { kind: 'strip' };
  for (const pane of panes) {
    const { box } = pane;
    if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) continue;
    if (pane.self) return { kind: 'self', id: pane.id };
    const edge = sliceAt(x, y, box);
    return edge ? { kind: 'pane', id: pane.id, edge } : { kind: 'center', id: pane.id };
  }
  return { kind: 'window' };
}

/**
 * Where a tab dropped on a strip at `x` goes: before the first tab (of `tabs`, their boxes in strip order, the
 * dragged tab's left out) whose middle is right of `x`; after them all when none is.
 */
export function stripIndex(x: number, tabs: { left: number; right: number }[]): number {
  const i = tabs.findIndex((t) => x < (t.left + t.right) / 2);
  return i < 0 ? tabs.length : i;
}
