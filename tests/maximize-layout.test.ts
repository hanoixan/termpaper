import { describe, expect, it } from 'vitest';
import { maximizeLayout, minSize, type MaxNode } from '../src/maximize-layout';

const leaf = (id: string, minW = 60, minH = 80): MaxNode => ({ kind: 'leaf', id, minW, minH });
const split = (direction: 'horizontal' | 'vertical', sizes: number[], children: MaxNode[]): MaxNode => ({ kind: 'split', direction, sizes, children });
const close = (a: number[], b: number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 9));

describe('maximizeLayout', () => {
  it('gives the other pane of two side by side its minimum width', () => {
    const root = split('vertical', [0.5, 0.5], [leaf('A'), leaf('B')]);
    const [sizes] = maximizeLayout(root, 'B', 1000, 500, 4);
    close(sizes!, [60 / 996, 936 / 996]);
  });

  it('stacked panes give the others their minimum height', () => {
    const root = split('horizontal', [0.3, 0.3, 0.4], [leaf('A'), leaf('B'), leaf('C')]);
    const [sizes] = maximizeLayout(root, 'A', 1000, 600, 4);
    close(sizes!, [(592 - 160) / 592, 80 / 592, 80 / 592]);
  });

  it('nested: each split on the way gives what is off the path its minimum', () => {
    // [A | (B over C)], focus B.
    const root = split('vertical', [0.5, 0.5], [leaf('A'), split('horizontal', [0.5, 0.5], [leaf('B'), leaf('C')])]);
    const [outer, inner] = maximizeLayout(root, 'B', 1000, 500, 4);
    close(outer!, [60 / 996, 936 / 996]);
    close(inner!, [(496 - 80) / 496, 80 / 496]);
  });

  it('a subtree off the path needs its children\'s minimums summed along the axis', () => {
    // [A | (C | D)], focus A: the right part is at least C + divider + D wide.
    const root = split('vertical', [0.5, 0.5], [leaf('A'), split('vertical', [0.5, 0.5], [leaf('C', 60), leaf('D', 70)])]);
    expect(minSize(root.kind === 'split' ? root.children[1]! : root, 4)).toEqual({ w: 134, h: 80 });
    const [outer, inner] = maximizeLayout(root, 'A', 1000, 500, 4);
    close(outer!, [(996 - 134) / 996, 134 / 996]);
    // Off the path: its own split keeps the user's sizes.
    close(inner!, [0.5, 0.5]);
  });

  it('takes each pane\'s own minimum (a zoomed font needs more)', () => {
    const root = split('horizontal', [0.5, 0.5], [leaf('A'), leaf('C', 60, 200)]);
    const [sizes] = maximizeLayout(root, 'A', 800, 600, 4);
    close(sizes!, [(596 - 200) / 596, 200 / 596]);
  });

  it('too small: the minimums are kept, and the focused pane has what is left, or nothing', () => {
    const root = split('vertical', [0.5, 0.5, 0.0], [leaf('A', 300), leaf('B', 300), leaf('C', 300)].slice(0, 3));
    const fixed = { ...root, sizes: [1 / 3, 1 / 3, 1 / 3] } as MaxNode;
    const [sizes] = maximizeLayout(fixed, 'A', 500, 400, 4);
    const px = sizes!.map((s) => s * 492);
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
});
