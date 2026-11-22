/**
 * The font size keys in a real pane (Linux's and macOS's keyboard modes: kitty, modifyOtherKeys, none): each
 * press zooms the pane a point, within the wheel's limits, Ctrl+0 puts back the Settings size, and the program
 * hears nothing of them, press or release, whatever mode it asked for. A key page that claims one keeps it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
import { PageInput, type TypedExtra } from '../src/protocol/page-input';
import { MAX_FONT_SIZE } from '../src/terminal';
import { makePane, settle, stubPage } from './fixtures/font-key-pane';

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
});

const base = () => getSettings().fontSize;

describe('the font size keys in a pane', () => {
  for (const [mode, set] of [['kitty, every key as an escape code with its release (flags 11)', '\x1b[>11u'], ['modifyOtherKeys 2', '\x1b[>4;2m'], ['no mode', '']] as const) {
    it(`zoom a point a press and reset, the program hearing none of them: ${mode}`, async () => {
      const pane = await makePane(invoke, SplitViewTree);
      if (set) await pane.output(set);
      await settle();
      pane.written();
      const size = () => pane.leaf.terminal.options.fontSize;

      const plus = pane.press('=', 'Equal', { ctrl: true });
      expect(plus.defaultPrevented).toBe(true); // nor the engine's zoom
      expect(size()).toBe(base() + 1);
      pane.press('+', 'Equal', { ctrl: true, shift: true });
      pane.press('+', 'NumpadAdd', { ctrl: true });
      expect([size(), pane.leaf.fontOffset]).toEqual([base() + 3, 3]);
      pane.press('-', 'Minus', { ctrl: true });
      pane.press('-', 'NumpadSubtract', { ctrl: true });
      expect(size()).toBe(base() + 1);
      pane.press('0', 'Digit0', { ctrl: true });
      expect([size(), pane.leaf.fontOffset]).toEqual([base(), 0]);
      await settle();
      expect(pane.written()).toBe('');

      // Other keys still go as the mode says.
      pane.press('a', 'KeyA', { ctrl: true });
      await settle();
      expect(pane.written()).toBe(mode.startsWith('kitty') ? '\x1b[97;5u\x1b[97;5:3u' : mode.startsWith('modify') ? '\x1b[27;5;97~' : '\x01');
      pane.dispose();
    });
  }

  it("leave a later key's release to the program when their own release never came (lost with the keyboard): kitty flags 11", async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('\x1b[>11u');
    await settle();
    pane.written();
    pane.key('keydown', '=', 'Equal', { ctrl: true }); // its keyup never comes
    expect(pane.leaf.terminal.options.fontSize).toBe(base() + 1);
    pane.press('=', 'Equal');
    await settle();
    expect(pane.written()).toBe('\x1b[61u\x1b[61;1:3u');
    // Lost with the keyboard: the pane forgets the press, and the key's next release is the program's.
    pane.key('keydown', '=', 'Equal', { ctrl: true });
    pane.leaf.container.querySelector('.xterm-helper-textarea')!.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    const release = pane.key('keyup', '=', 'Equal');
    expect(release.defaultPrevented).toBe(false); // left to the program's side, not taken as the font key's
    await settle();
    expect(pane.written()).toBe('');
    pane.dispose();
  });

  it('zoom from the mini split while the pane is scrolled back: the strip follows, and the program hears nothing', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('\x1b[>11u' + Array.from({ length: 200 }, (_, i) => `line ${i}`).join('\r\n'));
    pane.leaf.terminal.scrollLines(-50);
    const strip = pane.leaf.miniSplit.terminal;
    expect(strip).not.toBeNull();
    await settle();
    pane.written();
    const update = vi.spyOn(pane.leaf.miniSplit, 'update');
    const at = strip!.textarea!;
    const plus = pane.key('keydown', '=', 'Equal', { ctrl: true }, at);
    pane.key('keyup', '=', 'Equal', { ctrl: true }, at);
    expect(plus.defaultPrevented).toBe(true);
    expect(pane.leaf.terminal.options.fontSize).toBe(base() + 1);
    expect(update).toHaveBeenCalled();
    // The strip is still open (laid again at the pane's new size), in the pane's font.
    const after = pane.leaf.miniSplit.terminal;
    expect(after).not.toBeNull();
    expect(after!.options.fontSize).toBe(base() + 1);
    // Other keys typed there still go as the mode says.
    pane.key('keydown', 'b', 'KeyB', {}, after!.textarea!);
    await settle();
    expect(pane.written()).toBe('\x1b[98u');
    update.mockRestore();
    pane.dispose();
  });

  it('keep within the wheel\'s limits', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    for (let i = 0; i < 100; i++) pane.press('=', 'Equal', { ctrl: true });
    expect(pane.leaf.terminal.options.fontSize).toBe(MAX_FONT_SIZE);
    pane.press('-', 'Minus', { ctrl: true });
    expect(pane.leaf.terminal.options.fontSize).toBe(MAX_FONT_SIZE - 1);
    pane.dispose();
  });

  it('and the wheel make one zoom: Ctrl+0 undoes the wheel\'s too', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    pane.leaf.container.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, ctrlKey: true, cancelable: true }));
    pane.press('=', 'Equal', { ctrl: true });
    expect(pane.leaf.terminal.options.fontSize).toBe(base() + 2);
    pane.press('0', 'Digit0', { ctrl: true });
    expect(pane.leaf.terminal.options.fontSize).toBe(base());
    pane.dispose();
  });

  it('are offered to the key page first (RFC 7.4): the zoom waits for its verdict, and its program is told nothing typed', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    // The pane's input to its pages holds the key, as it does while its key page has it.
    const held: { key: unknown; extra: TypedExtra }[] = [];
    const typed = vi.spyOn(PageInput.prototype, 'typed').mockImplementation(function (this: PageInput, _data, key, extra = {}) {
      held.push({ key, extra });
      return { settled: false, write: false };
    });
    pane.press('=', 'Equal', { ctrl: true });
    typed.mockRestore();
    expect(held).toHaveLength(1);
    expect(held[0]!.key).toMatchObject({ key: '=', code: 'Equal', ctrl: true });
    expect(held[0]!.extra.typed).toBe('');
    expect(pane.leaf.terminal.options.fontSize).toBe(base());
    // Left by the page: done in its turn.
    held[0]!.extra.instead!();
    expect(pane.leaf.terminal.options.fontSize).toBe(base() + 1);
    await settle();
    expect(pane.written()).toBe('');
    pane.dispose();
  });

  it('a pane torn off with its zoom opens at it', async () => {
    const { SplitViewTree: Tree } = await import('../src/split-view');
    const root = document.createElement('div');
    document.body.appendChild(root);
    const tree = new Tree(root, {
      onLeafCreated: () => {}, onLeafRemoved: () => {}, onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
      onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
    });
    const leaf = tree.createLeaf('torn', root, null, { carriedFontOffset: 3 });
    expect([leaf.terminal.options.fontSize, leaf.fontOffset]).toEqual([base() + 3, 3]);
    tree.dispose();
    root.remove();
  });
});
