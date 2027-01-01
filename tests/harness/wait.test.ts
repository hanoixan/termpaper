// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/headless';
import { bufferText, until, matchIn, textAfterMarker } from '../../src/harness/wait';

const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));

describe('bufferText', () => {
  it('joins wrapped rows into their logical line, and keeps lines apart', async () => {
    const t = new Terminal({ cols: 10, rows: 5, allowProposedApi: true });
    await write(t, 'abcdefghij0123\r\nnext');
    expect(bufferText(t).split('\n').slice(0, 3)).toEqual(['abcdefghij0123', 'next', '']);
    expect(matchIn(t, /^next$/m)?.[0]).toBe('next');
    expect(matchIn(t, /nope/)).toBeNull();
  });
});

describe('until', () => {
  it('resolves with the first truthy value', async () => {
    let n = 0;
    expect(await until(() => (++n >= 3 ? n : 0), 'three tries', 1000, 1)).toBe(3);
  });

  it('rejects, naming what it waited for, when time runs out', async () => {
    await expect(until(() => false, 'the moon', 30, 5)).rejects.toThrow(/the moon.*30 ms/);
  });

  it('takes an async condition', async () => {
    expect(await until(async () => 'yes', 'async', 100)).toBe('yes');
  });
});

describe('textAfterMarker', () => {
  it('takes what follows the marker\'s own line, not the command that echoes it', () => {
    const text = 'C:\\>echo ROGUE-0& rogue.exe\nROGUE-0\n####\nHP 12/12\n';
    expect(textAfterMarker(text, 'ROGUE-0')).toBe('####\nHP 12/12\n');
  });

  // ConPTY's repaint may leave the marker's row flagged as wrapped: the buffer text then joins it onto the
  // row above (bufferText), and no line is the marker alone, though it still ends its line.
  it('finds a marker joined onto the line above it', () => {
    const text = 'C:\\>echo ROGUE-0& rogue.exe          ROGUE-0\n####\nHP 12/12\n';
    expect(textAfterMarker(text, 'ROGUE-0')).toBe('####\nHP 12/12\n');
  });

  it('takes the last, and a longer marker is not it', () => {
    const text = 'ROGUE-0\nold\nROGUE-100\nnew\n';
    expect(textAfterMarker(text, 'ROGUE-0')).toBe('old\nROGUE-100\nnew\n');
    expect(textAfterMarker(text, 'ROGUE-100')).toBe('new\n');
    expect(textAfterMarker('C:\\>echo X-1& run\n', 'X-1')).toBeNull();
  });
});
