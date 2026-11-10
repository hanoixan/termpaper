// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { computeGlyph, DOT_BITS, EMPTY_GLYPH, PaneGlyph, type GlyphSource } from '../src/activity-glyph';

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

  it('shows a dot with characters where their codes plus its X and Y plus the flipflop add up odd', () => {
    // 8 rows (Hd4 2) of 4 columns (W 2), counter 0: Y = 0 row 0, Y = 1 rows 1-2, Y = 2 rows 3-4, Y = 3
    // rows 5-6; the top row (7) in none. "a" 97, "b" 98, "c" 99. Rows given from the top: row 6 is the
    // second line.
    const second = (text: string) => screen(8, 4, ['', text, ...Array(6).fill('')]);
    expect(computeGlyph(second('a   '), 0).code).toBe(0x2800); // 97 + 0 + 3: even.
    expect(computeGlyph(second('b   '), 0).code).toBe(0x2800 + bit(0, 3)); // 98 + 0 + 3: odd.
    expect(computeGlyph(second('aa  '), 0).code).toBe(0x2800 + bit(0, 3)); // 194 + 3.
    expect(computeGlyph(second('ab  '), 0).code).toBe(0x2800); // 195 + 3.
    expect(computeGlyph(second('b   '), 0, 1).code).toBe(0x2800); // 98 + 0 + 3 + 1.
    // The top row is in no rectangle at counter 0.
    expect(computeGlyph(screen(8, 4, ['b   ', ...Array(7).fill('')]), 0).code).toBe(0x2800);
    // The bottom right rectangle at counter 0, dot (1, 0): row 0, columns 2 and 3.
    expect(computeGlyph(screen(8, 4, [...Array(7).fill(''), '   c']), 0).code).toBe(0x2800); // 99 + 1.
    expect(computeGlyph(screen(8, 4, [...Array(7).fill(''), '   b']), 0).code).toBe(0x2800 + bit(1, 0)); // 98 + 1.
  });

  it('leaves a dot with no characters off, whatever its X, Y and the flipflop: an empty screen is U+2800', () => {
    expect(computeGlyph(screen(8, 4, []), 0)).toEqual(EMPTY_GLYPH);
    expect(computeGlyph(screen(8, 4, []), 0, 1)).toEqual(EMPTY_GLYPH);
    // "a" alone in the bottom row: only dot (0, 0) has a character.
    const a = screen(8, 4, [...Array(7).fill(''), 'a   ']);
    expect(computeGlyph(a, 0, 0).code).toBe(0x2800 + bit(0, 0)); // 97 + 0 + 0 + 0.
    expect(computeGlyph(a, 0, 1).code).toBe(0x2800); // 97 + 0 + 0 + 1.
    // Every rectangle with one "a" (rows 0, 1, 3 and 5 from the bottom at counter 0): the dots whose
    // X + Y + flipflop is even show (97 is odd).
    const all = screen(8, 4, ['    ', '    ', 'a a ', '    ', 'a a ', '    ', 'a a ', 'a a ']);
    const even = bit(0, 0) | bit(0, 2) | bit(1, 1) | bit(1, 3);
    expect(computeGlyph(all, 0).code).toBe(0x2800 + even);
    expect(computeGlyph(all, 0, 1).code).toBe(0x2800 + (0xff ^ even));
  });

  it('leaves whitespace out (spaces, tabs, no-break and ideographic spaces), and counts a wide character once', () => {
    const cells: Cell[] = [[0x3000, -1], [0xa0, -1], [0x09, -1], [0x20, -1]];
    expect(computeGlyph(screen(4, 4, [], { cells: { 3: cells } }), 0).code).toBe(0x2800);
    // A wide character (U+4E01, odd) in the bottom row's first cell, its second cell empty: counted once,
    // odd; twice it would be even.
    const wide: Cell[] = [[0x4e01, -1], [0, -1], [0, -1], [0, -1]];
    expect(computeGlyph(screen(4, 4, [], { cells: { 3: wide } }), 0).code).toBe(0x2800 + bit(0, 0));
  });

  it('splits the columns in two, the odd last column in neither', () => {
    // 5 columns: W 2; column 4 belongs to no dot. The top row is in Y = 3.
    expect(computeGlyph(screen(4, 5, ['    a']), 0).code).toBe(0x2800);
    expect(computeGlyph(screen(4, 5, ['  a  ']), 0).code).toBe(0x2800 + bit(1, 3)); // 97 + 1 + 3.
  });

  it('grows the bottom dot with the row counter: rows 0 to n, then Hd4 rows each, never past the screen', () => {
    // 8 rows, Hd4 2. A character in the bottom row is in dot (0, 0) at every counter.
    const bottom = [...Array(7).fill(''), 'a   '];
    expect(computeGlyph(screen(8, 4, bottom), 0).code).toBe(0x2800 + bit(0, 0));
    expect(computeGlyph(screen(8, 4, bottom), 1).code).toBe(0x2800 + bit(0, 0));
    // Row 1: dot (0, 1) at counter 0 (rows 1-2), dot (0, 0) at counter 1 (rows 0-1).
    const one = [...Array(6).fill(''), 'b   ', ''];
    expect(computeGlyph(screen(8, 4, one), 0).code).toBe(0x2800 + bit(0, 1)); // 98 + 0 + 1.
    expect(computeGlyph(screen(8, 4, one), 1).code).toBe(0x2800); // 98 + 0 + 0: even.
    // The top row (7): in no dot at counter 0, in dot (0, 3) at counter 1 (rows 6-7).
    const top = ['b   ', ...Array(7).fill('')];
    expect(computeGlyph(screen(8, 4, top), 0).code).toBe(0x2800);
    expect(computeGlyph(screen(8, 4, top), 1).code).toBe(0x2800 + bit(0, 3)); // 98 + 0 + 3.
    // Nothing above the screen is read, whatever the counter.
    expect(computeGlyph(screen(8, 4, [], { above: ['b   '] }), 1).code).toBe(0x2800);
    // The counter is taken modulo Hd4.
    expect(computeGlyph(screen(8, 4, one), 2).code).toBe(computeGlyph(screen(8, 4, one), 0).code);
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

  it('is empty on a screen under 4 rows or 2 columns, whatever the flipflop', () => {
    expect(computeGlyph(screen(3, 80, ['abc', 'def', 'ghi']), 0)).toEqual(EMPTY_GLYPH);
    expect(computeGlyph(screen(3, 80, ['abc', 'def', 'ghi']), 0, 1)).toEqual(EMPTY_GLYPH);
    expect(computeGlyph(screen(24, 1, ['a']), 0)).toEqual(EMPTY_GLYPH);
  });
});

describe('a pane\'s row counter and flipflop', () => {
  /** A terminal of `rows` rows whose buffer scrolls a line at a time (its base moving down), and resizes. */
  function terminal(rows: number) {
    const listeners: Record<string, (() => void)[]> = { scroll: [], parsed: [], buffer: [], resize: [] };
    const on = (kind: string) => (fn: () => void) => {
      listeners[kind]!.push(fn);
      return { dispose: () => {} };
    };
    const active = { baseY: 0, viewportY: 0, type: 'normal', getLine: () => undefined, getNullCell: () => undefined };
    const term = {
      rows, cols: 80,
      buffer: { active, onBufferChange: on('buffer') },
      onScroll: on('scroll'), onWriteParsed: on('parsed'), onResize: on('resize'),
    };
    const fire = (kind: string) => listeners[kind]!.forEach((fn) => fn());
    return {
      term,
      scroll(lines: number) {
        for (let i = 0; i < lines; i++) {
          active.baseY++;
          active.viewportY++;
          fire('scroll');
        }
      },
      resize(newRows: number) {
        term.rows = newRows;
        fire('resize');
      },
    };
  }

  it('counts lines modulo Hd4, the flipflop turning at each wrap; a resize sets the counter to 0 and leaves the flipflop', () => {
    const t = terminal(8); // Hd4 2.
    const g = new PaneGlyph(t.term as unknown as Terminal, () => {});
    t.scroll(3);
    expect([g.rowCounter, g.wraps, g.flipflop]).toEqual([1, 1, 1]);
    t.resize(12); // Hd4 3.
    expect([g.rowCounter, g.wraps, g.flipflop]).toEqual([0, 1, 1]);
    t.scroll(2);
    expect([g.rowCounter, g.flipflop]).toEqual([2, 1]);
    t.scroll(1);
    expect([g.rowCounter, g.wraps, g.flipflop]).toEqual([0, 2, 0]);
    g.dispose();
  });
});
