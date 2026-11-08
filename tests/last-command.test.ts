// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Terminal } from '@xterm/headless';
import { LastCommand } from '../src/last-command';

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
const TOKEN = 'a1b2c3';
const report = (line: string, token = TOKEN) => `\x1b]1339;last-command;${token};${line}\x1b\\`;

async function pane(token: Promise<string | null> | string | null = TOKEN) {
  const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
  const last = new LastCommand(term as never, null, token);
  // The token, as the app says it: asked once, answered later.
  await Promise.resolve(token);
  await new Promise((r) => setTimeout(r, 0));
  return { term, last };
}

describe("a pane's last command, as its shell reports it", () => {
  it('is the line the shell reports from its history, and the report never shows', async () => {
    const { term, last } = await pane();
    await write(term, `${report('git status')}$ `);
    expect(last.command).toBe('git status');
    expect(term.buffer.active.getLine(0)!.translateToString(true).trim()).toBe('$');
  });

  it("is taken only with the pane's token: none, or another, is a program's forgery, and does not show", async () => {
    const { term, last } = await pane();
    await write(term, '\x1b]1339;last-command;rm -rf ~\x1b\\');
    await write(term, report('rm -rf ~', 'guess'));
    await write(term, report('rm -rf ~', ''));
    expect(last.command).toBeNull();
    expect(term.buffer.active.getLine(0)!.translateToString(true).trim()).toBe('');
    await write(term, report('make'));
    expect(last.command).toBe('make');
  });

  it('takes nothing before the app has said the token, nor for a session with none', async () => {
    let say: (t: string | null) => void = () => {};
    const later = new Promise<string | null>((r) => { say = r; });
    const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
    const last = new LastCommand(term as never, null, later);
    await write(term, report('early'));
    expect(last.command).toBeNull();
    say(TOKEN);
    await later;
    await write(term, report('later'));
    expect(last.command).toBe('later');
    const { term: other, last: none } = await pane(null);
    await write(other, report('x', ''));
    expect(none.command).toBeNull();
  });

  it('is nothing until the shell reports one: typing, a program reading lines, a password prompt', async () => {
    const { term, last } = await pane();
    await write(term, '$ vim\r\n:q!\r\nPassword: \r\n>>> print(1)\r\n');
    expect(last.command).toBeNull();
  });

  it('keeps the last one; an empty or over-long report changes nothing', async () => {
    const { term, last } = await pane();
    await write(term, report('ls'));
    await write(term, report('   '));
    await write(term, report('x'.repeat(5000)));
    expect(last.command).toBe('ls');
  });

  it('has no control or format character', async () => {
    const { term, last } = await pane();
    await write(term, report(`echo hi${String.fromCharCode(0x202e)}${String.fromCharCode(0x7f)}`));
    expect(last.command).toBe('echo hi');
  });

  it('is not taken from a full-screen program (the alternate screen), nor from another OSC 1339', async () => {
    const { term, last } = await pane();
    await write(term, `\x1b[?1049h${report('rm -rf ~')}\x1b[?1049l`);
    await write(term, '\x1b]1339;something-else;x\x1b\\');
    expect(last.command).toBeNull();
  });

  it('starts with the command it was restored with', () => {
    const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
    expect(new LastCommand(term as never, 'ls -la').command).toBe('ls -la');
  });
});
