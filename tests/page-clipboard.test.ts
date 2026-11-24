/**
 * A program's page shares the terminal's copy and paste keys (protocol/page-runtime.ts, page-clipboard.ts): its
 * runtime takes Ctrl+Shift+C/V and the Insert keys where the page left them and asks the terminal; the terminal
 * answers only the frame with the keyboard, and only for the user's own key press.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE_FEED_RUNTIME } from '../src/protocol/page-runtime';
import { runtimeFrame, RuntimeFrame, flush } from './canvas/runtime-frame';
import { wirePageClipboard } from '../src/page-clipboard';

describe('the page runtime: the copy and paste keys', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  const setUp = () => {
    const commands: unknown[][] = [];
    rf = runtimeFrame({
      code: LINE_FEED_RUNTIME,
      before: (win) => { win.document.execCommand = (...a: unknown[]) => { commands.push(a); return true; }; },
    });
    const field = rf.win.document.createElement('input');
    field.value = 'hello world';
    rf.win.document.body.appendChild(field);
    field.focus();
    const press = (key: string, code: string, mods: { ctrl?: boolean; shift?: boolean } = {}, at: EventTarget = field) => {
      const e = new rf!.win.KeyboardEvent('keydown', { key, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, bubbles: true, cancelable: true });
      at.dispatchEvent(e);
      return e.defaultPrevented;
    };
    return { field, press, commands };
  };

  it('Ctrl+Shift+C and Ctrl+Insert ask the terminal to copy the selected text', () => {
    const { field, press } = setUp();
    field.setSelectionRange(0, 5);
    expect(press('C', 'KeyC', { ctrl: true, shift: true })).toBe(true);
    expect(press('Insert', 'Insert', { ctrl: true })).toBe(true);
    expect(rf!.named('_copy').map((m) => m.data)).toEqual([{ text: 'hello' }, { text: 'hello' }]);
  });

  it('Ctrl+Shift+V and Shift+Insert ask the terminal to paste; its text goes into the field that had the keyboard', () => {
    const { field, press, commands } = setUp();
    expect(press('V', 'KeyV', { ctrl: true, shift: true })).toBe(true);
    expect(rf!.named('_paste')).toHaveLength(1);
    rf!.send('_paste_text', { text: 'pasted' });
    expect(commands).toEqual([['insertText', false, 'pasted']]);
    // A text with no request before it, or once the field has lost the keyboard, goes nowhere.
    rf!.send('_paste_text', { text: 'unasked' });
    expect(press('Insert', 'Insert', { shift: true })).toBe(true);
    field.blur();
    rf!.send('_paste_text', { text: 'late' });
    expect(commands).toHaveLength(1);
  });

  it("leaves a key the page's own handler took, Ctrl+C and Ctrl+V (the engine's), and keys outside a field for paste", () => {
    const { field, press } = setUp();
    field.addEventListener('keydown', (e: KeyboardEvent) => { if (e.key === 'V') e.preventDefault(); });
    press('V', 'KeyV', { ctrl: true, shift: true });
    expect(press('c', 'KeyC', { ctrl: true })).toBe(false);
    expect(press('v', 'KeyV', { ctrl: true })).toBe(false);
    field.blur();
    press('Insert', 'Insert', { shift: true }, rf!.win.document.body);
    expect(rf!.named('_paste')).toHaveLength(0);
  });

  it("selects all of the page at the Mac's Edit menu's Select All", () => {
    const { commands } = setUp();
    rf!.send('_select_all');
    expect(commands).toEqual([['selectAll']]);
  });
});

describe('the terminal answers a page only for the user\'s own key press, in the frame with the keyboard', () => {
  const frameWindow = () => ({ postMessage: vi.fn() });
  const ask = (win: Window, source: unknown, name: string, data?: unknown) =>
    win.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name, data }, source: source as Window }));

  it('pastes and copies when the key was pressed and the frame has the keyboard; refuses otherwise', async () => {
    const source = frameWindow();
    let pressed = true;
    let focused = true;
    let windowHasKeyboard = true;
    const copies: string[] = [];
    const io = {
      pressed: vi.fn(async () => pressed),
      read: async () => 'the clipboard',
      copy: (t: string) => { copies.push(t); },
      focusedFrame: (s: MessageEventSource | null) => (focused && s === (source as unknown) ? ({} as HTMLIFrameElement) : null),
      hasFocus: () => windowHasKeyboard,
    };
    const ac = new AbortController();
    wirePageClipboard(window, ac.signal, io);
    ask(window, source, '_paste');
    await flush(); await flush();
    expect(source.postMessage).toHaveBeenCalledWith({ type: 'termpaper', name: '_paste_text', data: { text: 'the clipboard' } }, '*');
    expect(io.pressed).toHaveBeenLastCalledWith('paste');
    ask(window, source, '_copy', { text: 'selected' });
    await flush();
    expect(copies).toEqual(['selected']);

    // No key pressed by the user (a script's request): nothing read, nothing copied.
    pressed = false;
    source.postMessage.mockClear();
    ask(window, source, '_paste');
    ask(window, source, '_copy', { text: 'planted' });
    await flush(); await flush();
    expect(source.postMessage).not.toHaveBeenCalled();
    expect(copies).toEqual(['selected']);

    // A frame without the keyboard is not asked about at all.
    pressed = true;
    focused = false;
    io.pressed.mockClear();
    ask(window, source, '_paste');
    await flush();
    expect(io.pressed).not.toHaveBeenCalled();

    // Another app or another Termpaper window has the keyboard (the user pastes there): this window's page,
    // its frame still the active element here, gets nothing, and no press is asked about.
    focused = true;
    windowHasKeyboard = false;
    source.postMessage.mockClear();
    ask(window, source, '_paste');
    ask(window, source, '_copy', { text: 'planted' });
    await flush(); await flush();
    expect(io.pressed).not.toHaveBeenCalled();
    expect(source.postMessage).not.toHaveBeenCalled();
    expect(copies).toEqual(['selected']);

    // The window loses the keyboard while the press is checked: nothing is pasted.
    windowHasKeyboard = true;
    io.pressed.mockImplementation(async () => { windowHasKeyboard = false; return true; });
    ask(window, source, '_paste');
    await flush(); await flush();
    expect(source.postMessage).not.toHaveBeenCalled();
    ac.abort();
  });
});
