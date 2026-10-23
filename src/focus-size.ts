/**
 * Enlarging the focused pane: with a minimum width and height set (as
 * fractions of the tab's area), the splits on the way down to the focused
 * pane show it larger than the user's sizes while it has focus. The user's
 * sizes are kept as they are; these functions only work out what is shown.
 */
import { nth } from './bounds';

/**
 * Raise each of `shares` (the focused pane's share at each split along one
 * axis, outermost first) so that their product reaches `min`. Every share is
 * raised by the same power, so each split gives up space in proportion to how
 * much it has, and a chain that already reaches `min` is returned unchanged.
 * @internal Exported for its tests.
 */
export function enlargeChain(shares: number[], min: number): number[] {
  if (shares.length === 0 || min <= 0) return shares;
  const target = Math.min(min, 0.95);
  const product = shares.reduce((p, s) => p * s, 1);
  if (product >= target || product <= 0) return shares;
  const power = Math.log(target) / Math.log(product);
  return shares.map((s) => Math.pow(s, power));
}

/**
 * `sizes` with child `index` given `share`, and the other children scaled to
 * fill the rest in proportion to their own sizes.
 * @internal Exported for its tests.
 */
export function resizeAround(sizes: number[], index: number, share: number): number[] {
  const own = sizes[index];
  if (own === undefined) return sizes;
  const rest = 1 - own;
  if (share <= own || rest <= 0) return sizes;
  return sizes.map((s, i) => (i === index ? share : (s * (1 - share)) / rest));
}

/** One split on the path from the root down to the focused pane. */
export interface PathStep {
  direction: 'horizontal' | 'vertical';
  sizes: number[];
  /** Which child holds the focused pane. */
  index: number;
}

/**
 * The sizes to show at each split of `path` so the focused pane is at least
 * `minWidth` of the area wide and `minHeight` high (fractions; 0 is off).
 * Vertical splits divide the width and horizontal splits the height.
 */
export function focusSizes(path: PathStep[], minWidth: number, minHeight: number): number[][] {
  const sizes = path.map((step) => {
    const total = step.sizes.reduce((a, b) => a + b, 0) || 1;
    return step.sizes.map((s) => s / total);
  });
  const shown = sizes.map((s) => [...s]);
  for (const [direction, min] of [['vertical', minWidth], ['horizontal', minHeight]] as const) {
    const steps = path.flatMap((step, i) => (step.direction === direction ? [i] : []));
    const shares = enlargeChain(steps.map((i) => nth(nth(sizes, i), nth(path, i).index)), min);
    steps.forEach((i, k) => { shown[i] = resizeAround(nth(sizes, i), nth(path, i).index, nth(shares, k)); });
  }
  return shown;
}
