// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { Terminal } from '@xterm/headless';
import { CommandHistory, withCommand } from '../src/command-history';
import { parseWindowLayout, asPreset } from '../src/layout';
import { setWindowFromLastState } from '../src/window-sets';

const write = (term: Terminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));
const A = '\x1b]133;A\x07';
const B = '\x1b]133;B\x07';
const C = '\x1b]133;C\x07';
const D = '\x1b]133;D;0\x07';

function pane(on = true, cols = 40, commands: string[] | null = null) {
  const term = new Terminal({ cols, rows: 6, allowProposedApi: true });
  let keeping = on;
  const history = new CommandHistory(term as never, commands, () => keeping);
  return { term, history, turn: (v: boolean) => { keeping = v; } };
}

/** A prompt marked as a shell with OSC 133 marks it, `typed` echoed, Enter, the command's output. */
const run = (typed: string, output = 'out') => `${A}$ ${B}${typed}\r\n${C}${output}\r\n${D}`;

describe("a pane's previous commands, from its shell's prompt marks", () => {
  it("is the same with each mark sent twice (Termpaper's own prompt hook beside a prompt's own integration)", async () => {
    const { term, history } = pane();
    // Both integrations' A and B at the prompt, both C as it runs, both D after it.
    await write(term, `${A}${A}$ ${B}${B}git status\r\n${C}${C}out\r\n${D}${D}`);
    await write(term, `${A}$ ${B}${B}ls\r\n${C}${C}${D}`);
    expect(history.commands).toEqual(['ls', 'git status']);
  });

  it('keeps what was typed between the prompt (B) and the run (C), the newest first, each once', async () => {
    const { term, history } = pane();
    await write(term, run('git status'));
    await write(term, run('ls -la'));
    await write(term, run('git status'));
    expect(history.commands).toEqual(['git status', 'ls -la']);
  });

  it('keeps a command the terminal wrapped, whole, and its line to its end wherever the cursor was', async () => {
    const { term, history } = pane(true, 20);
    const long = 'echo aaaaaaaaaaaaaaaaaaaaaaaaa';
    await write(term, run(long));
    // The cursor moved back along the line before Enter: the shell's C comes with it there.
    await write(term, `${A}$ ${B}make all\x1b[4D${C}\r\n`);
    expect(history.commands).toEqual(['make all', long]);
  });

  it('keeps nothing without the marks, before a prompt, from a program, or of more than one line', async () => {
    const { term, history } = pane();
    await write(term, '$ ls\r\nfile\r\n');
    await write(term, `${C}not typed\r\n`);
    // A program's own output between B and a later A: no C, no command.
    await write(term, `${A}$ ${B}vim\r\n${A}$ `);
    // A command on two lines (the shell's continuation prompt on the second).
    await write(term, `${B}for i in 1 2\r\n> do echo $i; done\r\n${C}`);
    // In the alternate screen (a full-screen program's marks).
    await write(term, `\x1b[?1049h${A}$ ${B}htop\r\n${C}\x1b[?1049l`);
    // Only spaces typed.
    await write(term, run('   '));
    expect(history.commands).toEqual([]);
  });

  it('takes nothing while Remember previous commands is off, and forgets what it had', async () => {
    const { term, history, turn } = pane(true, 40, ['make']);
    await write(term, run('ls'));
    turn(false);
    await write(term, run('secret'));
    expect(history.commands).toEqual([]);
    turn(true);
    // Back on: from nothing, not the ones kept before.
    expect(history.commands).toEqual([]);
    await write(term, run('make test'));
    expect(history.commands).toEqual(['make test']);
  });

  it('forgets what it had at the next mark too, with nobody having read it', async () => {
    const { term, history, turn } = pane(true, 40, ['make']);
    turn(false);
    await write(term, run('secret'));
    turn(true);
    expect(history.commands).toEqual([]);
  });

  it('starts from none when first turned on: commands saved with the pane while it was off are not shown', async () => {
    // Restored while off, its shell yet to draw a prompt (no mark has come).
    const { term, history, turn } = pane(false, 40, ['make', 'ls']);
    turn(true);
    expect(history.commands).toEqual([]);
    await write(term, run('make test'));
    expect(history.commands).toEqual(['make test']);
  });

  it('forgets what it had once turned off, though nothing reads it and no mark comes before it is on again', async () => {
    const { term, history, turn } = pane(true);
    await write(term, run('ls'));
    // Settings applied (window/settings.ts) as it goes off, then on, the pane idle at its prompt.
    turn(false);
    history.settingChanged();
    turn(true);
    history.settingChanged();
    expect(history.commands).toEqual([]);
  });

  it('takes commands while it is on', async () => {
    const { term, history } = pane(true);
    await write(term, run('echo one'));
    expect(history.commands).toEqual(['echo one']);
  });

  it(`keeps at most ${16}, the oldest going first`, () => {
    let list: string[] = [];
    for (let i = 0; i < 16 + 3; i++) list = withCommand(list, `c${i}`);
    expect(list).toHaveLength(16);
    expect(list[0]).toBe(`c${16 + 2}`);
    expect(list).not.toContain('c2');
    expect(withCommand(list, 'c5')[0]).toBe('c5');
    expect(withCommand(list, 'c5')).toHaveLength(16);
  });

  it('strips control characters a program put in its echo', async () => {
    const { term, history } = pane();
    await write(term, run('echo \x1b[31mred\x1b[0m'));
    expect(history.commands).toEqual(['echo red']);
  });
});

describe('previous commands as saved with the pane', () => {
  const pane = (history: unknown) => ({ version: 1, id: 'w', bounds: null, activeTab: 0, tabs: [{ shellName: 'bash', focusedPane: null, root: { type: 'pane', id: 'p', shell: null, startCwd: null, cwd: null, command: null, history } }] });
  const read = (history: unknown) => {
    const root = parseWindowLayout(pane(history))!.tabs[0]!.root;
    return root.type === 'pane' ? root.history : undefined;
  };

  it('are read plain, each once, at most 16; anything else is none', () => {
    expect(read(['b', 'a', 'b', '', 7, 'x\x1b[2Jy'])).toEqual(['b', 'a', 'x[2Jy']);
    expect(read(Array.from({ length: 30 }, (_, i) => `c${i}`))).toHaveLength(16);
    expect(read('ls')).toBeUndefined();
    expect(read(['x'.repeat(5000)])).toBeUndefined();
  });

  it('are not kept in a preset or a template, and a set window has its own over its set\'s', () => {
    const tabs = parseWindowLayout(pane(['ls']))!.tabs;
    const root = asPreset(tabs)[0]!.root;
    expect(root.type === 'pane' && 'history' in root).toBe(false);
    const own = parseWindowLayout(pane(['mine']))!;
    const set = { member: 'm', layout: parseWindowLayout(pane(['the set\'s']))!, scrollback: {} };
    const back = setWindowFromLastState(set, own).tabs[0]!.root;
    expect(back.type === 'pane' && back.history).toEqual(['mine']);
  });
});
