/**
 * Command blocks on the vendored xterm (command-block-view.ts over patch 40): marks drawn, output parsed on,
 * a fold made and undone, in an opened terminal (jsdom).
 */
import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { CommandBlocks } from '../src/command-blocks';
import { CommandBlockView } from '../src/command-block-view';

const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
const run = (typed: string, output: string, code = 0) =>
  `\x1b]133;A\x07$ \x1b]133;B\x07${typed}\r\n\x1b]133;C\x07${output}${output ? '\r\n' : ''}\x1b]133;D;${code}\x07`;

function opened() {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const t = new Terminal({ cols: 30, rows: 5, scrollback: 100, allowProposedApi: true });
  t.open(host);
  const view = new CommandBlockView(t, new CommandBlocks(t as never, () => null));
  return { t, view, host };
}

describe('command blocks on the vendored xterm', () => {
  it('keeps parsing after blocks end, and folds output in the scrollback', async () => {
    const { t, view } = opened();
    await write(t, run('one', 'o1'));
    await write(t, run('two', 'o2', 3));
    await write(t, Array.from({ length: 12 }, (_, i) => `x${i}`).join('\r\n') + '\r\n');
    await write(t, 'still parsing');
    expect(view.blocks.blocks.map((b) => [b.command, b.exit])).toEqual([['one', 0], ['two', 3]]);
    const one = view.blocks.blocks[0]!;
    expect(view.canFold(one)).toBe(true);
    expect(view.setFolded(one, true)).toBe(true);
    expect(one.folded).toBe(true);
    await write(t, 'more');
    expect(view.setFolded(one, false)).toBe(true);
    t.dispose();
  });
});
