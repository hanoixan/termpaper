import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

const written = (t: Terminal, data: string) => new Promise<void>((resolve) => t.write(data, resolve));
const lines = (t: Terminal) => {
  const b = t.buffer.normal;
  return Array.from({ length: b.length }, (_, i) => b.getLine(i)?.translateToString(true) ?? '');
};

/** A full screen of long lines and a full scrollback; then a full-screen program while the pane is made
 * narrower and back; what the normal buffer holds and where its cursor is after the program ends. */
async function afterRefits(defer: boolean) {
  const t = new Terminal({ cols: 40, rows: 5, scrollback: 6, allowProposedApi: true, deferNormalResizeOnAltScreen: defer });
  await written(t, Array.from({ length: 12 }, (_, i) => `line ${i} ` + 'x'.repeat(30)).join('\r\n') + '\r\nPS> ');
  const before = { lines: lines(t), y: t.buffer.normal.cursorY, base: t.buffer.normal.baseY };
  await written(t, '\x1b[?1049h');
  t.resize(20, 5);
  t.resize(40, 5);
  await written(t, '\x1b[?1049l');
  const after = { lines: lines(t), y: t.buffer.normal.cursorY, base: t.buffer.normal.baseY };
  t.dispose();
  return { before, after };
}

describe('a pane resized under a full-screen program (vendored patch 25)', () => {
  it('keeps the normal buffer as it was when the size comes back to where it was', async () => {
    const { before, after } = await afterRefits(true);
    expect(after).toEqual(before);
  });

  it('reflowed at each resize instead, the full scrollback loses lines it cannot get back', async () => {
    const { before, after } = await afterRefits(false);
    expect(after.lines).not.toEqual(before.lines);
  });

  it('resizes the normal buffer once, to the new size, when it is shown again', async () => {
    const t = new Terminal({ cols: 40, rows: 5, allowProposedApi: true, deferNormalResizeOnAltScreen: true });
    await written(t, 'a'.repeat(30) + '\r\n$ ');
    await written(t, '\x1b[?1049h');
    t.resize(20, 5);
    await written(t, '\x1b[?1049l');
    expect(lines(t).slice(0, 2)).toEqual(['a'.repeat(20), 'a'.repeat(10)]);
    t.dispose();
  });
});
