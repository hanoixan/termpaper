import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { pen } from '../canvas/core';

const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
const text = (t: Terminal, y: number) => t.buffer.normal.getLine(y)?.translateToString(true) ?? '';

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
});
