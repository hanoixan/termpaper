// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { ANY, makeCore, pen, text, write } from './core';

describe('binding printed cells (RFC 9.4, 9.7.3)', () => {
  it('binds from the anchor, the first character printed after the pen is set', async () => {
    const t = makeCore();
    await write(t, 'xy');
    t.setDrawPen(pen(7));
    await write(t, 'ab');
    expect(t.getCellBinding(0, 0)).toBeUndefined();
    expect(t.getCellBinding(0, 2)).toEqual([7, 0, 0]);
    expect(t.getCellBinding(0, 3)).toEqual([7, 0, 1]);
  });

  it('adds the offset o to every cell', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7, { offset: [1, 2] }));
    await write(t, 'ab');
    expect(t.getCellBinding(0, 1)).toEqual([7, 1, 3]);
  });

  it('keeps the row through soft wraps and counts hard line moves', async () => {
    const t = makeCore(10);
    t.setDrawPen(pen(7));
    await write(t, 'abcdefghijKL\r\nM');
    expect(t.getCellBinding(1, 0)).toEqual([7, 0, 10]);
    expect(t.getCellBinding(1, 1)).toEqual([7, 0, 11]);
    expect(t.getCellBinding(2, 0)).toEqual([7, 1, 0]);
  });

  it('counts logical columns across thousands of wraps, in time linear in the text', async () => {
    const t = makeCore(10, 5, 20000);
    t.setDrawPen(pen(7));
    // Counted, not timed: the buffer's lines looked up while printing. Rescanning the wrapped lines before
    // each character would look up about 10^9 here (20000 lines of 10 columns, each char rescanning its
    // line's wraps); the pen's wrap cache keeps it to about one and a third a character.
    const get = vi.spyOn(t.buffers.active.lines, 'get');
    await write(t, 'x'.repeat(200000));
    expect(get.mock.calls.length).toBeLessThan(2 * 200000);
    get.mockRestore();
    expect(t.getCellBinding(0, 0)).toEqual([7, 0, 0]);
    expect(t.getCellBinding(5000, 3)).toEqual([7, 0, 50003]);
    expect(t.getCellBinding(19999, 9)).toEqual([7, 0, 199999]);
  });

  it('counts logical columns across wraps while the top lines are trimmed', async () => {
    const t = makeCore(10, 5, 10);
    t.setDrawPen(pen(7));
    await write(t, 'x'.repeat(200) + '\r\nab');
    const b = t.buffers.active;
    expect(t.getCellBinding(b.ybase + b.y - 1, 9)).toEqual([7, 0, 199]);
    expect(t.getCellBinding(b.ybase + b.y - 1, 0)).toEqual([7, 0, 190]);
    expect(t.getCellBinding(b.ybase + b.y, 1)).toEqual([7, 1, 1]);
  });

  it('counts each LF, IND and NEL at the bottom margin of a scroll region as a line move', async () => {
    const t = makeCore(20, 6);
    await write(t, '\x1b[2;5r\x1b[5;1H');
    t.setDrawPen(pen(7));
    await write(t, 'a\r\nb\x1bEc\r\x1bDd');
    expect([1, 2, 3, 4].map((y) => text(t, y))).toEqual(['a', 'b', 'c', 'd']);
    expect([1, 2, 3, 4].map((y) => t.getCellBinding(y, 0))).toEqual([[7, 0, 0], [7, 1, 0], [7, 2, 0], [7, 3, 0]]);
  });

  it('counts RI at the top margin of a scroll region as a line move up', async () => {
    const t = makeCore(20, 6);
    await write(t, '\x1b[2;5r\x1b[2;1H');
    t.setDrawPen(pen(7));
    await write(t, 'a\r\x1bMb');
    expect([1, 2].map((y) => text(t, y))).toEqual(['b', 'a']);
    expect(t.getCellBinding(2, 0)).toEqual([7, 0, 0]);
    expect(t.getCellBinding(1, 0)).toEqual([7, -1, 0]);
  });

  it('sets the column from cursor moves, in logical columns', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, 'a\x1b[6Gb\x1b[2Dc');
    expect(t.getCellBinding(0, 5)).toEqual([7, 0, 5]);
    expect(t.getCellBinding(0, 4)).toEqual([7, 0, 4]);
  });

  it('keeps bindings through reflow', async () => {
    const t = makeCore(10, 5);
    t.setDrawPen(pen(7));
    // The newline moves the cursor off the wrapped line; xterm never reflows the line holding it.
    await write(t, 'abcdefghijklmno\r\n');
    t.setDrawPen(null);
    t.resize(5, 5);
    expect(text(t, 2)).toBe('klmno');
    expect(t.getCellBinding(2, 2)).toEqual([7, 0, 12]);
    t.resize(10, 5);
    expect(text(t, 1)).toBe('klmno');
    expect(t.getCellBinding(1, 2)).toEqual([7, 0, 12]);
  });

  it('moves bindings with their characters on ICH and DCH', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, 'abc');
    t.setDrawPen(null);
    await write(t, '\r\x1b[2@');
    expect(t.getCellBinding(0, 0)).toBeUndefined();
    expect(t.getCellBinding(0, 2)).toEqual([7, 0, 0]);
    await write(t, '\x1b[1P');
    expect(t.getCellBinding(0, 1)).toEqual([7, 0, 0]);
  });

  it('never binds erased or scrolled-in cells, even during a run', async () => {
    const t = makeCore(20, 5);
    t.setDrawPen(pen(7));
    await write(t, 'abc\r\x1b[K');
    expect(t.getCellBinding(0, 0)).toBeUndefined();
    await write(t, '\n\n\n\n\n\n');
    expect(t.getCellBinding(t.buffers.active.ybase + 4, 0)).toBeUndefined();
  });

  it('clears a binding when overwritten outside a run, and replaces it inside one', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, 'ab');
    t.setDrawPen(null);
    await write(t, '\rx');
    expect(t.getCellBinding(0, 0)).toBeUndefined();
    expect(t.getCellBinding(0, 1)).toEqual([7, 0, 1]);
    t.setDrawPen(pen(9));
    await write(t, '\ry');
    expect(t.getCellBinding(0, 0)).toEqual([9, 0, 0]);
  });

  it('binds both cells of a wide character, and leaves combining marks on their base', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7));
    await write(t, '中éf');
    expect(t.getCellBinding(0, 0)).toEqual([7, 0, 0]);
    expect(t.getCellBinding(0, 1)).toEqual([7, 0, 1]);
    expect(t.getCellBinding(0, 2)).toEqual([7, 0, 2]);
    expect(t.getCellBinding(0, 3)).toEqual([7, 0, 3]);
    expect(t.getCellBinding(0, 4)).toBeUndefined();
  });
});

describe('glyph runs (RFC 9.4)', () => {
  it('picks the texture by code point, within u … u+n−1 and the grid', async () => {
    const t = makeCore();
    t.setDrawPen(pen(100, { glyph: { base: 65, count: 3, handles: [100, 101, 102], masks: [ANY, ANY, ANY] } }));
    await write(t, 'ABCDa');
    expect(t.getCellBinding(0, 0)).toEqual([100, 0, 0]);
    expect(t.getCellBinding(0, 1)).toEqual([101, 0, 0]);
    expect(t.getCellBinding(0, 2)).toEqual([102, 0, 0]);
    expect(t.getCellBinding(0, 3)).toBeUndefined();
    expect(t.getCellBinding(0, 4)).toBeUndefined();
  });

  it('skips ids that left the grid', async () => {
    const t = makeCore();
    t.setDrawPen(pen(100, { glyph: { base: 65, handles: [100, 0, 102], masks: [ANY, ANY, ANY] } }));
    await write(t, 'AB');
    expect(t.getCellBinding(0, 1)).toBeUndefined();
  });

  it('gives a wide glyph offsets 0,0 and 0,1', async () => {
    const t = makeCore();
    t.setDrawPen(pen(5, { glyph: { base: 0x4e2d, handles: [5], masks: [ANY] } }));
    await write(t, '中');
    expect(t.getCellBinding(0, 0)).toEqual([5, 0, 0]);
    expect(t.getCellBinding(0, 1)).toEqual([5, 0, 1]);
  });
});

describe('the mask (RFC 9.7.1)', () => {
  it('tests the stored background, however set, ignoring inverse', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7, { mask: { kind: 'palette', index: 4 } }));
    await write(t, '\x1b[44ma\x1b[49mb\x1b[7;44mc\x1b[0;48;5;4md');
    expect(t.getCellBinding(0, 0)).toEqual([7, 0, 0]);
    expect(t.getCellBinding(0, 1)).toBeUndefined();
    expect(t.getCellBinding(0, 2)).toEqual([7, 0, 2]);
    expect(t.getCellBinding(0, 3)).toEqual([7, 0, 3]);
  });

  it('matches only the default background, or only an exact true colour', async () => {
    const t = makeCore();
    t.setDrawPen(pen(7, { mask: { kind: 'default' } }));
    await write(t, 'a\x1b[41mb\x1b[0m');
    expect(t.getCellBinding(0, 0)).toEqual([7, 0, 0]);
    expect(t.getCellBinding(0, 1)).toBeUndefined();
    t.setDrawPen(pen(8, { mask: { kind: 'rgb', rgb: 0x123456 } }));
    await write(t, '\r\n\x1b[48;2;18;52;86mx\x1b[48;2;18;52;87my');
    expect(t.getCellBinding(1, 0)).toEqual([8, 0, 0]);
    expect(t.getCellBinding(1, 1)).toBeUndefined();
  });
});
