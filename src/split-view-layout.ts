/**
 * The split view's tree, as plain operations on its nodes: each split's children sized in the page,
 * its dividers made and dragged, a pane grown by the keyboard, and the leaves found (all of them, the
 * first, the neighbor on a side).
 */
import { nth } from './bounds';
import { holdDragCursor } from './drag-cursor';
import { edgeDirection, type Edge } from './edge-split';
import type { NavigationDirection } from './pane-navigator';
import type { SplitNode, ViewLeaf, ViewNode } from './split-view-types';
import { equalSizes } from './split-view-types';

/**
 * A divider's thickness in px: `.split-divider`'s flex basis in the CSS (tests/divider-width.test.ts).
 * @internal Exported for its tests.
 */
export const DIVIDER_PX = 4;
/** How much of its split Alt+Shift+Arrow moves to a pane at each press. */
const RESIZE_STEP = 0.05;
/** The least share of its split a pane keeps by keyboard; dragged smaller, it closes. */
const MIN_PANE_SHARE = 0.05;

/** Each child of `node` sized in the page: the sizes shown, else the user's, else equal. */
export function applyLayout(node: SplitNode): void {
  const N = node.children.length;
  const totalDividerPx = (N - 1) * DIVIDER_PX;
  const perChildDividerPx = totalDividerPx / N;

  const sizes = node.shown?.length === N ? node.shown : node.sizes.length === N ? node.sizes : equalSizes(N);
  for (const [i, child] of node.children.entries()) {
    const pct = nth(sizes, i) * 100;
    child.container.style.flex = `0 0 calc(${pct}% - ${perChildDividerPx}px)`;
  }
}

/** Make what a split shows its user's sizes, before they are resized by hand. */
export function keepShownSizes(node: SplitNode): void {
  if (!node.shown) return;
  node.sizes = node.shown;
  node.shown = undefined;
}

/** A divider between the children of a split, not yet wired (`wireDivider`). */
export function createDivider(direction: SplitNode['direction']): HTMLElement {
  const divider = document.createElement('div');
  divider.className = `split-divider ${direction}`;
  return divider;
}

/** `oldChild` of `parent` replaced by `newChild`, in its place. */
export function replaceChild(parent: SplitNode, oldChild: ViewNode, newChild: ViewNode): void {
  const idx = parent.children.indexOf(oldChild);
  if (idx !== -1) {
    parent.children[idx] = newChild;
  }
}

/**
 * Dragging `divider` resizes the two children of `node` beside it, wherever it is in `node` by then. A
 * side left smaller than MIN_PANE_SHARE closes its first pane (`removeLeaf`). `signal` ends a drag
 * under way (the tab ends).
 */
export function wireDivider(node: SplitNode, divider: HTMLElement, signal: AbortSignal, removeLeaf: (leaf: ViewLeaf) => void, locked: () => boolean = () => false): void {
  divider.addEventListener('mousedown', (e) => {
    // Maximize Focused Pane on: the sizes shown are not the user's to drag.
    if (locked()) return;
    const dividerIdx = node.dividers.indexOf(divider);
    if (dividerIdx < 0) return;
    e.preventDefault();
    keepShownSizes(node);
    const startPos = node.direction === 'vertical' ? e.clientX : e.clientY;
    const startSizeLeft = node.sizes[dividerIdx];
    const startSizeRight = node.sizes[dividerIdx + 1];
    if (startSizeLeft === undefined || startSizeRight === undefined) return;
    const rect = node.container.getBoundingClientRect();
    const containerSize = node.direction === 'vertical' ? rect.width : rect.height;
    let rafPending = false;

    const releaseCursor = holdDragCursor(node.direction === 'vertical' ? 'col-resize' : 'row-resize');
    /** The drag's listeners, until the mouse is released or the tab ends. */
    const drag = new AbortController();
    const end = () => {
      drag.abort();
      releaseCursor();
    };
    // The tab ends mid-drag: the page gets its cursor and text selection back.
    signal.addEventListener('abort', end, { signal: drag.signal });

    /** A pane beside the divider went mid-drag: its sizes are no longer the drag's to set. */
    const moved = () => node.dividers[dividerIdx] !== divider;

    const onMouseMove = (ev: MouseEvent) => {
      if (rafPending) return;
      rafPending = true;
      requestAnimationFrame(() => {
        rafPending = false;
        if (moved()) {
          end();
          return;
        }
        const delta = node.direction === 'vertical'
          ? ev.clientX - startPos
          : ev.clientY - startPos;
        const deltaFrac = delta / containerSize;
        const totalSize = startSizeLeft + startSizeRight;
        const newLeft = Math.max(0, Math.min(totalSize, startSizeLeft + deltaFrac));
        node.sizes[dividerIdx] = newLeft;
        node.sizes[dividerIdx + 1] = totalSize - newLeft;
        applyLayout(node);
      });
    };

    const onMouseUp = () => {
      end();
      if (moved()) return;

      // Collapse if either side is too small
      const small = (i: number) => (node.sizes[i] ?? 1) < MIN_PANE_SHARE ? node.children[i] : undefined;
      const side = small(dividerIdx) ?? small(dividerIdx + 1);
      const leafToRemove = side && findFirstLeaf(side);
      if (leafToRemove) removeLeaf(leafToRemove);
    };

    document.addEventListener('mousemove', onMouseMove, { signal: drag.signal });
    document.addEventListener('mouseup', onMouseUp, { signal: drag.signal });
  });
}

/** `leaf` grown toward `direction` by RESIZE_STEP of its split, its neighbor keeping MIN_PANE_SHARE: false if it cannot grow. */
export function resizeInDirection(leaf: ViewLeaf, direction: NavigationDirection): boolean {
  const axis = (direction === 'left' || direction === 'right') ? 'vertical' : 'horizontal';
  const delta = (direction === 'right' || direction === 'down') ? 1 : -1;
  let child: ViewNode = leaf;
  let parent = leaf.parent;

  while (parent) {
    if (parent.direction === axis) {
      const idx = parent.children.indexOf(child);
      // Growing in +delta direction: move divider at idx (between idx and idx+1)
      // Growing in -delta direction: move divider at idx-1 (between idx-1 and idx)
      let dividerIdx: number;
      let growIdx: number;
      let shrinkIdx: number;

      if (delta > 0) {
        dividerIdx = idx;
        if (dividerIdx >= parent.dividers.length) { child = parent; parent = parent.parent; continue; }
        growIdx = idx;
        shrinkIdx = idx + 1;
      } else {
        dividerIdx = idx - 1;
        if (dividerIdx < 0) { child = parent; parent = parent.parent; continue; }
        growIdx = idx;
        shrinkIdx = idx - 1;
      }

      keepShownSizes(parent);
      const grow = nth(parent.sizes, growIdx);
      const shrink = nth(parent.sizes, shrinkIdx);
      const transfer = Math.min(RESIZE_STEP, shrink - MIN_PANE_SHARE);
      if (transfer <= 0) return false;

      parent.sizes[growIdx] = grow + transfer;
      parent.sizes[shrinkIdx] = shrink - transfer;
      applyLayout(parent);
      return true;
    }
    child = parent;
    parent = parent.parent;
  }

  return false;
}

/**
 * The least share of the pane a pull from `edge` gives the new pane (and leaves the pane): what a
 * divider keeps, MIN_PANE_SHARE of the split the new pane goes in. Over a half, a pane too small for
 * two that size: it shows no handle on that edge.
 */
export function edgeMinShare(leaf: ViewLeaf, edge: Edge): number {
  const parent = leaf.parent;
  if (!parent || parent.direction !== edgeDirection(edge)) return MIN_PANE_SHARE;
  const sizes = parent.shown?.length === parent.children.length ? parent.shown : parent.sizes;
  const own = sizes[parent.children.indexOf(leaf)] ?? 1;
  return own > 0 ? MIN_PANE_SHARE / own : Infinity;
}

/** Every leaf under `node`, in order, added to `result`. */
export function collectLeaves(node: ViewNode, result: ViewLeaf[]): void {
  if (node.kind === 'leaf') {
    result.push(node);
  } else {
    for (const child of node.children) collectLeaves(child, result);
  }
}

/** The first leaf under `node`. */
export function findFirstLeaf(node: ViewNode): ViewLeaf | null {
  if (node.kind === 'leaf') return node;
  const first = node.children[0];
  return first ? findFirstLeaf(first) : null;
}

/** The leaf at `node`'s edge along `axis`: its last child's with `pickLast`, else its first's. */
function findEdgeLeaf(node: ViewNode, axis: 'vertical' | 'horizontal', pickLast: boolean): ViewLeaf {
  if (node.kind === 'leaf') return node;
  if (node.direction === axis) {
    const idx = pickLast ? node.children.length - 1 : 0;
    return findEdgeLeaf(nth(node.children, idx), axis, pickLast);
  }
  // Across the axis: its first child.
  return findEdgeLeaf(nth(node.children, 0), axis, pickLast);
}

/** The pane beside `leaf` toward `direction`, or null at the tab's edge. */
export function findNeighbor(leaf: ViewLeaf, direction: NavigationDirection): ViewLeaf | null {
  const axis = (direction === 'left' || direction === 'right') ? 'vertical' : 'horizontal';
  const delta = (direction === 'right' || direction === 'down') ? 1 : -1;

  let child: ViewNode = leaf;
  let parent = leaf.parent;

  while (parent) {
    if (parent.direction === axis) {
      const idx = parent.children.indexOf(child);
      const neighborIdx = idx + delta;
      if (neighborIdx >= 0 && neighborIdx < parent.children.length) {
        // Into the sibling, at its edge nearest the pane: its last child going back, its first going forward.
        return findEdgeLeaf(nth(parent.children, neighborIdx), axis, delta < 0);
      }
    }
    child = parent;
    parent = parent.parent;
  }

  return null;
}
