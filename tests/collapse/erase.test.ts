// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { pen } from '../canvas/core';

const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
const text = (t: Terminal, y: number) => t.buffer.normal.getLine(y)?.translateToString(true) ?? '';
const wrapped = (t: Terminal, ys: number[]) => ys.map((y) => t.buffer.normal.getLine(y)!.isWrapped);

function blank(t: Terminal, y: number): boolean {
  const line = t.buffer.normal.getLine(y)!;
  const cell = t.buffer.normal.getNullCell();
  for (let x = 0; x < line.length; x++) {
    const c = line.getCell(x, cell)!;
    if (!['', ' '].includes(c.getChars()) || !c.isAttributeDefault()) return false;
  }
  return true;
}

describe('Terminal.eraseBound (spec 2.1)', () => {
  it('blanks every cell bound to the handles, scrollback included, and lists their normal-buffer lines', async () => {
    const t = new Terminal({ cols: 10, rows: 3, scrollback: 50, allowProposedApi: true });
    t.setDrawPen(pen(4));
    await write(t, 'aa\r\nbb\r\n');
    t.setDrawPen(pen(9));
    await write(t, 'cc\r\n');
    t.setDrawPen(null);
    await write(t, 'plain\r\n\r\n$ ');
    expect(t.eraseBound(new Set([4]))).toEqual([0, 1]);
    expect([blank(t, 0), blank(t, 1), text(t, 2), text(t, 3)]).toEqual([true, true, 'cc', 'plain']);
    expect(t.getCellBinding(2, 0)?.[0]).toBe(9);
    t.dispose();
  });

  it('blanks bound cells on the alternate screen without listing them', async () => {
    const t = new Terminal({ cols: 10, rows: 3, allowProposedApi: true });
    await write(t, '\x1b[?1049h');
    t.setDrawPen(pen(4));
    await write(t, 'zz');
    t.setDrawPen(null);
    expect(t.eraseBound(new Set([4]))).toEqual([]);
    expect(t.buffer.active.getLine(0)!.translateToString(true)).toBe('');
    t.dispose();
  });

  it('leaves the normal buffer alone when only the alternate screen has the handle', async () => {
    const t = new Terminal({ cols: 10, rows: 3, allowProposedApi: true });
    await write(t, 'keep');
    await write(t, '\x1b[?1049h');
    t.setDrawPen(pen(4));
    await write(t, 'zz');
    t.setDrawPen(null);
    expect(t.eraseBound(new Set([4]))).toEqual([]);
    expect(text(t, 0)).toBe('keep');
    t.dispose();
  });

  it('blanks only the bound cells of a line that also has unbound text', async () => {
    const t = new Terminal({ cols: 10, rows: 3, allowProposedApi: true });
    await write(t, 'ab');
    t.setDrawPen(pen(4));
    await write(t, 'XY');
    t.setDrawPen(null);
    await write(t, 'cd');
    expect(t.eraseBound(new Set([4]))).toEqual([0]);
    expect(text(t, 0)).toBe('ab  cd');
    expect(t.getCellBinding(0, 2)).toBeUndefined();
    t.dispose();
  });

  it('clears the wrapped flag of a row it leaves blank, not of a row with text left', async () => {
    const t = new Terminal({ cols: 4, rows: 5, allowProposedApi: true });
    await write(t, 'ab');
    t.setDrawPen(pen(4));
    await write(t, 'XXXXXXX');
    t.setDrawPen(null);
    await write(t, 'cd\r\n$ ');
    expect(wrapped(t, [1, 2])).toEqual([true, true]);
    expect(t.eraseBound(new Set([4]))).toEqual([0, 1, 2]);
    expect(blank(t, 1)).toBe(true);
    expect(wrapped(t, [1, 2])).toEqual([false, true]);
    expect(text(t, 2)).toBe(' cd');
    t.dispose();
  });

  it('never treats handle 0 as a binding', async () => {
    const t = new Terminal({ cols: 10, rows: 3, allowProposedApi: true });
    await write(t, '\x1b[4:3m\x1b[58;5;1mul\x1b[0m');
    expect(t.buffer.normal.getLine(0)!.getCell(0)!.isAttributeDefault()).toBe(false);
    expect(t.eraseBound(new Set([0]))).toEqual([]);
    expect(text(t, 0)).toBe('ul');
    expect(t.buffer.normal.getLine(0)!.getCell(0)!.isAttributeDefault()).toBe(false);
    t.dispose();
  });

  it('does nothing for no handles', async () => {
    const t = new Terminal({ cols: 10, rows: 3, allowProposedApi: true });
    t.setDrawPen(pen(4));
    await write(t, 'aa');
    expect(t.eraseBound(new Set())).toEqual([]);
    expect(text(t, 0)).toBe('aa');
    t.dispose();
  });
});

describe('Terminal.eraseLines (spec 2.2)', () => {
  it('blanks the lines, with default attributes, clamped to the buffer', async () => {
    const t = new Terminal({ cols: 10, rows: 4, allowProposedApi: true });
    await write(t, 'one\r\n\x1b[41mtwo\x1b[0m\r\nthree\r\n$ ');
    t.eraseLines(1, 1);
    expect([text(t, 0), blank(t, 1), text(t, 2)]).toEqual(['one', true, 'three']);
    t.eraseLines(3, 99);
    expect(blank(t, 3)).toBe(true);
    t.dispose();
  });

  it('clamps a negative start', async () => {
    const t = new Terminal({ cols: 10, rows: 4, allowProposedApi: true });
    await write(t, 'one\r\ntwo\r\n$ ');
    t.eraseLines(-2, 3);
    expect([blank(t, 0), text(t, 1)]).toEqual([true, 'two']);
    t.dispose();
  });

  it('clears the wrapped flag of the rows it blanks; the next row keeps its own', async () => {
    const t = new Terminal({ cols: 4, rows: 5, allowProposedApi: true });
    await write(t, 'aaaabbbbcc\r\n$ ');
    expect(wrapped(t, [1, 2])).toEqual([true, true]);
    t.eraseLines(1, 1);
    expect(wrapped(t, [1, 2])).toEqual([false, true]);
    t.dispose();
  });
});
