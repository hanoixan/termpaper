// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { computeGlyph, DOT_BITS, EMPTY_GLYPH, type GlyphSource } from '../src/activity-glyph';

/** A cell: its code (0 empty, or a wide character's second cell) and foreground palette index (-1 default). */
type Cell = [code: number, palette: number];

/**
 * A screen of `rows` x `cols`, its rows given from the top as text (a space empty), `above` the scrollback
 * lines just above it (the nearest last), and `colours` a palette index for a row's (from the top) cells.
 */
function screen(rows: number, cols: number, lines: string[], opts: { above?: string[]; colours?: Record<number, number>; cells?: Record<number, Cell[]> } = {}): GlyphSource {
  const toCells = (text: string): Cell[] => Array.from({ length: cols }, (_, i) => [text.codePointAt(i) ?? 0, -1] as Cell)
    .map(([code, p]) => [code === 0x20 ? 0x20 : code, p] as Cell);
  // All rows from the bottom up: the screen's, then the scrollback's.
  const screenRows = Array.from({ length: rows }, (_, i) => opts.cells?.[i] ?? toCells(lines[i] ?? ''));
  for (const [row, p] of Object.entries(opts.colours ?? {})) for (const c of screenRows[Number(row)]!) c[1] = p;
  const up: Cell[][] = [...screenRows].reverse().concat([...(opts.above ?? [])].reverse().map(toCells));
  let line: Cell[] | undefined;
  return {
    rows,
    cols,
    load: (r) => !!(line = up[r]),
    code: (col) => line?.[col]?.[0] ?? 0,
    palette: (col) => line?.[col]?.[1] ?? -1,
  };
}

/** The bit of dot (X, Y), Y = 0 at the bottom. */
const bit = (x: number, y: number) => DOT_BITS[x]![y]!;

describe('the activity glyph from the screen', () => {
  it('maps the 2 x 4 dots to the Braille block\'s bits: dots 1, 2, 3, 7 down the left, 4, 5, 6, 8 down the right', () => {
    expect([bit(0, 3), bit(0, 2), bit(0, 1), bit(1, 3), bit(1, 2), bit(1, 1), bit(0, 0), bit(1, 0)]).toEqual([1, 2, 4, 8, 16, 32, 64, 128]);
  });

  it('lights a dot whose rectangle\'s character codes add up odd', () => {
    // 8 rows (Hd4 2) of 4 columns (W 2). 'a' is 97 (odd), 'b' 98 (even).
    const top = ['a   ', '    ', '    ', '    ', '    ', '    ', '    ', '   b'];
    expect(computeGlyph(screen(8, 4, top), 0)).toEqual({ code: 0x2800 + bit(0, 3), colour: 'text' });
    // Two odd codes make an even sum: off. An even and an odd: on.
    expect(computeGlyph(screen(8, 4, ['aa  ', ...Array(7).fill('')]), 0).code).toBe(0x2800);
    expect(computeGlyph(screen(8, 4, ['ab  ', ...Array(7).fill('')]), 0).code).toBe(0x2800 + bit(0, 3));
    // The bottom right rectangle: rows 0 and 1 from the bottom, columns 2 and 3.
    expect(computeGlyph(screen(8, 4, [...Array(6).fill(''), '   c', '    ']), 0).code).toBe(0x2800 + bit(1, 0));
  });

  it('every dot at once: each rectangle an odd character', () => {
    const lines = ['a a ', '    ', 'a a ', '    ', 'a a ', '    ', 'a a ', '    '];
    expect(computeGlyph(screen(8, 4, lines), 0).code).toBe(0x28ff);
  });

  it('leaves whitespace out (spaces, tabs, no-break and ideographic spaces), and counts a wide character once', () => {
    const cells: Cell[] = [[0x3000, -1], [0xa0, -1], [0x09, -1], [0x20, -1]];
    expect(computeGlyph(screen(4, 4, [], { cells: { 0: cells } }), 0).code).toBe(0x2800);
    // A wide character (U+4E01, odd) in its first cell, its second cell empty: once, odd.
    const wide: Cell[] = [[0x4e01, -1], [0, -1], [0, -1], [0, -1]];
    expect(computeGlyph(screen(4, 4, [], { cells: { 0: wide } }), 0).code).toBe(0x2800 + bit(0, 3));
  });

  it('splits the columns in two, the odd last column in neither', () => {
    // 5 columns: W 2; column 4 belongs to no dot.
    expect(computeGlyph(screen(4, 5, ['    a']), 0).code).toBe(0x2800);
    expect(computeGlyph(screen(4, 5, ['  a  ']), 0).code).toBe(0x2800 + bit(1, 3));
  });

  it('moves the rectangles up the screen with the row counter, taking scrollback rows above the top', () => {
    // 8 rows, Hd4 2: the counter at 1 moves each rectangle up a row.
    const lines = ['    ', '    ', '    ', '    ', '    ', '    ', '    ', 'a   '];
    expect(computeGlyph(screen(8, 4, lines), 0).code).toBe(0x2800 + bit(0, 0));
    expect(computeGlyph(screen(8, 4, lines), 1).code).toBe(0x2800);
    // The top dot's rectangle at counter 1 is rows 7 and 8: row 8 is the scrollback line just above.
    expect(computeGlyph(screen(8, 4, Array(8).fill(''), { above: ['a   '] }), 1).code).toBe(0x2800 + bit(0, 3));
    expect(computeGlyph(screen(8, 4, Array(8).fill(''), { above: ['a   '] }), 0).code).toBe(0x2800);
    // None above: empty. The counter is taken modulo Hd4.
    expect(computeGlyph(screen(8, 4, lines), 2).code).toBe(computeGlyph(screen(8, 4, lines), 0).code);
  });

  it('is in the text colour, yellow where yellow text is in the grid, red where red is (over yellow)', () => {
    const lines = ['ab  ', 'cd  ', '    ', '    '];
    expect(computeGlyph(screen(4, 4, lines), 0).colour).toBe('text');
    expect(computeGlyph(screen(4, 4, lines, { colours: { 1: 3 } }), 0).colour).toBe('yellow');
    expect(computeGlyph(screen(4, 4, lines, { colours: { 1: 11 } }), 0).colour).toBe('yellow');
    expect(computeGlyph(screen(4, 4, lines, { colours: { 0: 1, 1: 3 } }), 0).colour).toBe('red');
    expect(computeGlyph(screen(4, 4, lines, { colours: { 0: 9 } }), 0).colour).toBe('red');
    // 256 colours and true colour (not 1, 3, 9, 11) and spaces in red count for nothing.
    expect(computeGlyph(screen(4, 4, lines, { colours: { 0: 196 } }), 0).colour).toBe('text');
    expect(computeGlyph(screen(4, 4, ['    ', '    ', '    ', '    '], { colours: { 0: 1 } }), 0).colour).toBe('text');
  });

  it('is empty on a screen under 4 rows or 2 columns', () => {
    expect(computeGlyph(screen(3, 80, ['abc', 'def', 'ghi']), 0)).toEqual(EMPTY_GLYPH);
    expect(computeGlyph(screen(24, 1, ['a']), 0)).toEqual(EMPTY_GLYPH);
  });
});
