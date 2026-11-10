// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { DOT_BITS, GlyphFrames, layoutBoxes } from '../src/activity-glyph';
import type { SummaryCell, SummaryColour } from '../src/screen-summary';

/** The bit of dot (X, Y), Y = 0 at the top. */
const bit = (x: number, y: number) => DOT_BITS[x]![y]!;
/** A 4 x 2 grid of hashes (row by row), each cell other where it has text. */
const grid = (hashes: number[], colours: Partial<Record<number, SummaryColour>> = {}): SummaryCell[] =>
  hashes.map((hash, i) => ({ hash, colour: colours[i] ?? (hash ? 'other' : 'none') }));
/** The checkerboard of flipflop `f`: the dots whose (X + Y + f) % 2 is 1. */
const checker = (f: number) => {
  let bits = 0;
  for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) if ((x + y + f) % 2 === 1) bits |= bit(x, y);
  return bits;
};

describe('the activity glyph, version 2: where the screen changed', () => {
  it('maps the dots with Y from the top: dots 1, 2, 3, 7 down the left, 4, 5, 6, 8 down the right', () => {
    expect([bit(0, 0), bit(0, 1), bit(0, 2), bit(0, 3), bit(1, 0), bit(1, 1), bit(1, 2), bit(1, 3)])
      .toEqual([0x01, 0x02, 0x04, 0x40, 0x08, 0x10, 0x20, 0x80]);
  });

  it('a changed frame: the changed cells crossed with the checkerboard of the turned flipflop; the first quiet frame: the dots alone; then it keeps', () => {
    const f = new GlyphFrames();
    // The first output: the cells with text (the previous sums are all 0) light; the flipflop turns to 1.
    const first = f.frame(grid([5, 0, 0, 0, 0, 0, 0, 7]))!;
    const dots = bit(0, 0) | bit(1, 3);
    expect(f.flipflop).toBe(1);
    expect(first).toEqual({ code: 0x2800 + (dots ^ checker(1)), colour: 'other' });
    // Quiet: the last changed frame's dots, without the checkerboard.
    expect(f.frame(null)).toEqual({ code: 0x2800 + dots, colour: 'other' });
    expect(f.active).toBe(false);
    // Quiet again: kept.
    expect(f.frame(null)).toBeNull();
    // Output again, one cell changed: the flipflop back to 0.
    const again = f.frame(grid([5, 0, 0, 0, 0, 0, 0, 8]))!;
    expect(f.flipflop).toBe(0);
    expect(again.code).toBe(0x2800 + (bit(1, 3) ^ checker(0)));
    // Output that changes nothing on the screen still turns the flipflop: no dots, the checkerboard.
    expect(f.frame(grid([5, 0, 0, 0, 0, 0, 0, 8]))!.code).toBe(0x2800 + checker(1));
  });

  it('after a resize every cell counts as changed, then as usual', () => {
    const f = new GlyphFrames();
    f.frame(grid([1, 1, 1, 1, 1, 1, 1, 1]));
    f.frame(null);
    const resized = f.frame(grid([1, 1, 1, 1, 1, 1, 1, 1]), true)!;
    expect(resized.code).toBe(0x2800 + (0xff ^ checker(f.flipflop)));
    expect(f.frame(null)!.code).toBe(0x28ff);
    // Then as usual: the same screen again, nothing changed.
    expect(f.frame(grid([1, 1, 1, 1, 1, 1, 1, 1]))!.code).toBe(0x2800 + checker(f.flipflop));
  });

  it('is in the colour of most precedence over the grid: red, yellow, other, none', () => {
    const f = new GlyphFrames();
    expect(f.frame(grid([1, 2, 0, 0, 0, 0, 0, 0], { 1: 'yellow' }))!.colour).toBe('yellow');
    expect(f.frame(grid([1, 2, 3, 0, 0, 0, 0, 0], { 1: 'yellow', 2: 'red' }))!.colour).toBe('red');
    expect(f.frame(grid([1, 0, 0, 0, 0, 0, 0, 0]))!.colour).toBe('other');
    // A screen with no text: none, the idle colour.
    expect(f.frame(grid([0, 0, 0, 0, 0, 0, 0, 0]))!.colour).toBe('none');
    // The quiet frame keeps the last changed frame's colour.
    expect(f.frame(null)!.colour).toBe('none');
  });
});

describe('a hidden tab laid out by its tree\'s sizes', () => {
  it('splits the area by the sizes, side by side for vertical, stacked for horizontal, the shown sizes first', () => {
    const boxes = layoutBoxes({
      kind: 'split', direction: 'vertical', sizes: [0.25, 0.75],
      children: [{ kind: 'leaf', paneId: 'a' }, { kind: 'split', direction: 'horizontal', sizes: [0.5, 0.5], shown: [0.25, 0.75], children: [{ kind: 'leaf', paneId: 'b' }, { kind: 'leaf', paneId: 'c' }] }],
    }, 0, 0, 800, 400);
    expect(boxes.get('a')).toEqual({ left: 0, top: 0, width: 200, height: 400 });
    expect(boxes.get('b')).toEqual({ left: 200, top: 0, width: 600, height: 100 });
    expect(boxes.get('c')).toEqual({ left: 200, top: 100, width: 600, height: 300 });
  });
});
