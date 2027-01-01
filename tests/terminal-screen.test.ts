import { describe, expect, it } from 'vitest';
import { applyScreen, clipOffsetPx, replaceClipped, type ScreenTerminal } from '../src/terminal-screen';

/** A terminal of `cols` by `rows` with 10 x 20 px cells, its screen's text `lines` (row to text). */
function term(cols: number, rows: number, lines: Record<number, string> = {}) {
  const host = document.createElement('div');
  const el = document.createElement('div');
  host.appendChild(el);
  document.body.appendChild(host);
  let cellsRead = 0;
  const t = {
    cols, rows, element: el, lines,
    cellsRead: () => cellsRead,
    resize(c: number, r: number) { t.cols = c; t.rows = r; },
    cellSize: () => ({ css: { width: 10, height: 20 }, device: { width: 10, height: 20 } }),
    buffer: {
      active: {
        baseY: 0,
        getLine: (y: number) => ({
          translateToString: (trimRight?: boolean) => {
            const text = (t.lines[y] ?? '').padEnd(t.cols);
            return trimRight ? text.trimEnd() : text;
          },
          getCell: (x: number) => {
            cellsRead++;
            const ch = t.lines[y]?.[x] ?? '';
            return { getChars: () => ch, getWidth: () => 1 };
          },
        }),
      },
    },
  };
  return { t: t as unknown as ScreenTerminal & { lines: Record<number, string>; cellsRead(): number }, host, el };
}

describe("a clipped screen's place", () => {
  it('puts its lowest text at the bottom of the box, 6 characters of it in view', () => {
    const { t, host, el } = term(20, 10, { 7: '          abcdefgh' });
    applyScreen(t, { cols: 10, rows: 4 }, { fitting: false });
    expect(host.classList.contains('screen-clipped')).toBe(true);
    expect(el.style.bottom).toBe('-40px');
    expect(el.style.left).toBe('-60px');
    expect(clipOffsetPx(t)).toEqual({ x: 60, y: 40 });
  });

  it('a screen that fits has no offset', () => {
    const { t, el } = term(20, 10, { 7: 'abc' });
    applyScreen(t, { cols: 30, rows: 12 }, { fitting: false });
    expect(el.style.bottom).toBe('');
    expect(el.style.left).toBe('');
    expect(clipOffsetPx(t)).toEqual({ x: 0, y: 0 });
  });

  it('follows its text when it changes', () => {
    const { t, el } = term(20, 10, { 9: 'abc' });
    applyScreen(t, { cols: 10, rows: 4 }, { fitting: false });
    expect(el.style.bottom).toBe('0px');
    t.lines = { 5: 'abc' };
    replaceClipped(t);
    expect(el.style.bottom).toBe('-80px');
  });
});

describe("a clipped screen's place, in px", () => {
  it('leaves no room above the first row where the box is a part of a cell taller than its rows', () => {
    const { t, host, el } = term(20, 10, { 1: 'hi' });
    // 4 rows of 20 px fit the box, with 10 px over.
    Object.defineProperty(host, 'clientHeight', { configurable: true, get: () => 90 });
    Object.defineProperty(host, 'clientWidth', { configurable: true, get: () => 100 });
    applyScreen(t, { cols: 10, rows: 4 }, { fitting: false });
    // 200 px of screen in 90: moved down 110 px at most, not 6 rows' 120.
    expect(el.style.bottom).toBe('-110px');
  });

  it('reads the cells of its anchor row only', () => {
    const { t } = term(20, 10, { 7: 'abc' });
    applyScreen(t, { cols: 10, rows: 4 }, { fitting: false });
    expect(t.cellsRead()).toBeLessThanOrEqual(20);
  });
});
