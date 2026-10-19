import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
const text = (t: Terminal, y: number) => t.buffer.normal.getLine(y)?.translateToString(true) ?? '';
const lines = (t: Terminal) => Array.from({ length: t.buffer.normal.length }, (_, y) => text(t, y));

async function term(rows: number, content: string) {
  const t = new Terminal({ cols: 10, rows, scrollback: 50, allowProposedApi: true });
  await write(t, content);
  return t;
}

describe('Terminal.deleteLines (spec 3.5)', () => {
  it('deletes lines above the cursor and moves the rest up, the cursor with them', async () => {
    const t = await term(6, 'a\r\n\r\n\r\nb\r\n$ ');
    expect(t.deleteLines(1, 2)).toBe(true);
    expect(lines(t).slice(0, 3)).toEqual(['a', 'b', '$ ']);
    expect([t.buffer.normal.cursorY, t.buffer.normal.cursorX]).toEqual([2, 2]);
    expect(t.buffer.normal.length).toBe(6);
    t.dispose();
  });

  it('takes the lines from the scrollback first, keeping the cursor on its screen row', async () => {
    const t = await term(3, '1\r\n2\r\n3\r\n\r\n\r\n4\r\n$ ');
    const base = t.buffer.normal.baseY;
    const cursorY = t.buffer.normal.cursorY;
    expect(t.deleteLines(3, 2)).toBe(true);
    expect(t.buffer.normal.baseY).toBe(base - 2);
    expect(t.buffer.normal.cursorY).toBe(cursorY);
    expect(lines(t).filter((s) => s !== '')).toEqual(['1', '2', '3', '4', '$ ']);
    t.dispose();
  });

  it('moves markers below the deleted lines and disposes those inside them', async () => {
    const t = await term(8, 'x\r\n\r\n\r\ny\r\n$ ');
    const inside = t.registerMarker(-3)!; // line 1
    const below = t.registerMarker(-1)!;  // line 3, "y"
    t.deleteLines(1, 2);
    expect(inside.isDisposed).toBe(true);
    expect(below.line).toBe(1);
    t.dispose();
  });

  it('clears the wrapped flag of the line after the deleted ones', async () => {
    const t = await term(6, 'p\r\n' + ' '.repeat(10) + 'q\r\n$ ');
    expect(t.buffer.normal.getLine(2)!.isWrapped).toBe(true);
    t.deleteLines(1, 1);
    expect(text(t, 1)).toBe('q');
    expect(t.buffer.normal.getLine(1)!.isWrapped).toBe(false);
    t.dispose();
  });

  it('refuses lines at or below the cursor, bad ranges and the alternate screen', async () => {
    const t = await term(6, 'a\r\nb\r\n$ ');
    expect(t.deleteLines(2, 1)).toBe(false);
    expect(t.deleteLines(1, 2)).toBe(false);
    expect(t.deleteLines(-1, 1)).toBe(false);
    expect(t.deleteLines(0, 0)).toBe(false);
    await write(t, '\x1b[?1049h');
    expect(t.deleteLines(0, 1)).toBe(false);
    await write(t, '\x1b[?1049l');
    expect(lines(t).slice(0, 3)).toEqual(['a', 'b', '$ ']);
    t.dispose();
  });
});
