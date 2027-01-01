import { describe, expect, it } from 'vitest';
import { maximizeLayout, type MaxNode } from '../src/maximize-layout';

const leaf = (id: string, minW = 60, minH = 80): MaxNode => ({ kind: 'leaf', id, minW, minH });
const split = (direction: 'horizontal' | 'vertical', sizes: number[], children: MaxNode[]): MaxNode => ({ kind: 'split', direction, sizes, children });
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 9));
/** Each child's size in px as the page draws it (split-view-layout.ts applyLayout): its share of the box, less its part of the dividers. */
const drawn = (sizes: number[], box: number, divider = 4) => sizes.map((s) => s * box - (divider * (sizes.length - 1)) / sizes.length);

describe('maximizeLayout', () => {
  it('gives the other pane of two side by side its minimum width', () => {
    const root = split('vertical', [0.5, 0.5], [leaf('A'), leaf('B')]);
    const [sizes] = maximizeLayout(root, 'B', 1000, 500, 4);
    close(drawn(sizes!, 1000), [60, 936]);
  });

  it('stacked panes give the others their minimum height', () => {
    const root = split('horizontal', [0.3, 0.3, 0.4], [leaf('A'), leaf('B'), leaf('C')]);
    const [sizes] = maximizeLayout(root, 'A', 1000, 600, 4);
    close(drawn(sizes!, 600), [592 - 160, 80, 80]);
  });

  it('nested: each split on the way gives what is off the path its minimum', () => {
    // [A | (B over C)], focus B.
    const root = split('vertical', [0.5, 0.5], [leaf('A'), split('horizontal', [0.5, 0.5], [leaf('B'), leaf('C')])]);
    const [outer, inner] = maximizeLayout(root, 'B', 1000, 500, 4);
    close(drawn(outer!, 1000), [60, 936]);
    close(drawn(inner!, 500), [496 - 80, 80]);
  });

  it('a subtree off the path needs its children\'s minimums summed along the axis', () => {
    // [A | (C | D)], focus A: the right part is at least C + divider + D wide.
    const root = split('vertical', [0.5, 0.5], [leaf('A'), split('vertical', [0.5, 0.5], [leaf('C', 60), leaf('D', 70)])]);
    const [outer, inner] = maximizeLayout(root, 'A', 1000, 500, 4);
    close(drawn(outer!, 1000), [996 - 134, 134]);
    // Off the path: its own split keeps the user's sizes.
    close(inner!, [0.5, 0.5]);
  });

  it('takes each pane\'s own minimum (a zoomed font needs more)', () => {
    const root = split('horizontal', [0.5, 0.5], [leaf('A'), leaf('C', 60, 200)]);
    const [sizes] = maximizeLayout(root, 'A', 800, 600, 4);
    close(drawn(sizes!, 600), [596 - 200, 200]);
  });

  it('too small: the minimums are kept, and the focused pane has what is left, or nothing', () => {
    const root = split('vertical', [0.5, 0.5, 0.0], [leaf('A', 300), leaf('B', 300), leaf('C', 300)].slice(0, 3));
    const fixed = { ...root, sizes: [1 / 3, 1 / 3, 1 / 3] } as MaxNode;
    const [sizes] = maximizeLayout(fixed, 'A', 500, 400, 4);
    const px = drawn(sizes!, 500);
    expect(px[1]!).toBeGreaterThanOrEqual(300 - 1e-6);
    expect(px[2]!).toBeGreaterThanOrEqual(300 - 1e-6);
    expect(px[0]!).toBeGreaterThanOrEqual(0);
  });

  it('a pane not in the tree leaves every split at the user\'s sizes', () => {
    const root = split('vertical', [0.25, 0.75], [leaf('A'), split('horizontal', [0.4, 0.6], [leaf('B'), leaf('C')])]);
    const [outer, inner] = maximizeLayout(root, 'nope', 1000, 500, 4);
    close(outer!, [0.25, 0.75]);
    close(inner!, [0.4, 0.6]);
  });

  it('a split off the path is walked at the sizes drawn: a nested pane on the path gets its drawn box', () => {
    // [(A | B) over C] with the top split at 0.25/0.75, focus C: the top row keeps its own shares, and
    // each part's box is what the page draws (0.25 x 1000 - 2 = 248 px for A).
    const root = split('horizontal', [0.5, 0.5], [split('vertical', [0.25, 0.75], [leaf('A'), leaf('B')]), leaf('C')]);
    const [outer, top] = maximizeLayout(root, 'C', 1000, 600, 4);
    close(drawn(outer!, 600), [80, 596 - 80]);
    close(top!, [0.25, 0.75]);
    close(drawn(top!, 1000), [248, 748]);
  });
});
