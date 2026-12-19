// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Terminal } from '@xterm/headless';
import { CommandBlocks, outputRows, serializedFirstRow, BLOCKS_OSC } from '../src/command-blocks';

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
const A = '\x1b]133;A\x07';
const B = '\x1b]133;B\x07';
const C = '\x1b]133;C\x07';
const D = (code?: number) => `\x1b]133;D${code === undefined ? '' : `;${code}`}\x07`;

function pane(rows = 6, cwd: string | null = '/home/u') {
  const term = new Terminal({ cols: 40, rows, scrollback: 100, allowProposedApi: true });
  let t = 1000;
  const blocks = new CommandBlocks(term as never, () => cwd, () => (t += 250));
  return { term, blocks };
}

/** A prompt, `typed` echoed, Enter, the command's output, and its end with `code`. */
const run = (typed: string, output: string, code: number | undefined = 0) =>
  `${A}$ ${B}${typed}\r\n${C}${output}${output ? '\r\n' : ''}${D(code)}`;

describe('command blocks, from the shell\'s prompt marks', () => {
  it('keeps each command with its row, output rows, exit, folder and duration', async () => {
    const { term, blocks } = pane();
    await write(term, run('echo hi', 'hi'));
    await write(term, run('false', '', 1));
    const [first, second] = blocks.blocks;
    expect(blocks.blocks).toHaveLength(2);
    expect(first!.command).toBe('echo hi');
    expect(first!.head.line).toBe(0);
    expect(outputRows(first!)).toEqual({ from: 1, to: 2 });
    expect(blocks.outputText(first!)).toBe('hi');
    expect(first!.exit).toBe(0);
    expect(first!.cwd).toBe('/home/u');
    expect(first!.durationMs).toBe(250);
    expect(second!.command).toBe('false');
    expect(second!.exit).toBe(1);
    expect(blocks.outputText(second!)).toBeNull();
  });

  it('counts marks sent twice once', async () => {
    const { term, blocks } = pane();
    await write(term, `${A}${A}$ ${B}${B}ls\r\n${C}${C}a\r\nb\r\n${D(0)}${D(0)}`);
    expect(blocks.blocks).toHaveLength(1);
    expect(blocks.outputText(blocks.blocks[0]!)).toBe('a\nb');
  });

  it('has an unknown exit when D says none, and no end while it runs', async () => {
    const { term, blocks } = pane();
    await write(term, `${A}$ ${B}sleep 9\r\n${C}`);
    expect(blocks.blocks[0]!.end).toBeNull();
    expect(outputRows(blocks.blocks[0]!)).toBeNull();
    await write(term, D());
    expect(blocks.blocks[0]!.exit).toBeNull();
  });

  it('takes output that ends without a newline as ending on its row', async () => {
    const { term, blocks } = pane();
    await write(term, `${A}$ ${B}printf x\r\n${C}x${D(0)}`);
    expect(outputRows(blocks.blocks[0]!)).toEqual({ from: 1, to: 2 });
    expect(blocks.outputText(blocks.blocks[0]!)).toBe('x');
  });

  it('ignores marks on the alternate screen', async () => {
    const { term, blocks } = pane();
    await write(term, `\x1b[?1049h${run('x', 'y')}\x1b[?1049l`);
    expect(blocks.blocks).toHaveLength(0);
  });

  it('finds the block at a row, and the next one above or below', async () => {
    const { term, blocks } = pane();
    await write(term, run('one', 'o1') + run('two', 'o2') + run('three', 'o3'));
    const [one, two, three] = blocks.blocks;
    expect(blocks.blockAt(1)).toBe(one);
    expect(blocks.blockAt(2)).toBe(two);
    expect(blocks.nextFrom(2, -1)).toBe(one);
    expect(blocks.nextFrom(2, 1)).toBe(three);
    expect(blocks.nextFrom(0, -1)).toBeNull();
  });

  it('drops a block whose row has left the scrollback', async () => {
    const term = new Terminal({ cols: 20, rows: 3, scrollback: 2, allowProposedApi: true });
    const blocks = new CommandBlocks(term as never, () => null);
    await write(term, run('old', 'x'));
    await write(term, '\r\n'.repeat(10));
    expect(blocks.blocks).toHaveLength(0);
  });
});

describe('command blocks saved with the pane\'s history', () => {
  it('round-trips through the trailer, rows from the saved text\'s first row', async () => {
    const { term, blocks } = pane();
    await write(term, run('echo hi', 'hi') + run('bad', 'err', 2));
    blocks.blocks[1]!.folded = true;
    const trailer = blocks.savedTrailer(0);
    expect(trailer.startsWith(`\x1b]${BLOCKS_OSC};`)).toBe(true);

    const { term: back, blocks: restored } = pane();
    restored.restoring = true;
    await write(back, 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\n' + trailer);
    restored.restoring = false;
    expect(restored.blocks.map((b) => [b.command, b.exit, b.head.line, outputRows(b), b.folded])).toEqual([
      ['echo hi', 0, 0, { from: 1, to: 2 }, false],
      ['bad', 2, 2, { from: 3, to: 4 }, true],
    ]);
  });

  it('ignores the trailer from a program (only a restore takes it)', async () => {
    const { term, blocks } = pane();
    await write(term, `\x1b]${BLOCKS_OSC};${JSON.stringify({ v: 1, blocks: [{ h: 0 }] })}\x07`);
    expect(blocks.blocks).toHaveLength(0);
  });

  it('ignores a damaged trailer and rows past the buffer', async () => {
    const { term, blocks } = pane();
    blocks.restoring = true;
    await write(term, `\x1b]${BLOCKS_OSC};{nope\x07`);
    await write(term, `\x1b]${BLOCKS_OSC};${JSON.stringify({ v: 1, blocks: [{ h: 500 }, { h: -1 }, { h: 'x' }] })}\x07`);
    expect(blocks.blocks).toHaveLength(0);
  });

  it('saves nothing without blocks, and leaves out blocks above the saved text', async () => {
    const { term, blocks } = pane();
    expect(blocks.savedTrailer(0)).toBe('');
    await write(term, run('a', 'b'));
    expect(blocks.savedTrailer(5)).toBe('');
  });

  it('counts the first saved row as the serializer does', () => {
    expect(serializedFirstRow({ rows: 10, buffer: { normal: { length: 30 } } } as never, 5)).toBe(15);
    expect(serializedFirstRow({ rows: 10, buffer: { normal: { length: 12 } } } as never, 5)).toBe(0);
  });
});

describe('command blocks shown and gated', async () => {
  const { blockTitle, formatDuration, exitClass } = await import('../src/command-block-view');
  const { activeActions, ACTIONS } = await import('../src/keys/bindings');
  const { freezeExperimental, resetExperimentalForTests } = await import('../src/experimental');
  const blockIds = ['previousBlock', 'nextBlock', 'copyBlockOutput', 'copyBlockCommand', 'foldBlock'];

  it('says on hover what ran, where, for how long and how it ended', async () => {
    const { term, blocks } = pane();
    await write(term, run('make', 'ok', 2));
    const block = blocks.blocks[0]!;
    expect(blockTitle(block)).toBe('make\nin /home/u\ntook 0.25 s\nfailed with 2');
    expect(exitClass(block)).toBe('command-block-failed');
    expect(formatDuration(12_400)).toBe('12 s');
    expect(formatDuration(184_000)).toBe('3 min 4 s');
    expect(formatDuration(3_720_000)).toBe('1 h 2 min');
  });

  it('has its keys only while its flag is on', () => {
    resetExperimentalForTests();
    freezeExperimental({});
    expect(activeActions().map((a) => a.id)).not.toContain('nextBlock');
    expect(ACTIONS.filter((a) => blockIds.includes(a.id)).every((a) => a.experimental === 'commandBlocks')).toBe(true);
    resetExperimentalForTests();
    freezeExperimental({ commandBlocks: true });
    expect(activeActions().map((a) => a.id)).toEqual(expect.arrayContaining(blockIds));
    resetExperimentalForTests();
  });
});
