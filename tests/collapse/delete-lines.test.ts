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

/** A terminal opened in the document (jsdom), for what needs the viewport or the selection service. */
async function opened(rows: number, content: string) {
  if (!window.matchMedia) {
    (window as any).matchMedia = () => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} });
  }
  const el = document.createElement('div');
  document.body.appendChild(el);
  const t = new Terminal({ cols: 10, rows, scrollback: 50, allowProposedApi: true });
  t.open(el);
  await write(t, content);
  return { t, done: () => { t.dispose(); el.remove(); } };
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

  it('keeps a scrolled-up view on the same content, and fires a scroll event', async () => {
    const { t, done } = await opened(3, '1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7\r\n8\r\n9\r\n$ ');
    t.scrollLines(-5);
    expect(t.buffer.normal.viewportY).toBe(2);
    const seen: number[] = [];
    t.onScroll((p) => seen.push(p));
    expect(t.deleteLines(0, 2)).toBe(true);
    expect(t.buffer.normal.viewportY).toBe(0);
    expect(text(t, t.buffer.normal.viewportY)).toBe('3');
    expect(seen).toEqual([0]);
    done();
  });

  it('shows the first line after the range when the view starts inside it', async () => {
    const { t, done } = await opened(3, '1\r\n2\r\n3\r\n4\r\n5\r\n6\r\n7\r\n8\r\n9\r\n$ ');
    t.scrollLines(-5);
    expect(t.deleteLines(1, 3)).toBe(true);
    expect(t.buffer.normal.viewportY).toBe(1);
    expect(text(t, 1)).toBe('5');
    expect(t.buffer.normal.baseY).toBe(4);
    done();
  });

  it('fires a scroll event when the view follows a shrinking scrollback', async () => {
    const t = await term(3, '1\r\n2\r\n3\r\n\r\n\r\n4\r\n$ ');
    const seen: number[] = [];
    t.onScroll((p) => seen.push(p));
    t.deleteLines(3, 2);
    expect(t.buffer.normal.viewportY).toBe(t.buffer.normal.baseY);
    expect(seen).toEqual([t.buffer.normal.baseY]);
    t.dispose();
  });

  it('fires no scroll event when the view does not move', async () => {
    const t = await term(6, 'a\r\n\r\n\r\nb\r\n$ ');
    const seen: number[] = [];
    t.onScroll((p) => seen.push(p));
    t.deleteLines(1, 2);
    expect(seen).toEqual([]);
    t.dispose();
  });

  it('shrinks a short scrollback and pads the rest with blank lines at the bottom', async () => {
    const t = await term(4, '1\r\n2\r\n3\r\n4\r\n$ ');
    expect(t.buffer.normal.baseY).toBe(1);
    expect(t.deleteLines(2, 2)).toBe(true);
    expect(t.buffer.normal.baseY).toBe(0);
    expect(t.buffer.normal.length).toBe(4);
    expect(lines(t)).toEqual(['1', '2', '$ ', '']);
    expect(t.buffer.normal.cursorY).toBe(2);
    t.dispose();
  });

  it('moves a saved cursor below the range up with its line', async () => {
    const t = await term(8, 'a\r\n\r\n\r\nb\x1b7\r\n$ ');
    t.deleteLines(1, 2);
    await write(t, '\x1b8');
    expect([t.buffer.normal.cursorY, t.buffer.normal.cursorX]).toEqual([1, 1]);
    t.dispose();
  });

  it('moves a saved cursor inside the range to the line after it', async () => {
    const t = await term(8, 'a\r\n\r\n\x1b7\r\nb\r\n$ ');
    t.deleteLines(1, 2);
    await write(t, '\x1b8');
    expect(t.buffer.normal.cursorY).toBe(1);
    t.dispose();
  });

  it('keeps a saved cursor above the range on its line when the screen shifts', async () => {
    // rows 4, ybase 1: the saved cursor is on "2" (screen row 0); the range is "3", "4"
    const t = await term(4, '1\r\n2\r\n3\r\n4\r\n$ \x1b[1;2H\x1b7\x1b[4;3H');
    t.deleteLines(2, 2);
    await write(t, '\x1b8');
    expect(t.buffer.normal.cursorY).toBe(1);
    expect(text(t, t.buffer.normal.baseY + t.buffer.normal.cursorY)).toBe('2');
    t.dispose();
  });

  it('clears a selection', async () => {
    const { t, done } = await opened(6, 'a\r\n\r\n\r\nb\r\n$ ');
    t.select(0, 3, 1);
    expect(t.hasSelection()).toBe(true);
    t.deleteLines(1, 2);
    expect(t.hasSelection()).toBe(false);
    done();
  });
});
