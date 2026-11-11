// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { DOT_BITS, GlyphFrames, layoutBoxes, summarizeTab, TabGlyph } from '../src/activity-glyph';
import { DEFAULT_COLOUR, summarize, type ScreenSource, type SummaryCell, type SummaryColour } from '../src/screen-summary';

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

/** The bits of the cells (row by row) whose entry in `on` is set. */
const cells = (on: number[]) => on.reduce((b, v, i) => (v ? b | bit(i % 2, Math.floor(i / 2)) : b), 0);

describe("the activity glyph: the user's dot rule", () => {
  it('maps the dots with Y from the top: dots 1, 2, 3, 7 down the left, 4, 5, 6, 8 down the right', () => {
    expect([bit(0, 0), bit(0, 1), bit(0, 2), bit(0, 3), bit(1, 0), bit(1, 1), bit(1, 2), bit(1, 3)])
      .toEqual([0x01, 0x02, 0x04, 0x40, 0x08, 0x10, 0x20, 0x80]);
  });

  it("an empty cell never lights; unchanged text always lights; changed text lights on the checker's squares, alternating each frame", () => {
    const f = new GlyphFrames();
    const text = [5, 0, 0, 6, 0, 0, 0, 7];
    // The first output: every text cell changed (from 0): lit only on the checker of flipflop 1.
    const first = f.frame(grid(text))!;
    expect(f.flipflop).toBe(1);
    expect(first.code).toBe(0x2800 + (cells(text) & checker(1)));
    // Output again that leaves the text as it is: every text cell lights, the empty ones never.
    expect(f.frame(grid(text))!.code).toBe(0x2800 + cells(text));
    // One cell keeps changing: it lights on alternate frames as the checker turns; the others stay lit.
    const still = cells([1, 0, 0, 1, 0, 0, 0, 0]);
    const a = f.frame(grid([5, 0, 0, 6, 0, 0, 0, 8]))!.code - 0x2800;
    const b = f.frame(grid([5, 0, 0, 6, 0, 0, 0, 9]))!.code - 0x2800;
    expect(a & still).toBe(still);
    expect(b & still).toBe(still);
    expect((a ^ b) & bit(1, 3)).toBe(bit(1, 3));
    // Nothing on an empty cell, ever.
    expect((a | b) & ~cells([1, 0, 0, 1, 0, 0, 0, 1])).toBe(0);
  });

  it('a quiet frame shows every cell with text, and then the glyph stays', () => {
    const f = new GlyphFrames();
    f.frame(grid([1, 0, 2, 0, 0, 0, 0, 3]));
    expect(f.frame(null)!.code).toBe(0x2800 + cells([1, 0, 1, 0, 0, 0, 0, 1]));
    expect(f.active).toBe(false);
    expect(f.frame(null)).toBeNull();
  });

  it('a screen of little text never shows 8 dots, unless all 8 cells have text', () => {
    const f = new GlyphFrames();
    for (let n = 0; n < 6; n++) {
      const g = f.frame(grid([n + 1, 0, 0, 0, 0, 0, 0, 0]))!.code - 0x2800;
      expect(g & ~bit(0, 0)).toBe(0);
    }
    expect(f.frame(null)!.code).toBe(0x2800 + bit(0, 0));
    // All 8 cells with still text: all 8 dots.
    f.frame(grid([1, 2, 3, 4, 5, 6, 7, 8]));
    f.frame(grid([1, 2, 3, 4, 5, 6, 7, 8]));
    expect(f.frame(null)!.code).toBe(0x28ff);
  });

  it('a resize compares as usual: unchanged text stays lit, a reflow lights its cells on the checker', () => {
    const f = new GlyphFrames();
    f.frame(grid([1, 0, 2, 0, 0, 0, 0, 0]));
    f.frame(null);
    // A resize with the text where it was: the text cells, nothing more.
    expect(f.frame(grid([1, 0, 2, 0, 0, 0, 0, 0]))!.code).toBe(0x2800 + cells([1, 0, 1, 0, 0, 0, 0, 0]));
    // A reflow that moved the second row's text from its left cell to its right one: the left goes dark,
    // the right lights on the checker's squares, then steadily once quiet.
    const g = f.frame(grid([1, 0, 0, 3, 0, 0, 0, 0]))!.code - 0x2800;
    expect(g & bit(0, 1)).toBe(0);
    expect(g & bit(1, 1)).toBe((1 + 1 + f.flipflop) % 2 === 1 ? bit(1, 1) : 0);
    expect(f.frame(null)!.code).toBe(0x2800 + cells([1, 0, 0, 1, 0, 0, 0, 0]));
  });

  it('is in the colour of most precedence over the grid: red, yellow, other, none', () => {
    const f = new GlyphFrames();
    expect(f.frame(grid([1, 2, 0, 0, 0, 0, 0, 0], { 1: 'yellow' }))!.colour).toBe('yellow');
    expect(f.frame(grid([1, 2, 3, 0, 0, 0, 0, 0], { 1: 'yellow', 2: 'red' }))!.colour).toBe('red');
    expect(f.frame(grid([1, 0, 0, 0, 0, 0, 0, 0]))!.colour).toBe('other');
    // A screen with no text: none, the idle colour, and no dot.
    expect(f.frame(grid([0, 0, 0, 0, 0, 0, 0, 0]))).toEqual({ code: 0x2800, colour: 'none' });
    // The quiet frame keeps the last frame's colour.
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

describe('a tab\'s grid', () => {
  /** A screen of `rows` x `cols`, a character in each cell where (row * 7 + col * 3) % 5 is 0. */
  const screen = (rows: number, cols: number): ScreenSource => {
    let r = -1;
    return {
      rows, cols,
      load: (row) => { r = row; return row < rows; },
      code: (col) => ((r * 7 + col * 3) % 5 === 0 ? 0x41 + ((r + col) % 26) : 0),
      rest: () => null,
      fg: () => DEFAULT_COLOUR,
      bg: () => DEFAULT_COLOUR,
    };
  };

  it('with one pane is version 2\'s summary to the bit, whatever its rows and columns, wherever it sits', () => {
    for (const [rows, cols] of [[5, 7], [7, 3], [9, 11], [13, 5], [23, 81], [3, 1]] as const) {
      const src = screen(rows, cols);
      const placed = { source: src, id: 42, left: 13, top: 37, cellWidth: 7.5, cellHeight: 15 };
      expect(summarizeTab([placed]), `${rows} x ${cols}`).toEqual(summarize(src, 4, 2));
    }
  });

  it('with several panes covers the bounding box of their terminals, not what lies around them', () => {
    /** A 4 x 4 screen with one character at (row, col), or none. */
    const one = (at: [number, number] | null): ScreenSource => {
      let r = -1;
      return {
        rows: 4, cols: 4,
        load: (row) => { r = row; return row < 4; },
        code: (col) => (at && r === at[0] && col === at[1] ? 0x41 : 0),
        rest: () => null, fg: () => DEFAULT_COLOUR, bg: () => DEFAULT_COLOUR,
      };
    };
    const lit = (screens: Parameters<typeof summarizeTab>[0]) => summarizeTab(screens).map((c) => (c.hash ? 1 : 0));
    // Two 4 x 4 terminals of 10 px cells side by side at (100, 50) and (150, 50): the box is 90 x 40.
    const at = (src: ScreenSource, id: number, left: number) => ({ source: src, id, left, top: 50, cellWidth: 10, cellHeight: 10 });
    // The left one's top left character: the top left cell (the 100 px before the box count for nothing).
    expect(lit([at(one([0, 0]), 1, 100), at(one(null), 2, 150)])).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    // The right one's bottom right character: the bottom right cell.
    expect(lit([at(one(null), 1, 100), at(one([3, 3]), 2, 150)])).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    // The right one's top left (centre at 155 px, 55 px into the box, past its middle at 45): the right column.
    expect(lit([at(one(null), 1, 100), at(one([0, 0]), 2, 150)])).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
  });

});

describe("a tab's glyph", () => {
  /** A tab of no panes, its area's reads counted. */
  const tab = (enabled: boolean) => {
    const rect = vi.fn(() => ({ left: 0, top: 0, width: 800, height: 600 }) as DOMRect);
    const show = vi.fn();
    const glyph = new TabGlyph({ area: { getBoundingClientRect: rect } as unknown as HTMLElement, panes: () => [], root: () => null, enabled: () => enabled }, show);
    return { glyph, rect, show };
  };

  it('works out nothing while "Show tab activity" is off', async () => {
    vi.useFakeTimers();
    const { glyph, rect } = tab(false);
    glyph.output();
    glyph.relayout();
    await vi.advanceTimersByTimeAsync(1000);
    expect(rect).not.toHaveBeenCalled();
    glyph.dispose();
    vi.useRealTimers();
  });

  it("reads the panes' places from the page after a relayout, not at each frame of output", async () => {
    vi.useFakeTimers();
    const { glyph, rect } = tab(true);
    glyph.output();
    await vi.advanceTimersByTimeAsync(200);
    expect(rect).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 5; i++) {
      glyph.output();
      await vi.advanceTimersByTimeAsync(200);
    }
    expect(rect).toHaveBeenCalledTimes(1);
    glyph.relayout();
    await vi.advanceTimersByTimeAsync(200);
    expect(rect).toHaveBeenCalledTimes(2);
    glyph.dispose();
    vi.useRealTimers();
  });
});
