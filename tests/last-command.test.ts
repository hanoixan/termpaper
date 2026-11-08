// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Terminal } from '@xterm/headless';
import { LastCommand } from '../src/last-command';

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
const report = (line: string) => `\x1b]1339;last-command;${line}\x1b\\`;

function pane() {
  const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
  return { term, last: new LastCommand(term as never, null) };
}

describe("a pane's last command, as its shell reports it", () => {
  it('is the line the shell reports from its history, and the report never shows', async () => {
    const { term, last } = pane();
    await write(term, `${report('git status')}$ `);
    expect(last.command).toBe('git status');
    expect(term.buffer.active.getLine(0)!.translateToString(true).trim()).toBe('$');
  });

  it('is nothing until the shell reports one: typing, a program reading lines, a password prompt', async () => {
    const { term, last } = pane();
    await write(term, '$ vim\r\n:q!\r\nPassword: \r\n>>> print(1)\r\n');
    expect(last.command).toBeNull();
  });

  it('keeps the last one; an empty or over-long report changes nothing', async () => {
    const { term, last } = pane();
    await write(term, report('ls'));
    await write(term, report('   '));
    await write(term, report('x'.repeat(5000)));
    expect(last.command).toBe('ls');
  });

  it('has no control or format character', async () => {
    const { term, last } = pane();
    await write(term, report(`echo hi${String.fromCharCode(0x202e)}${String.fromCharCode(0x7f)}`));
    expect(last.command).toBe('echo hi');
  });

  it('is not taken from a full-screen program (the alternate screen), nor from another OSC 1339', async () => {
    const { term, last } = pane();
    await write(term, `\x1b[?1049h${report('rm -rf ~')}\x1b[?1049l`);
    await write(term, '\x1b]1339;something-else;x\x1b\\');
    expect(last.command).toBeNull();
  });

  it('starts with the command it was restored with', () => {
    const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
    expect(new LastCommand(term as never, 'ls -la').command).toBe('ls -la');
  });
});
