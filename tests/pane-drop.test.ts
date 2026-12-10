import { describe, it, expect } from 'vitest';
import { EDGE_BAND, dropAt, landing, sliceAt, stripIndex } from '../src/pane-drop';

/** A pane at 100..500 across and 50..250 down: 400 wide, 200 high. */
const box = { left: 100, top: 50, right: 500, bottom: 250 };

describe('a pane\'s edge slices', () => {
  it('are the triangles between each edge and the diagonals, near the edge', () => {
    expect(sliceAt(105, 150, box)).toBe('left');
    expect(sliceAt(495, 150, box)).toBe('right');
    expect(sliceAt(300, 55, box)).toBe('top');
    expect(sliceAt(300, 245, box)).toBe('bottom');
  });

  it('reach EDGE_BAND of the pane\'s width or height in from the edge, proportionally', () => {
    expect(EDGE_BAND).toBe(0.25);
    // A quarter of 400 is 100: the left slice ends at x 200; a quarter of 200 is 50: the top slice ends at y 100.
    expect(sliceAt(199, 150, box)).toBe('left');
    expect(sliceAt(201, 150, box)).toBeNull();
    expect(sliceAt(300, 99, box)).toBe('top');
    expect(sliceAt(300, 101, box)).toBeNull();
    expect(sliceAt(401, 150, box)).toBe('right');
    expect(sliceAt(300, 201, box)).toBe('bottom');
  });

  it('leave the middle of the pane, the middle half both ways, to no slice', () => {
    for (const [x, y] of [[300, 150], [210, 110], [390, 190], [210, 190], [390, 110]]) expect(sliceAt(x!, y!, box)).toBeNull();
  });

  it('split along the diagonals: near a corner, the nearer edge as a share of the pane', () => {
    // 10% across, 20% down: the left edge is nearer, as shares.
    expect(sliceAt(140, 90, box)).toBe('left');
    // 20% across, 10% down: the top.
    expect(sliceAt(180, 70, box)).toBe('top');
    // 90% across, 95% down: the bottom.
    expect(sliceAt(460, 240, box)).toBe('bottom');
  });

  it('are none outside the pane, or in a pane with no size', () => {
    expect(sliceAt(99, 150, box)).toBeNull();
    expect(sliceAt(500, 150, box)).toBeNull();
    expect(sliceAt(300, 250, box)).toBeNull();
    expect(sliceAt(10, 10, { left: 10, top: 10, right: 10, bottom: 50 })).toBeNull();
  });
});

describe('what a slice shows', () => {
  it('the right slice: the right half, the splitter vertical at the middle', () => {
    expect(landing(box, 'right')).toEqual({
      half: { left: 300, top: 50, width: 200, height: 200 },
      splitter: { left: 298, top: 50, width: 4, height: 200 },
    });
  });

  it('the left slice: the left half, the same splitter', () => {
    expect(landing(box, 'left')).toEqual({
      half: { left: 100, top: 50, width: 200, height: 200 },
      splitter: { left: 298, top: 50, width: 4, height: 200 },
    });
  });

  it('the bottom slice: the bottom half, the splitter horizontal at the middle', () => {
    expect(landing(box, 'bottom')).toEqual({
      half: { left: 100, top: 150, width: 400, height: 100 },
      splitter: { left: 100, top: 148, width: 400, height: 4 },
    });
  });

  it('the top slice: the top half', () => {
    expect(landing(box, 'top').half).toEqual({ left: 100, top: 50, width: 400, height: 100 });
  });
});

describe('what a drag is over in a window', () => {
  const view = { width: 800, height: 600 };
  const strip = { left: 80, right: 700, top: 0, bottom: 32 };
  const panes = [
    { id: 'a', box: { left: 0, top: 40, right: 400, bottom: 600 }, self: false },
    { id: 'b', box: { left: 404, top: 40, right: 800, bottom: 600 }, self: true },
  ];

  it('outside the page: outside', () => {
    expect(dropAt(-1, 100, view, strip, panes)).toEqual({ kind: 'outside' });
    expect(dropAt(800, 100, view, strip, panes)).toEqual({ kind: 'outside' });
    expect(dropAt(100, 600, view, strip, panes)).toEqual({ kind: 'outside' });
  });

  it('the strip, with its slack below it', () => {
    expect(dropAt(200, 16, view, strip, panes)).toEqual({ kind: 'strip' });
    expect(dropAt(200, 45, view, strip, panes)).toEqual({ kind: 'strip' });
  });

  it('a pane\'s slice, its middle, or the pane dragged itself', () => {
    expect(dropAt(10, 300, view, strip, panes)).toEqual({ kind: 'pane', id: 'a', edge: 'left' });
    expect(dropAt(200, 590, view, strip, panes)).toEqual({ kind: 'pane', id: 'a', edge: 'bottom' });
    expect(dropAt(200, 320, view, strip, panes)).toEqual({ kind: 'center', id: 'a' });
    expect(dropAt(790, 300, view, strip, panes)).toEqual({ kind: 'self', id: 'b' });
  });

  it('none of them: the window (a divider, the title bar past the strip)', () => {
    expect(dropAt(402, 300, view, strip, panes)).toEqual({ kind: 'window' });
    expect(dropAt(750, 10, view, null, [])).toEqual({ kind: 'window' });
  });
});

describe('where a drop on the strip goes', () => {
  const tabs = [{ left: 0, right: 100 }, { left: 100, right: 200 }, { left: 200, right: 300 }];
  it('before the first tab whose middle is right of the pointer, else last', () => {
    expect(stripIndex(10, tabs)).toBe(0);
    expect(stripIndex(60, tabs)).toBe(1);
    expect(stripIndex(249, tabs)).toBe(2);
    expect(stripIndex(260, tabs)).toBe(3);
    expect(stripIndex(5, [])).toBe(0);
  });
});
