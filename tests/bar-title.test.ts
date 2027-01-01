// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Terminal } from '@xterm/headless';
import { BarTitle } from '../src/bar-title';
import { CommandHistory } from '../src/command-history';

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
const A = '\x1b]133;A\x07';
const B = '\x1b]133;B\x07';
const C = '\x1b]133;C\x07';
const D = '\x1b]133;D;0\x07';
const title = (t: string) => `\x1b]2;${t}\x07`;
const prompt = `${A}$ ${B}`;
/** `typed` echoed and Enter pressed: the command starts (C). */
const enter = (typed: string) => `${typed}\r\n${C}`;

function pane(lastCommand: string | null = null) {
  const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
  let changes = 0;
  const bar = new BarTitle(term as never, () => lastCommand, () => { changes++; });
  return { term, bar, changes: () => changes, setLast: (c: string | null) => { lastCommand = c; } };
}

describe("a pane bar's text, from its shell's marks", () => {
  it('is the command from the moment it starts, and still once it has ended', async () => {
    const { term, bar, changes } = pane();
    await write(term, prompt + enter('ls'));
    expect(bar.text).toBe('ls');
    expect(changes()).toBeGreaterThan(0);
    await write(term, `a b c\r\n${D}${prompt}`);
    expect(bar.text).toBe('ls');
  });

  it("leaves out a title the shell sets at its prompt", async () => {
    const { term, bar } = pane();
    await write(term, prompt + title('user@host: ~'));
    expect(bar.text).toBeNull();
    await write(term, enter('pwd') + `/home\r\n${D}${A}${title('user@host: ~')}$ ${B}`);
    expect(bar.text).toBe('pwd');
  });

  it("shows a title a program sets while it runs, through the prompt after it, until the next command", async () => {
    const { term, bar } = pane();
    await write(term, prompt + enter('vim notes') + 'x\r\n' + title('vim'));
    expect(bar.text).toBe('vim');
    await write(term, `bye\r\n${D}${prompt}`);
    expect(bar.text).toBe('vim');
    await write(term, enter('pwd'));
    expect(bar.text).toBe('pwd');
  });

  it('leaves out a title sent as the command starts, before any output (a zsh theme\'s preexec)', async () => {
    const { term, bar } = pane();
    await write(term, prompt + enter('ls') + title('ls'));
    expect(bar.text).toBe('ls');
    await write(term, prompt + enter('make') + title('user@host: make') + 'building\r\n');
    expect(bar.text).toBe('make');
  });

  it('leaves out a title sent just before the prompt, with no output after it (a PROMPT_COMMAND\'s)', async () => {
    const { term, bar } = pane();
    await write(term, prompt + enter('ls') + 'a b\r\n' + title('user@host: ~') + D + prompt);
    expect(bar.text).toBe('ls');
  });

  it('takes a title set once a program has gone to the alternate screen, before it prints', async () => {
    const { term, bar } = pane();
    await write(term, prompt + enter('htop') + '\x1b[?1049h' + title('htop'));
    expect(bar.text).toBe('htop');
  });

  it('a command on more than one line: nothing of its own while it runs (never the command before), then the one the shell reports', async () => {
    const { term, bar, setLast } = pane('earlier');
    await write(term, `${prompt}for x in 1 2\r\n> do echo $x; done\r\n${C}`);
    expect(bar.text).toBeNull();
    setLast('for x in 1 2; do echo $x; done');
    await write(term, `1\r\n2\r\n${D}\x1b]1339;last-command;tok;for x in 1 2; do echo $x; done\x07${prompt}`);
    expect(bar.text).toBe('for x in 1 2; do echo $x; done');
  });

  it('a restored pane shows its saved last command before its first command', () => {
    expect(pane('npm test').bar.text).toBe('npm test');
  });

  it('is nothing of its own for a shell that never marks its commands (cmd.exe)', async () => {
    const { term, bar } = pane();
    await write(term, 'C:\\> dir\r\n' + title('C:\\Windows\\system32\\cmd.exe') + ' Volume in drive C\r\nC:\\> ');
    expect(bar.text).toBeNull();
  });

  it("tells the bar when the shell reports a last command (OSC 1339), after that report's own handler", async () => {
    const { term, changes } = pane();
    const before = changes();
    await write(term, '\x1b]1339;last-command;tok;ls\x07');
    await Promise.resolve();
    expect(changes()).toBeGreaterThan(before);
  });
});

describe("the pane bar's reader and the pane's previous commands", () => {
  const session = [
    `${prompt}${enter('git status')}clean\r\n${D}`,
    `${A}${title('user@host: ~')}$ ${B}${enter('vim a')}\x1b[?1049h${title('vim')}\x1b[?1049l${D}`,
    `${prompt}${enter('ls -la')}${title('ls -la')}x y\r\n${D}${prompt}`,
  ];

  async function commandsAfter(withBar: boolean, keeping: boolean) {
    const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
    const history = new CommandHistory(term as never, null, () => keeping);
    const bar = withBar ? new BarTitle(term as never, () => null, () => {}) : null;
    for (const chunk of session) await write(term, chunk);
    return { commands: [...history.commands], text: bar?.text ?? null };
  }

  it('leaves them exactly as they are without it, with Remember previous commands on or off', async () => {
    for (const keeping of [true, false]) {
      expect((await commandsAfter(true, keeping)).commands).toEqual((await commandsAfter(false, keeping)).commands);
    }
    expect((await commandsAfter(true, true)).commands).toEqual(['ls -la', 'vim a', 'git status']);
  });

  it('reads the command with Remember previous commands off', async () => {
    expect((await commandsAfter(true, false)).text).toBe('ls -la');
  });
});
