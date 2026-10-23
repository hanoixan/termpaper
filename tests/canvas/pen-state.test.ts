// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { makeCore, pen, text, write } from './core';

describe('pen state (RFC 9.4)', () => {
  it.each([['DECSC/DECRC', '\x1b7', '\x1b8'], ['SCOSC/SCORC', '\x1b[s', '\x1b[u']])('%s save and restore the pen', async (_, save, restore) => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, save);
    t.setDrawPen(null);
    await write(t, `${restore}a`);
    expect(t.getCellBinding(0, 0)).toEqual([7, 0, 0]);
  });

  it('restores no pen when none was saved', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, '\x1b8a');
    expect(t.drawPen).toBeNull();
    expect(t.getCellBinding(0, 0)).toBeUndefined();
  });

  it.each([['RIS', '\x1bc'], ['DECSTR', '\x1b[!p'], ['a buffer switch', '\x1b[?1049h']])('%s clears the pen', async (_, seq) => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, seq);
    expect(t.drawPen).toBeNull();
  });

  it('does not bring the pen back when leaving the alternate screen', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, '\x1b[?1049h\x1b[?1049la');
    expect(t.drawPen).toBeNull();
  });

  it('keeps counting rows from an anchor trimmed out of the scrollback', async () => {
    const t = makeCore(20, 3, 2);
    t.setDrawPen(pen(7));
    await write(t, 'a\r\n\r\n\r\n\r\n\r\nb');
    const y = t.buffers.active.ybase + t.buffers.active.y;
    expect(t.getCellBinding(y, 0)).toEqual([7, 5, 0]);
  });
});

describe('drawRect (RFC 9.5)', () => {
  it('writes rows of spaces with the pen, and returns to the starting column', async () => {
    const t = makeCore(20, 5);
    await write(t, 'xx');
    t.setDrawPen(pen(7));
    t.drawRect(2, 3);
    t.setDrawPen(null);
    expect(text(t, 0)).toBe('xx   ');
    expect(t.getCellBinding(0, 1)).toBeUndefined();
    expect(t.getCellBinding(0, 2)).toEqual([7, 0, 0]);
    expect(t.getCellBinding(0, 4)).toEqual([7, 0, 2]);
    expect(t.getCellBinding(1, 2)).toEqual([7, 1, 0]);
    expect(t.getCellBinding(1, 4)).toEqual([7, 1, 2]);
    expect([t.buffers.active.x, t.buffers.active.y]).toEqual([2, 2]);
  });

  it('writes the spaces without binding when there is no pen', async () => {
    const t = makeCore(20, 5);
    await write(t, 'abcd\r');
    t.drawRect(1, 2);
    expect(text(t, 0)).toBe('  cd');
    expect(t.getCellBinding(0, 0)).toBeUndefined();
  });
});
