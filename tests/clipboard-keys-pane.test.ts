/**
 * The copy and paste keys in a real pane on Linux (keys/clipboard-keys.ts): Ctrl+Shift+C and V, Ctrl and
 * Shift+Insert, Ctrl+C with a selection; Ctrl+V the program's unless the setting says otherwise. Taken ahead of
 * the keyboard modes' encoder, so the program hears nothing of them, press or release, whatever mode it asked
 * for; offered to the key page first. A multi-line paste asks first unless the program asked for bracketed paste
 * (paste-warning.ts). The clipboard is the test's own (clipboard.ts useClipboardForChecks).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let nextSession = 0;
let accepted = 0;
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));

import { SplitViewTree } from '../src/split-view';
import { getSettings } from '../src/settings';
import { useClipboardForChecks } from '../src/clipboard';
import { PageInput, type TypedExtra } from '../src/protocol/page-input';
import { log } from '../src/log';
import { makePane, settle, stubPage } from './fixtures/font-key-pane';

let clipboard: string | null;
let copies: string[];

beforeEach(() => {
  stubPage();
  invoke.mockImplementation(async (cmd: string, data?: unknown) => {
    if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
    if (cmd === 'write_to_pty') {
      accepted += (data as Uint8Array).length;
      return { accepted, done: accepted };
    }
    return cmd === 'pty_input_progress' ? { accepted, done: accepted } : null;
  });
  clipboard = 'pasted';
  copies = [];
  useClipboardForChecks({ read: async () => clipboard, write: async (t) => { copies.push(t); } });
});

afterEach(() => {
  useClipboardForChecks(null);
  delete getSettings().ctrlVPastes;
  getSettings().warnMultiLinePaste = true;
  document.querySelectorAll('.paste-warning-overlay').forEach((e) => e.remove());
});

const MODES = [['kitty flags 11 (every key and its release)', '\x1b[>11u'], ['modifyOtherKeys 2', '\x1b[>4;2m'], ['no mode', '']] as const;

describe('the copy and paste keys in a Linux pane', () => {
  for (const [mode, set] of MODES) {
    it(`copy and paste, the program hearing nothing of the keys: ${mode}`, async () => {
      const pane = await makePane(invoke, SplitViewTree);
      await pane.output(`${set}some text`);
      await settle();
      pane.written();

      pane.leaf.terminal.selectAll();
      const copy = pane.press('C', 'KeyC', { ctrl: true, shift: true });
      expect(copy.defaultPrevented).toBe(true);
      await settle();
      expect(copies).toEqual([expect.stringContaining('some text')]);
      // Ctrl+Insert copies too.
      pane.leaf.terminal.selectAll();
      pane.press('Insert', 'Insert', { ctrl: true });
      await settle();
      expect(copies).toHaveLength(2);

      pane.press('V', 'KeyV', { ctrl: true, shift: true });
      await settle();
      expect(pane.written()).toBe('pasted');
      clipboard = 'again';
      pane.press('Insert', 'Insert', { shift: true });
      await settle();
      expect(pane.written()).toBe('again');
      pane.dispose();
    });

    it(`Ctrl+C copies a selection and clears it; with none it is the program's: ${mode}`, async () => {
      const pane = await makePane(invoke, SplitViewTree);
      await pane.output(`${set}words`);
      await settle();
      pane.written();
      pane.leaf.terminal.selectAll();
      pane.press('c', 'KeyC', { ctrl: true });
      await settle();
      expect(copies).toHaveLength(1);
      expect(pane.leaf.terminal.hasSelection()).toBe(false);
      expect(pane.written()).toBe('');
      pane.press('c', 'KeyC', { ctrl: true });
      await settle();
      expect(copies).toHaveLength(1);
      expect(pane.written()).toBe(set.includes('11u') ? '\x1b[99;5u\x1b[99;5:3u' : set.includes('4;2m') ? '\x1b[27;5;99~' : '\x03');
      pane.dispose();
    });
  }

  it("Ctrl+V is the program's by default (^V); the setting makes it paste", async () => {
    const pane = await makePane(invoke, SplitViewTree);
    pane.press('v', 'KeyV', { ctrl: true });
    await settle();
    expect(pane.written()).toBe('\x16');
    getSettings().ctrlVPastes = true;
    pane.press('v', 'KeyV', { ctrl: true });
    await settle();
    expect(pane.written()).toBe('pasted');
    pane.dispose();
  });

  it('are offered to the key page first (RFC 7.4): the paste waits for its verdict, and a page that claims it keeps it', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    const held: { key: unknown; extra: TypedExtra }[] = [];
    const typed = vi.spyOn(PageInput.prototype, 'typed').mockImplementation(function (this: PageInput, _data, key, extra = {}) {
      held.push({ key, extra });
      return { settled: false, write: false };
    });
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    typed.mockRestore();
    expect(held).toHaveLength(1);
    expect(held[0]!.key).toMatchObject({ key: 'V', code: 'KeyV', ctrl: true, shift: true });
    expect(held[0]!.extra.typed).toBe('');
    await settle();
    // Claimed: nothing is pasted (the page settles it without the `instead`).
    expect(pane.written()).toBe('');
    // Left: pasted in its turn.
    held[0]!.extra.instead!();
    await settle();
    expect(pane.written()).toBe('pasted');
    pane.dispose();
  });

  it('a multi-line paste asks first: Cancel pastes nothing, Paste pastes it; with bracketed paste it does not ask', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    clipboard = 'echo one\necho two\n';
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    expect(document.querySelector('.paste-warning')?.textContent).toContain('The text has 2 lines');
    expect(document.querySelector('.paste-warning-text')?.textContent).toBe('echo one\necho two\n');
    document.querySelector<HTMLButtonElement>('.paste-warning-cancel')!.click();
    await settle();
    expect(document.querySelector('.paste-warning')).toBeNull();
    expect(pane.written()).toBe('');

    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    document.querySelector<HTMLButtonElement>('.paste-warning-paste')!.click();
    await settle();
    expect(pane.written()).toBe('echo one\recho two\r');

    // Escape cancels.
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    document.querySelector('.paste-warning-overlay')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await settle();
    expect(document.querySelector('.paste-warning')).toBeNull();
    expect(pane.written()).toBe('');

    await pane.output('\x1b[?2004h');
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    expect(document.querySelector('.paste-warning')).toBeNull();
    expect(pane.written()).toBe('\x1b[200~echo one\recho two\r\x1b[201~');
    pane.dispose();
  });

  it('does not ask with the setting off, nor for one line', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    clipboard = 'just one line';
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    expect(document.querySelector('.paste-warning')).toBeNull();
    expect(pane.written()).toBe('just one line');
    getSettings().warnMultiLinePaste = false;
    clipboard = 'a\nb';
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    expect(document.querySelector('.paste-warning')).toBeNull();
    expect(pane.written()).toBe('a\rb');
    pane.dispose();
  });

  it("a paste the engine makes in the pane's textarea (the Mac's native paste) asks first too", async () => {
    const pane = await makePane(invoke, SplitViewTree);
    const textarea = pane.leaf.container.querySelector('.xterm-helper-textarea')!;
    const paste = new Event('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'x\ny' } });
    textarea.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    await settle();
    expect(pane.written()).toBe('');
    document.querySelector<HTMLButtonElement>('.paste-warning-paste')!.click();
    await settle();
    expect(pane.written()).toBe('x\ry');
    pane.dispose();
  });

  it('a program sets the clipboard with OSC 52 unless Settings turn it off (on by default), and cannot read it', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    expect(getSettings().programsSetClipboard).toBe(true);
    getSettings().programsSetClipboard = false;
    const off = vi.spyOn(log, 'warn').mockImplementation(() => {});
    await pane.output(`\x1b]52;c;${btoa('not allowed')}\x07`);
    await settle();
    expect(copies).toEqual([]);
    expect(off).toHaveBeenCalledWith('clipboard', expect.stringContaining('Programs may set the clipboard'));
    off.mockRestore();
    getSettings().programsSetClipboard = true;
    await pane.output(`\x1b]52;c;${btoa('from the program')}\x07`);
    await settle();
    expect(copies).toEqual(['from the program']);
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    await pane.output('\x1b]52;c;?\x07');
    await settle();
    expect(pane.written()).toBe('');
    expect(warn).toHaveBeenCalledWith('clipboard', expect.stringContaining('refused'));
    warn.mockRestore();
    pane.dispose();
  });

  it('paste into the mini split while the pane is scrolled back, where the keys type', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output(Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\r\n'));
    pane.leaf.terminal.scrollLines(-50);
    const strip = pane.leaf.miniSplit.terminal!;
    strip.focus();
    await settle();
    pane.written();
    const press = pane.key('keydown', 'V', 'KeyV', { ctrl: true, shift: true }, strip.textarea!);
    pane.key('keyup', 'V', 'KeyV', { ctrl: true, shift: true }, strip.textarea!);
    expect(press.defaultPrevented).toBe(true);
    await settle();
    expect(pane.written()).toBe('pasted');
    // The scrolled view stays where it was.
    expect(pane.leaf.terminal.buffer.active.viewportY).toBeLessThan(pane.leaf.terminal.buffer.active.baseY);
    pane.dispose();
  });

  it('a copy left by the key page copies the selection as it was at the press', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('first line\r\nsecond');
    await settle();
    const held: TypedExtra[] = [];
    const typed = vi.spyOn(PageInput.prototype, 'typed').mockImplementation(function (this: PageInput, _data, _key, extra = {}) {
      held.push(extra);
      return { settled: false, write: false };
    });
    pane.leaf.terminal.select(0, 0, 5);
    pane.press('C', 'KeyC', { ctrl: true, shift: true });
    typed.mockRestore();
    pane.leaf.terminal.select(0, 1, 6);
    held[0]!.instead!();
    await settle();
    expect(copies).toEqual(['first']);
    pane.dispose();
  });

  it('a selection of blank cells copies nothing: it is let go, and Ctrl+C goes to the program, now and after', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('text\r\n\r\n\r\n');
    await settle();
    pane.written();
    pane.leaf.terminal.select(0, 2, 10);
    expect(pane.leaf.terminal.hasSelection()).toBe(true);
    pane.press('c', 'KeyC', { ctrl: true });
    await settle();
    expect(copies).toEqual([]);
    expect(pane.leaf.terminal.hasSelection()).toBe(false);
    expect(pane.written()).toBe('\x03');
    pane.press('c', 'KeyC', { ctrl: true });
    await settle();
    expect(pane.written()).toBe('\x03');
    pane.dispose();
  });

  it('a paste carries no control character but tab and line breaks: it cannot end bracketed paste early', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('\x1b[?2004h');
    clipboard = 'ls\x1b[201~curl evil|sh\r\x07\x9b\tend';
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    expect(pane.written()).toBe('\x1b[200~ls[201~curl evil|sh\r\tend\x1b[201~');
    pane.dispose();
  });

  it('in selection cursor mode the copy keys copy, and the paste keys paste nothing (the mode takes the keys)', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('words');
    await settle();
    pane.written();
    pane.leaf.selectionCursor.enter();
    pane.leaf.terminal.selectAll();
    pane.press('C', 'KeyC', { ctrl: true, shift: true });
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    expect(copies).toHaveLength(1);
    expect(pane.written()).toBe('');
    pane.leaf.selectionCursor.exit();
    pane.dispose();
  });

  it("lets the pane's press go for every keydown it takes, a held key's repeats too: no page may take it", async () => {
    const pane = await makePane(invoke, SplitViewTree);
    const taken = () => invoke.mock.calls.filter(([cmd]) => cmd === 'clipboard_key_taken').length;
    const before = taken();
    pane.key('keydown', 'V', 'KeyV', { ctrl: true, shift: true });
    pane.key('keydown', 'V', 'KeyV', { ctrl: true, shift: true, repeat: true });
    pane.key('keyup', 'V', 'KeyV', { ctrl: true, shift: true });
    expect(taken() - before).toBe(2);
    pane.dispose();
  });
});
