// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/headless';
import { bufferText, until, matchIn } from '../../src/harness/wait';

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
