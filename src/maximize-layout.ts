/**
 * Maximize Focused Pane's layout: every split on the way down to the focused pane gives each child off
 * that way the least it may have (its panes' minimum sizes, `minSize`), and the child on the way the
 * rest. Across a split's axis every child has the whole extent, so panes off the way that are not
 * shrunk along an axis grow along it. The user's sizes are never changed: this only works out what is
 * shown (split-view.ts `applyMaximize`). Vertical splits divide the width, horizontal ones the height.
 */

/** A tab's tree as the layout needs it: each pane's least size in px (its bar, padding and gutter in it). */
export type MaxNode =
  | { kind: 'leaf'; id: string; minW: number; minH: number }
  | { kind: 'split'; direction: 'horizontal' | 'vertical'; sizes: number[]; children: MaxNode[] };

/** The least size of `node`: a split's children's along its axis, dividers `divider` px wide between them, and the largest across. */
function minSize(node: MaxNode, divider: number): { w: number; h: number } {
  if (node.kind === 'leaf') return { w: node.minW, h: node.minH };
  const sizes = node.children.map((c) => minSize(c, divider));
  const between = divider * Math.max(0, node.children.length - 1);
  const sum = (k: 'w' | 'h') => sizes.reduce((a, s) => a + s[k], 0) + between;
  const most = (k: 'w' | 'h') => Math.max(0, ...sizes.map((s) => s[k]));
  return node.direction === 'vertical' ? { w: sum('w'), h: most('h') } : { w: most('w'), h: sum('h') };
}

const holds = (node: MaxNode, id: string): boolean =>
  node.kind === 'leaf' ? node.id === id : node.children.some((c) => holds(c, id));

/** A split's own sizes, as fractions of 1. */
const own = (sizes: number[]): number[] => {
  const total = sizes.reduce((a, b) => a + b, 0) || 1;
  return sizes.map((s) => s / total);
};

/**
 * The sizes to show at each split of `root` (in the order a pre-order walk meets them) for focusing
 * pane `focusId` in a box `w` x `h` px, dividers `divider` px wide. A split off the way to it keeps
 * its own sizes. Where the box cannot give each child off the way its minimum, the minimums are kept
 * and the child on the way has what is left, or nothing; the sizes then add up to more than 1.
 */
export function maximizeLayout(root: MaxNode, focusId: string, w: number, h: number, divider: number): number[][] {
  const out: number[][] = [];
  const walk = (node: MaxNode, bw: number, bh: number, onPath: boolean): void => {
    if (node.kind === 'leaf') return;
    const n = node.children.length;
    const vertical = node.direction === 'vertical';
    const box = vertical ? bw : bh;
    const dividers = divider * Math.max(0, n - 1);
    const extent = box - dividers;
    const path = onPath ? node.children.findIndex((c) => holds(c, focusId)) : -1;
    // The page draws a child of share s at s x box less its part of the dividers (split-view-layout.ts
    // applyLayout): a child meant to be px wide has the share (px + dividers / n) / box.
    let px: number[];
    if (path < 0 || extent <= 0) {
      px = own(node.sizes).map((s) => Math.max(0, s * box - dividers / n));
      out.push(own(node.sizes));
    } else {
      px = node.children.map((c) => { const m = minSize(c, divider); return vertical ? m.w : m.h; });
      const rest = px.reduce((a, v, i) => (i === path ? a : a + v), 0);
      px[path] = Math.max(0, extent - rest);
      out.push(px.map((v) => (v + dividers / n) / box));
    }
    node.children.forEach((c, i) => walk(c, vertical ? px[i]! : bw, vertical ? bh : px[i]!, i === path));
  };
  walk(root, w, h, true);
  return out;
}
