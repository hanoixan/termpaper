import { describe, expect, it } from 'vitest';
import { makeCore, pen, write } from './core';

describe('boundHandles (spec 2.5): every handle any cell holds, in both buffers', () => {
  it('keeps normal-buffer handles while the alternate screen is active', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, 'ab');
    t.setDrawPen(null);
    await write(t, '\x1b[?1049h');
    expect(t.boundHandles()).toEqual(new Set([7]));
  });

  it('includes a handle bound only in the alternate buffer, and scrollback', async () => {
    const t = makeCore(20, 2, 100);
    t.setDrawPen(pen(5));
    await write(t, 'x\r\n\r\n\r\n\r\n');
    t.setDrawPen(null);
    await write(t, '\x1b[?1049h');
    t.setDrawPen(pen(9));
    await write(t, 'y');
    expect(t.boundHandles()).toEqual(new Set([5, 9]));
  });
});

describe('boundLines (RFC 3.8): each handle\'s lowest line in the buffer shown', () => {
  it('maps every handle to the last line holding it, within a range of lines if given', async () => {
    const t = makeCore(20, 4, 100);
    t.setDrawPen(pen(5));
    await write(t, 'a\r\nb\r\n');
    t.setDrawPen(pen(6));
    await write(t, 'c');
    t.setDrawPen(null);
    expect(t.boundLines()).toEqual(new Map([[5, 1], [6, 2]]));
    expect(t.boundLines(0, 1)).toEqual(new Map([[5, 0]]));
    expect(t.boundLines(2, 3)).toEqual(new Map([[6, 2]]));
  });

  it('looks only at the active buffer', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, 'ab');
    t.setDrawPen(null);
    await write(t, '\x1b[?1049h');
    expect(t.boundLines()).toEqual(new Map());
  });
});
