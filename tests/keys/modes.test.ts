import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { KITTY_STACK_LIMIT, KeyModes, parseKeyModesState } from '../../src/keys/modes';

function pane(options: { win32?: boolean; kitty?: boolean } = {}) {
  const terminal = new Terminal({ cols: 20, rows: 5, allowProposedApi: true });
  const replies: string[] = [];
  const modes = new KeyModes(terminal, { win32: !!options.win32, kitty: !!options.kitty, reply: (d) => replies.push(d) });
  const write = (data: string) => new Promise<void>((resolve) => terminal.write(data, resolve));
  return { terminal, modes, replies, write };
}

describe("a pane's keyboard modes, read from its output", () => {
  it('win32-input-mode: on with DECSET 9001 (with the other modes of the sequence left to xterm), off with DECRST', async () => {
    const t = pane({ win32: true });
    await t.write('\x1b[?1004;9001h');
    expect(t.modes.win32).toBe(true);
    expect(t.terminal.modes.sendFocusMode).toBe(true);
    await t.write('\x1bc');
    expect(t.modes.win32).toBe(true); // a full reset keeps it: it is ConPTY's
    await t.write('\x1b[?9001l');
    expect(t.modes.win32).toBe(false);
  });

  it('win32-input-mode is read on Windows panes only, and the kitty protocol elsewhere only', async () => {
    const elsewhere = pane({ kitty: true });
    await elsewhere.write('\x1b[?9001h');
    expect(elsewhere.modes.win32).toBe(false);
    const windows = pane({ win32: true });
    await windows.write('\x1b[>1u\x1b[?u\x1b[>4;2m');
    expect(windows.modes.kitty).toBe(0);
    expect(windows.modes.modifyOtherKeys).toBe(0);
    expect(windows.replies).toEqual([]);
  });

  it('kitty: push, pop, set, add and remove, and the query answered', async () => {
    const t = pane({ kitty: true });
    await t.write('\x1b[?u');
    await t.write('\x1b[>1u\x1b[?u');
    await t.write('\x1b[>5u\x1b[?u');
    await t.write('\x1b[<u\x1b[?u');
    await t.write('\x1b[=8;2u\x1b[?u');
    await t.write('\x1b[=1;3u\x1b[?u');
    await t.write('\x1b[=3u\x1b[?u');
    await t.write('\x1b[<5u\x1b[?u');
    expect(t.replies).toEqual(['\x1b[?0u', '\x1b[?1u', '\x1b[?5u', '\x1b[?1u', '\x1b[?9u', '\x1b[?8u', '\x1b[?3u', '\x1b[?0u']);
  });

  it('kitty: one stack for each screen, both cleared by a full reset; the stack has a limit', async () => {
    const t = pane({ kitty: true });
    await t.write('\x1b[>1u');
    await t.write('\x1b[?1049h\x1b[>15u');
    expect(t.modes.kitty).toBe(15);
    await t.write('\x1b[?1049l');
    expect(t.modes.kitty).toBe(1);
    await t.write('\x1bc');
    expect(t.modes.kitty).toBe(0);
    for (let i = 0; i < KITTY_STACK_LIMIT + 4; i++) await t.write(`\x1b[>${(i % 31) + 1}u`);
    expect(t.modes.state().kitty.normal.length).toBe(KITTY_STACK_LIMIT + 1);
  });

  it('modifyOtherKeys: CSI > 4 ; n m, off with CSI > 4 m, CSI > 4 n and a full reset', async () => {
    const t = pane({ kitty: true });
    await t.write('\x1b[>4;2m');
    expect(t.modes.modifyOtherKeys).toBe(2);
    await t.write('\x1b[>4m');
    expect(t.modes.modifyOtherKeys).toBe(0);
    await t.write('\x1b[>4;1m');
    expect(t.modes.modifyOtherKeys).toBe(1);
    await t.write('\x1b[>4n');
    expect(t.modes.modifyOtherKeys).toBe(0);
    await t.write('\x1b[>4;2m\x1bc');
    expect(t.modes.modifyOtherKeys).toBe(0);
    // Other resources, and SGR, are not it.
    await t.write('\x1b[>1;2m\x1b[1m');
    expect(t.modes.modifyOtherKeys).toBe(0);
  });

  it('go with a torn-off pane: its state, parsed, restored', async () => {
    const t = pane({ win32: true, kitty: true });
    await t.write('\x1b[?9001h\x1b[>1u\x1b[>4;2m');
    const carried = parseKeyModesState(JSON.parse(JSON.stringify(t.modes.state())));
    expect(carried).toEqual({ win32: true, modifyOtherKeys: 2, kitty: { normal: [0, 1], alternate: [0] } });
    const next = pane({ win32: true, kitty: true });
    next.modes.restore(carried!);
    expect([next.modes.win32, next.modes.kitty, next.modes.modifyOtherKeys]).toEqual([true, 1, 2]);
    expect(parseKeyModesState({ win32: 'yes' })).toBeUndefined();
    expect(parseKeyModesState({ win32: true, modifyOtherKeys: 0, kitty: { normal: [], alternate: [0] } })).toBeUndefined();
    expect(parseKeyModesState({ win32: true, modifyOtherKeys: 0, kitty: { normal: [64], alternate: [0] } })).toBeUndefined();
  });
});

describe('modes a program left on, when the shell has the keyboard again', () => {
  it("go at the shell's prompt (the main screen's kitty flags and modifyOtherKeys); win32-input-mode, ConPTY's, stays", async () => {
    const t = pane({ win32: true, kitty: true });
    await t.write('\x1b[?9001h\x1b[>1u\x1b[>5u\x1b[>4;2m');
    t.modes.shellHasKeyboard();
    expect([t.modes.win32, t.modes.kitty, t.modes.modifyOtherKeys]).toEqual([true, 0, 0]);
    // A full-screen program's own, on the alternate screen, are not the shell's to clear.
    await t.write('\x1b[?1049h\x1b[>1u');
    t.modes.shellHasKeyboard();
    expect(t.modes.kitty).toBe(1);
  });

  it("go when the pane's own process group is back in the foreground, not at the first report or another group", async () => {
    const t = pane({ kitty: true });
    t.modes.foreground(100); // the shell
    await t.write('\x1b[>1u');
    t.modes.foreground(200); // a program
    expect(t.modes.kitty).toBe(1);
    t.modes.foreground(200);
    expect(t.modes.kitty).toBe(1);
    t.modes.foreground(100);
    expect(t.modes.kitty).toBe(0);
  });

  it('the alternate screen starts afresh each time it is entered; CSI > m resets modifyOtherKeys', async () => {
    const t = pane({ kitty: true });
    await t.write('\x1b[?1049h\x1b[>3u\x1b[?1049l');
    await t.write('\x1b[?1049h');
    expect(t.modes.kitty).toBe(0);
    await t.write('\x1b[?1049l\x1b[>4;2m\x1b[>m');
    expect(t.modes.modifyOtherKeys).toBe(0);
    await t.write('\x1b[>4;1m\x1b[>0m');
    expect(t.modes.modifyOtherKeys).toBe(0);
  });
});
