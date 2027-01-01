import { describe, expect, it } from 'vitest';
import { clipped, screenFor, clipAnchor } from '../src/screen-rule';

describe('screenFor', () => {
  it('a pane that fits takes what fits its box', () => {
    expect(screenFor({ cols: 50, rows: 10 }, { cols: 80, rows: 24 }, true)).toEqual({ cols: 50, rows: 10 });
  });

  it('an unfocused pane grows along an axis where its box is larger', () => {
    expect(screenFor({ cols: 100, rows: 10 }, { cols: 80, rows: 24 }, false)).toEqual({ cols: 100, rows: 24 });
    expect(screenFor({ cols: 20, rows: 40 }, { cols: 80, rows: 24 }, false)).toEqual({ cols: 80, rows: 40 });
  });

  it('an unfocused pane never shrinks', () => {
    expect(screenFor({ cols: 6, rows: 4 }, { cols: 80, rows: 24 }, false)).toEqual({ cols: 80, rows: 24 });
  });
});

describe('clipped', () => {
  it('when either axis is larger than the box', () => {
    expect(clipped({ cols: 80, rows: 24 }, { cols: 80, rows: 24 })).toBe(false);
    expect(clipped({ cols: 81, rows: 24 }, { cols: 80, rows: 24 })).toBe(true);
    expect(clipped({ cols: 80, rows: 25 }, { cols: 80, rows: 24 })).toBe(true);
    expect(clipped({ cols: 40, rows: 10 }, { cols: 80, rows: 24 })).toBe(false);
  });
});

/** The clipped screen's place in its box: its lowest text at the bottom, 6 characters of it in view. */
describe('clipAnchor', () => {
  const BOX = { cols: 10, rows: 4 };
  /** A screen of `cols` by `rows`, blank but for `lines` (row index to text). */
  const screen = (cols: number, rows: number, lines: Record<number, string> = {}) =>
    Array.from({ length: rows }, (_, y) => Array.from({ length: cols }, (_, x): string | null => lines[y]?.[x] ?? ''));

  it('a blank screen shows its lower left, as before', () => {
    expect(clipAnchor(screen(20, 10), { cols: 20, rows: 10 }, BOX)).toEqual({ rowsBelow: 0, colsLeft: 0 });
  });

  it('puts the lowest row with text at the bottom of the box', () => {
    expect(clipAnchor(screen(20, 10, { 7: '$ ls' }), { cols: 20, rows: 10 }, BOX)).toEqual({ rowsBelow: 2, colsLeft: 0 });
  });

  it('never shows room above the first row', () => {
    expect(clipAnchor(screen(20, 10, { 1: 'hi' }), { cols: 20, rows: 10 }, BOX).rowsBelow).toBe(6);
  });

  it('moves right until 6 characters of that row are in view', () => {
    expect(clipAnchor(screen(20, 10, { 9: '          abcdefgh' }), { cols: 20, rows: 10 }, BOX).colsLeft).toBe(6);
  });

  it('stops at the row\'s first character when it has fewer than 6', () => {
    expect(clipAnchor(screen(20, 10, { 9: '      abc' }), { cols: 20, rows: 10 }, BOX).colsLeft).toBe(6);
  });

  it('stays at the left when the first 6 are in view', () => {
    expect(clipAnchor(screen(20, 10, { 9: 'abcdefgh' }), { cols: 20, rows: 10 }, BOX).colsLeft).toBe(0);
  });

  it('never moves past the screen\'s right edge', () => {
    expect(clipAnchor(screen(12, 10, { 9: '           x' }), { cols: 12, rows: 10 }, BOX).colsLeft).toBe(2);
  });

  it('is its lower left when the screen fits, and keeps to the bottom when only columns are clipped', () => {
    expect(clipAnchor(screen(8, 3, { 0: 'abc' }), { cols: 8, rows: 3 }, BOX)).toEqual({ rowsBelow: 0, colsLeft: 0 });
    expect(clipAnchor(screen(20, 4, { 1: '            abcdef' }), { cols: 20, rows: 4 }, BOX)).toEqual({ rowsBelow: 0, colsLeft: 8 });
  });

  it('counts a wide character once, and never lands on its second cell', () => {
    const rows = screen(20, 4);
    // Four wide characters from column 8: 日 本 語 字, each a cell and a null.
    ['日', null, '本', null, '語', null, '字', null].forEach((c, i) => { rows[3]![8 + i] = c; });
    rows[3]![16] = 'x';
    rows[3]![17] = 'y';
    const { colsLeft } = clipAnchor(rows, { cols: 20, rows: 4 }, BOX);
    expect(rows[3]![colsLeft]).not.toBeNull();
    // 6 characters (4 wide and x, y) end at column 17: the view [c, c + 10) holds them from c = 8.
    expect(colsLeft).toBe(8);
  });
});
