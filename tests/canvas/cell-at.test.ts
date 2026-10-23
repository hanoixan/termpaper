// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { cellAtPoint } from 'browser/canvas/CellAt';

const rect = { left: 100, top: 50 };
const cell = { width: 8, height: 16 };

describe('cellAtPoint (RFC 9.11)', () => {
  it('finds the cell under a point and the point inside it', () => {
    expect(cellAtPoint(rect, cell, 80, 24, 0, 100, 50)).toEqual({ line: 0, col: 0, x: 0, y: 0, width: 8, height: 16 });
    expect(cellAtPoint(rect, cell, 80, 24, 0, 129, 89)).toEqual({ line: 2, col: 3, x: 5, y: 7, width: 8, height: 16 });
  });

  it('counts lines in the buffer, from the top of the viewport', () => {
    expect(cellAtPoint(rect, cell, 80, 24, 1000, 101, 51)?.line).toBe(1000);
    expect(cellAtPoint(rect, cell, 80, 24, 1000, 101, 67)?.line).toBe(1001);
  });

  it('is undefined outside the grid', () => {
    for (const [x, y] of [[99, 60], [110, 49], [100 + 80 * 8, 60], [110, 50 + 24 * 16]]) {
      expect(cellAtPoint(rect, cell, 80, 24, 0, x, y)).toBeUndefined();
    }
  });

  it('is undefined before the cell size is known', () => {
    expect(cellAtPoint(rect, { width: 0, height: 16 }, 80, 24, 0, 110, 60)).toBeUndefined();
  });
});

describe('Terminal.cellAt', () => {
  it('is part of the public API, and undefined before the terminal is opened', () => {
    const t = new Terminal({ cols: 10, rows: 4 });
    expect(t.cellAt(0, 0)).toBeUndefined();
    t.dispose();
  });
});
