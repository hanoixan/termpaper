import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { terminalOptions } from '../src/terminal';

const written = (t: Terminal, data: string) => new Promise<void>((resolve) => t.write(data, resolve));
const screen = (t: Terminal) => {
  const b = t.buffer.active;
  return Array.from({ length: t.rows }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? '');
};

/** 20 numbered lines in a terminal 5 rows high, then 3 rows taller: what its screen shows. */
async function grown(build: number | null): Promise<string[]> {
  const t = new Terminal({ cols: 20, rows: 5, allowProposedApi: true, ...terminalOptions(build) });
  await written(t, Array.from({ length: 20 }, (_, i) => `line ${i + 1}`).join('\r\n'));
  t.resize(20, 8);
  await written(t, '');
  const rows = screen(t);
  t.dispose();
  return rows;
}

describe('a pane under ConPTY (windowsPty)', () => {
  it('is told only where there is a ConPTY', () => {
    expect(terminalOptions(null)).toEqual({});
    expect(terminalOptions(22631)).toEqual({ windowsPty: { backend: 'conpty', buildNumber: 22631 } });
  });

  it('grows taller as ConPTY does: blank rows at the bottom, its top row kept', async () => {
    // ConPTY keeps its screen's top where it was, and draws what comes next (a command line, a
    // full-screen program's exit) by its own rows: xterm's must be the same rows.
    expect(await grown(22631)).toEqual(['line 16', 'line 17', 'line 18', 'line 19', 'line 20', '', '', '']);
  });

  it('elsewhere pulls rows back out of the scrollback, as a Unix pty expects', async () => {
    expect(await grown(null)).toEqual(['line 13', 'line 14', 'line 15', 'line 16', 'line 17', 'line 18', 'line 19', 'line 20']);
  });

  it('still rewraps its lines with a ConPTY that does (build 21376 and later)', async () => {
    const t = new Terminal({ cols: 20, rows: 5, allowProposedApi: true, ...terminalOptions(22631) });
    await written(t, 'a'.repeat(30) + '\r\nend');
    t.resize(40, 5);
    await written(t, '');
    expect(screen(t)[0]).toBe('a'.repeat(30));
    t.dispose();
  });
});
