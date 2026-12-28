/**
 * The vendored xterm's patch 42: Unicode 11 widths by default (issue #24). Under xterm's Unicode 6 table most
 * emoji were one column, while programs' wcwidth (Unicode 9 and later) count two, so a TUI drew the rest of
 * its line a column off.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));

function opened() {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  // No allowProposedApi: the widths are the default, not something a pane must ask for.
  const t = new Terminal({ cols: 20, rows: 3 });
  t.open(host);
  return t;
}

afterEach(() => document.body.replaceChildren());

describe('patch 42, Unicode 11 widths', () => {
  it.each([
    ['📁', 0x1f4c1],
    ['📄', 0x1f4c4],
    ['🙂', 0x1f642],
    ['🤖', 0x1f916],
  ])('makes %s two columns', async (ch) => {
    const t = opened();
    await write(t, `${ch}x`);
    expect(t.buffer.active.cursorX).toBe(3);
    expect(t.buffer.active.getLine(0)?.getCell(0)?.getWidth()).toBe(2);
    expect(t.buffer.active.getLine(0)?.getCell(2)?.getChars()).toBe('x');
  });

  it('keeps ASCII, CJK and combining marks as before', async () => {
    const t = opened();
    await write(t, 'a漢éz');
    expect(t.buffer.active.cursorX).toBe(5);
  });
});
