// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Terminal } from '@xterm/headless';
import { LastCommand } from '../src/last-command';

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));

/** A pane at a cmd.exe prompt, and its tracker. */
async function pane(prompt = 'C:\\Users\\me>', cols = 40) {
  const term = new Terminal({ cols, rows: 6, allowProposedApi: true });
  let changes = 0;
  const last = new LastCommand(term as never, null, () => { changes++; });
  await write(term, prompt);
  return { term, last, changes: () => changes };
}

/** The user types `keys` one at a time, each echoed by the shell; then Enter. */
async function typeLine(term: Terminal, last: LastCommand, keys: string): Promise<void> {
  for (const k of keys) {
    last.input(k);
    await write(term, k);
  }
  last.input('\r');
  await write(term, '\r\n');
}

describe("a pane's last command", () => {
  it('is the line typed at the prompt when Enter sends it, the prompt left out', async () => {
    const { term, last, changes } = await pane();
    await typeLine(term, last, 'dir /b');
    expect(last.command).toBe('dir /b');
    expect(changes()).toBe(1);
  });

  it('is the line as the shell shows it: a key that moves or deletes is not text', async () => {
    const { term, last } = await pane();
    last.input('x');
    await write(term, 'x');
    last.input('\x7f');
    await write(term, '\b \b');
    // The history's command, drawn by the shell.
    last.input('\x1b[A');
    await write(term, 'git status');
    last.input('\r');
    expect(last.command).toBe('git status');
  });

  it('joins a command wrapped over rows', async () => {
    const { term, last } = await pane('$ ', 20);
    await typeLine(term, last, 'echo one two three four five');
    expect(last.command).toBe('echo one two three four five');
  });

  it('keeps the last one through an empty Enter and a line given up with Ctrl+C', async () => {
    const { term, last } = await pane();
    await typeLine(term, last, 'ver');
    await write(term, 'C:\\Users\\me>');
    await typeLine(term, last, '');
    await write(term, 'C:\\Users\\me>');
    last.input('d');
    await write(term, 'd');
    last.input('\x03');
    await write(term, '^C\r\nC:\\Users\\me>');
    last.input('\r');
    expect(last.command).toBe('ver');
  });

  it("does not start the line at the terminal's own reply (the cursor's place, asked as the shell starts)", async () => {
    const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
    const last = new LastCommand(term as never, null);
    // ConPTY asks before the banner: the reply goes as the cursor is at the top.
    last.input('\x1b[1;1R');
    last.input('\x1b[I');
    await write(term, 'Microsoft Windows\r\n\r\nC:\\Users\\me>');
    await typeLine(term, last, 'dir');
    expect(last.command).toBe('dir');
  });

  it('is never what was typed or pasted with the Enter, only what the screen shows', async () => {
    const { last } = await pane();
    // A paste the shell has not echoed yet: the screen's line is empty.
    last.input('cls\r');
    expect(last.command).toBeNull();
  });

  it('is never a password pasted at an echo-off prompt, with its newline', async () => {
    const { term, last } = await pane('');
    await write(term, 'me@host password: ');
    last.input('hunter2\r');
    await write(term, '\r\n');
    expect(last.command).toBeNull();
    // Bracketed, the same.
    await write(term, 'me@host password: ');
    last.input('\x1b[200~hunter2\r\x1b[201~');
    expect(last.command).toBeNull();
  });

  it('is never a line typed with echo off', async () => {
    const { term, last } = await pane('Enter code: ');
    for (const k of 's3cret') last.input(k);
    last.input('\r');
    await write(term, '\r\n');
    expect(last.command).toBeNull();
  });

  it('is never a line after a prompt that asks for a secret, nor one shown masked', async () => {
    const { term, last } = await pane('Passphrase for key: ');
    await typeLine(term, last, 'abc');
    expect(last.command).toBeNull();
    await write(term, 'Enter value: ');
    for (const k of 'abc') {
      last.input(k);
      await write(term, '*');
    }
    last.input('\r');
    expect(last.command).toBeNull();
  });

  it('has no control characters', async () => {
    const { term, last } = await pane();
    last.input('e');
    await write(term, 'echo \x1b[31mred\x1b[0m');
    last.input('\r');
    expect(last.command).toBe('echo red');
  });

  it('is not recorded in the alternate screen', async () => {
    const { term, last } = await pane();
    await write(term, '\x1b[?1049h');
    await typeLine(term, last, ':wq');
    expect(last.command).toBeNull();
  });

  it("with the shell's marks, starts at its prompt's end and leaves a program's input line out", async () => {
    const { term, last } = await pane('');
    await write(term, '\x1b]133;A\x07~ % \x1b]133;B\x07');
    await typeLine(term, last, 'python3');
    await write(term, '\x1b]133;C\x07>>> ');
    expect(last.command).toBe('python3');
    await typeLine(term, last, 'print(1)');
    expect(last.command).toBe('python3');
  });

  it('a line with no known start (Enter its first key) is not recorded', async () => {
    const { term, last } = await pane();
    await write(term, 'make test');
    last.input('\r');
    expect(last.command).toBeNull();
  });

  it('a restore that types at the prompt starts the line there', async () => {
    const { term, last } = await pane('PS C:\\> ');
    last.typedAtPrompt();
    await write(term, 'Get-Date');
    last.input('\r');
    expect(last.command).toBe('Get-Date');
  });

  it('starts with the command it was restored with', () => {
    const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
    expect(new LastCommand(term as never, 'ls -la').command).toBe('ls -la');
  });

  it("ends at the cursor: PSReadLine's prediction after it was never typed", async () => {
    const { term, last } = await pane('');
    await write(term, '\x1b]133;A\x07PS C:\\> \x1b]133;B\x07');
    for (const k of 'git c') {
      last.input(k);
      // The shell echoes the key, then draws its prediction (dim, italic) after the cursor, and steps back.
      await write(term, `${k}\x1b[97;2;3mheckout release\x1b[0m\x1b[15D`);
    }
    last.input('\r');
    expect(last.command).toBe('git c');
  });

  it("ends at the cursor: a fish autosuggestion and a right prompt are left out", async () => {
    const { term, last } = await pane('~> ', 60);
    for (const k of 'ls') {
      last.input(k);
      await write(term, k);
    }
    // fish's suggestion, and a right prompt at the row's end, both drawn after the cursor.
    await write(term, '\x1b[90m -la\x1b[0m\x1b[4D\x1b7\x1b[50G~/proj 10:32\x1b8');
    last.input('\r');
    expect(last.command).toBe('ls');
  });

  it("with the shell's marks, is the prompt's end to the cursor, a right prompt left out", async () => {
    const { term, last } = await pane('');
    await write(term, '\x1b]133;A\x07% \x1b]133;B\x07\x1b7\x1b[30G~/proj\x1b8');
    for (const k of 'make') {
      last.input(k);
      await write(term, k);
    }
    last.input('\r');
    expect(last.command).toBe('make');
  });
});
