// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { classify, colourOf, DEFAULT_COLOUR, summarize, summarizePlaced, TRUE_COLOUR, xtermRgb, type ScreenSource } from '../src/screen-summary';

/** A cell: its first code point (0 empty), the rest of its code points, its foreground and background. */
interface Cell { code: number; rest?: string; fg?: number; bg?: number }

/** A screen of `rows` x `cols` from text rows (top first; a space is whitespace), and cells set by place. */
function screen(rows: number, cols: number, lines: string[], set: Record<string, Cell> = {}): ScreenSource {
  const grid: Cell[][] = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => set[`${r},${c}`] ?? { code: (lines[r] ?? '').codePointAt(c) ?? 0 }));
  let line: Cell[] | undefined;
  return {
    rows,
    cols,
    load: (r) => !!(line = grid[r]),
    code: (c) => line?.[c]?.code ?? 0,
    rest: (c) => line?.[c]?.rest ?? null,
    fg: (c) => line?.[c]?.fg ?? DEFAULT_COLOUR,
    bg: (c) => line?.[c]?.bg ?? DEFAULT_COLOUR,
  };
}

const hashes = (src: ScreenSource, h = 4, w = 2) => summarize(src, h, w).map((c) => c.hash);

describe('a screen summed up as cells', () => {
  it('spreads the cells evenly: rows at floor(r * rows / H), columns at floor(c * cols / W), every one in a cell', () => {
    // 10 rows: row edges 0, 2, 5, 7, 10. A character in row 4 is in the second cell row; in row 5, the third.
    const at = (r: number, c: number) => hashes(screen(10, 5, [], { [`${r},${c}`]: { code: 0x41 } })).map((h) => (h ? 1 : 0));
    expect(at(4, 0)).toEqual([0, 0, 1, 0, 0, 0, 0, 0]);
    expect(at(5, 0)).toEqual([0, 0, 0, 0, 1, 0, 0, 0]);
    // 5 columns: the edge at 2; the last column is in the right cell.
    expect(at(0, 1)).toEqual([1, 0, 0, 0, 0, 0, 0, 0]);
    expect(at(0, 2)).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
    expect(at(9, 4)).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    // Any H and W.
    expect(summarize(screen(6, 6, []), 3, 3)).toHaveLength(9);
  });

  it('hashes each character with its place in the cell; whitespace alone is 0, a real hash never 0', () => {
    const one = hashes(screen(8, 8, ['A']))[0]!;
    const moved = hashes(screen(8, 8, [' A']))[0]!;
    expect(one).not.toBe(0);
    expect(moved).not.toBe(one);
    expect(hashes(screen(8, 8, ['A']))[0]).toBe(one);
    // Spaces, a no-break space and an ideographic space: 0.
    expect(hashes(screen(8, 8, ['  　']))[0]).toBe(0);
    // A combined character's other code points count too.
    const combined = hashes(screen(8, 8, [], { '0,0': { code: 0x65, rest: '́' } }))[0];
    expect(combined).not.toBe(hashes(screen(8, 8, ['e']))[0]);
    // 32 bits.
    expect(one).toBeLessThanOrEqual(0xffffffff);
  });

  it('judges red and yellow by hue on the standard xterm palette, true colour as given; defaults are other', () => {
    expect(xtermRgb(1)).toEqual([0xcd, 0, 0]);
    expect(xtermRgb(196)).toEqual([255, 0, 0]);
    expect(xtermRgb(244)).toEqual([128, 128, 128]);
    expect([1, 9, 196, 160].map(colourOf)).toEqual(['red', 'red', 'red', 'red']);
    expect([3, 11, 226, 220].map(colourOf)).toEqual(['yellow', 'yellow', 'yellow', 'yellow']);
    expect([0, 2, 4, 7, 15, 244, 208].map(colourOf)).toEqual(['other', 'other', 'other', 'other', 'other', 'other', 'other']);
    expect(colourOf(DEFAULT_COLOUR)).toBe('other');
    expect(colourOf(TRUE_COLOUR + 0xe03030)).toBe('red');
    expect(colourOf(TRUE_COLOUR + 0xf0d020)).toBe('yellow');
    // Too dark, too light, too grey: other.
    expect(classify(60, 0, 0)).toBe('other');
    expect(classify(255, 230, 230)).toBe('other');
    expect(classify(160, 120, 120)).toBe('other');
  });

  it('takes the colour of most precedence from the text\'s foregrounds and backgrounds, not a background behind spaces', () => {
    const colours = (set: Record<string, Cell>) => summarize(screen(8, 8, [], set), 4, 2)[0]!.colour;
    expect(colours({})).toBe('none');
    expect(colours({ '0,0': { code: 0x41 } })).toBe('other');
    expect(colours({ '0,0': { code: 0x41, fg: 3 }, '0,1': { code: 0x42 } })).toBe('yellow');
    expect(colours({ '0,0': { code: 0x41, fg: 3 }, '0,1': { code: 0x42, bg: 1 } })).toBe('red');
    // A red background behind a space: nothing.
    expect(colours({ '0,0': { code: 0x20, bg: 1 } })).toBe('none');
    expect(colours({ '0,0': { code: 0x20, bg: 1 }, '0,1': { code: 0x41 } })).toBe('other');
  });
});

describe('several screens placed in one area (a tab\'s panes)', () => {
  const lit = (cells: { hash: number }[]) => cells.map((c) => (c.hash ? 1 : 0));
  /** A screen placed with 10 px cells at (left, top). */
  const placed = (src: ScreenSource, id: number, left: number, top: number) => ({ source: src, id, left, top, cellWidth: 10, cellHeight: 10 });

  it('a single screen filling the area sums up as it does alone (with a different hash: its id and places)', () => {
    const src = screen(8, 4, ['A', '', '', '', '', '', '', '   B']);
    expect(lit(summarizePlaced([placed(src, 7, 0, 0)], 40, 80, 4, 2))).toEqual(lit(summarize(src, 4, 2)));
  });

  it('two panes side by side and stacked light their own halves and quarters', () => {
    // An 80 x 80 area: two 4 x 8 screens side by side, a character at each one's top left.
    const a = screen(8, 4, ['A']);
    const b = screen(8, 4, ['B']);
    expect(lit(summarizePlaced([placed(a, 1, 0, 0), placed(b, 2, 40, 0)], 80, 80, 4, 2))).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
    // Stacked, 4 rows each: the lower one's top left is in the third row of cells.
    const c = screen(4, 8, ['C']);
    const d = screen(4, 8, ['D']);
    expect(lit(summarizePlaced([placed(c, 1, 0, 0), placed(d, 2, 0, 40)], 80, 80, 4, 2))).toEqual([1, 0, 0, 0, 1, 0, 0, 0]);
  });

  it('counts a character once, in the cell that holds its centre', () => {
    // A screen whose cells straddle the column edge at 40 px: its column 3 runs 35-45, centre 40, the right cell.
    const s = screen(1, 8, ['   X']);
    expect(lit(summarizePlaced([placed(s, 1, 5, 0)], 80, 80, 4, 2))).toEqual([0, 1, 0, 0, 0, 0, 0, 0]);
    // Outside the area: no cell.
    expect(lit(summarizePlaced([placed(screen(1, 1, ['X']), 1, 90, 0)], 80, 80, 4, 2))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });
});
