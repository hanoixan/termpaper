import { describe, expect, it } from 'vitest';
import type { KeyModesView } from '../../src/keys/modes';
import { PaneKeys } from '../../src/keys/pane-keys';
import type { TypedTicket } from '../../src/protocol/page-input';
import type { Mods } from './key-event';
import { ev } from './key-event';

/** A DOM key event, as the browser makes one (keyCode included, which KeyboardEventInit cannot set). */
function key(type: 'keydown' | 'keyup', k: string, code: string, mods: Mods & { isComposing?: boolean; keyCode?: number } = {}): KeyboardEvent {
  const plain = ev(type, k, code, mods);
  const e = new KeyboardEvent(type, {
    key: k, code, ctrlKey: plain.ctrlKey, shiftKey: plain.shiftKey, altKey: plain.altKey, metaKey: plain.metaKey,
    repeat: plain.repeat, isComposing: !!mods.isComposing, bubbles: true, cancelable: true,
  });
  Object.defineProperty(e, 'keyCode', { get: () => mods.keyCode ?? plain.keyCode });
  return e;
}

function pane(modes: Partial<KeyModesView>, options: { isMac?: boolean; claim?: (data: string) => boolean } = {}) {
  const written: string[] = [];
  const offered: { data: string; typed: string | undefined; key: string }[] = [];
  const user: boolean[] = [];
  const via = (_data: string, typing: boolean) => { user.push(typing); };
  const keys = new PaneKeys({
    modes: () => ({ win32: false, kitty: 0, modifyOtherKeys: 0, ...modes }),
    typed: (data, e, extra, through) => {
      through(data, !!e);
      if (e) offered.push({ data, typed: extra.typed, key: e.key });
      const claimed = !!e && !!options.claim?.(data);
      const write = !claimed && (!extra.follows || extra.follows.write);
      if (write) written.push(data);
      const ticket: TypedTicket = { settled: true, write: !claimed };
      return ticket;
    },
    applicationCursor: () => false,
    isMac: !!options.isMac,
    macOptionIsMeta: () => false,
  });
  const press = (k: string, code: string, mods: Mods = {}) => {
    const d = key('keydown', k, code, mods);
    const handled = keys.handle(d, via);
    const u = key('keyup', k, code, mods);
    return { handled, released: keys.handle(u, via), prevented: d.defaultPrevented };
  };
  return { handle: (e: KeyboardEvent) => keys.handle(e, via), written, offered, press, user };
}

describe("a pane's keys in win32-input-mode", () => {
  it('sends every press and release, offering the press as a key with its legacy bytes for a routed program', () => {
    const t = pane({ win32: true });
    expect(t.press('Enter', 'Enter', { ctrl: true })).toEqual({ handled: true, released: true, prevented: true });
    expect(t.written).toEqual(['\x1b[13;28;10;1;8;1_', '\x1b[13;28;10;0;8;1_']);
    expect(t.offered).toEqual([{ data: '\x1b[13;28;10;1;8;1_', typed: '\r', key: 'Enter' }]);
    // Through the terminal's input: the press as a key typed (the pane goes to its end), the release not.
    expect(t.user).toEqual([true, false]);
  });

  it('sends the modifier keys themselves, never offered to a page', () => {
    const t = pane({ win32: true });
    t.handle(key('keydown', 'Control', 'ControlLeft', { ctrl: true }));
    t.handle(key('keyup', 'Control', 'ControlLeft'));
    expect(t.written).toEqual(['\x1b[17;29;0;1;8;1_', '\x1b[17;29;0;0;0;1_']);
    expect(t.offered).toEqual([]);
    expect(t.user).toEqual([false, false]);
  });

  it("sends no release for a press a page kept, or one that went elsewhere (a shortcut)", () => {
    const t = pane({ win32: true }, { claim: (d) => d.startsWith('\x1b[88;') });
    t.press('x', 'KeyX');
    expect(t.written).toEqual([]);
    expect(t.handle(key('keyup', 'q', 'KeyQ'))).toBe(false);
  });

  it('leaves to xterm: an input method, dead keys and the key that completes one, the clipboard keys, Shift+Page Up', () => {
    const t = pane({ win32: true });
    expect(t.handle(key('keydown', 'a', 'KeyA', { isComposing: true }))).toBe(false);
    expect(t.handle(key('keydown', 'Process', 'KeyA', { keyCode: 229 }))).toBe(false);
    expect(t.handle(key('keydown', 'Dead', 'BracketLeft'))).toBe(false);
    expect(t.handle(key('keydown', 'é', 'KeyE'))).toBe(false);
    expect(t.handle(key('keyup', 'é', 'KeyE'))).toBe(false);
    expect(t.press('V', 'KeyV', { ctrl: true, shift: true }).handled).toBe(false);
    expect(t.press('C', 'KeyC', { ctrl: true, shift: true }).handled).toBe(false);
    expect(t.press('Insert', 'Insert', { shift: true }).handled).toBe(false);
    expect(t.press('PageUp', 'PageUp', { shift: true }).handled).toBe(false);
    expect(t.written).toEqual([]);
    // The next key after the dead key's is a key again.
    expect(t.press('a', 'KeyA').handled).toBe(true);
  });

  it("types AltGr's character with Windows' LEFT_CTRL and RIGHT_ALT, and tells a routed program the character", () => {
    const t = pane({ win32: true });
    t.handle(key('keydown', 'Control', 'ControlLeft', { ctrl: true }));
    t.handle(key('keydown', 'AltGraph', 'AltRight', { ctrl: true, alt: true }));
    t.handle(key('keydown', '@', 'KeyQ', { ctrl: true, alt: true }));
    expect(t.written[t.written.length - 1]).toBe('\x1b[81;16;64;1;9;1_');
    expect(t.offered[t.offered.length - 1]).toEqual({ data: '\x1b[81;16;64;1;9;1_', typed: '@', key: '@' });
  });

  it('is xterm\'s again once the mode is off', () => {
    const modes = { win32: true };
    const t = pane(modes);
    t.handle(key('keydown', 'a', 'KeyA'));
    modes.win32 = false;
    expect(t.handle(key('keyup', 'a', 'KeyA'))).toBe(false);
    expect(t.press('Enter', 'Enter', { ctrl: true }).handled).toBe(false);
    expect(t.written).toEqual(['\x1b[65;30;97;1;0;1_']);
  });
});

describe('an Escape Termpaper types itself (after a paste)', () => {
  it("is the key's press and release in the pane's mode, and a bare ESC without one", () => {
    const esc = (modes: Partial<KeyModesView>) => {
      const keys = new PaneKeys({
        modes: () => ({ win32: false, kitty: 0, modifyOtherKeys: 0, ...modes }),
        typed: () => ({ settled: true, write: true }),
        applicationCursor: () => false,
        isMac: false,
        macOptionIsMeta: () => false,
      });
      return keys.escape();
    };
    expect(esc({ win32: true })).toBe('\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_');
    expect(esc({ kitty: 1 })).toBe('\x1b[27u');
    expect(esc({ kitty: 3 })).toBe('\x1b[27u\x1b[27;1:3u');
    expect(esc({ modifyOtherKeys: 2 })).toBe('\x1b');
    expect(esc({})).toBe('\x1b');
  });
});

describe("a pane's keys under the kitty protocol and modifyOtherKeys", () => {
  it('kitty 1: Ctrl+Enter as CSI 13;5u, offered with those bytes; plain text and Enter left to xterm', () => {
    const t = pane({ kitty: 1 });
    expect(t.press('Enter', 'Enter', { ctrl: true }).handled).toBe(true);
    expect(t.offered).toEqual([{ data: '\x1b[13;5u', typed: '\x1b[13;5u', key: 'Enter' }]);
    expect(t.press('a', 'KeyA').handled).toBe(false);
    expect(t.press('Enter', 'Enter').handled).toBe(false);
    expect(t.written).toEqual(['\x1b[13;5u']);
  });

  it('kitty 3: a release follows its press; an arrow is sent from here so its release can follow it', () => {
    const t = pane({ kitty: 3 });
    t.press('Enter', 'Enter', { ctrl: true });
    t.press('ArrowUp', 'ArrowUp');
    expect(t.written).toEqual(['\x1b[13;5u', '\x1b[13;5:3u', '\x1b[A', '\x1b[1;1:3A']);
  });

  it("kitty on macOS: Cmd's keys stay the app's", () => {
    const t = pane({ kitty: 1 }, { isMac: true });
    expect(t.press('v', 'KeyV', { meta: true }).handled).toBe(false);
  });

  it('modifyOtherKeys 2: Ctrl+Enter as CSI 27;5;13~, no releases; kitty first when both are set', () => {
    const t = pane({ modifyOtherKeys: 2 });
    expect(t.press('Enter', 'Enter', { ctrl: true })).toMatchObject({ handled: true, released: false });
    expect(t.written).toEqual(['\x1b[27;5;13~']);
    const both = pane({ kitty: 1, modifyOtherKeys: 2 });
    both.press('Enter', 'Enter', { ctrl: true });
    expect(both.written).toEqual(['\x1b[13;5u']);
  });
});
