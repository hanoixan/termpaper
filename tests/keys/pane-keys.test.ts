import { describe, expect, it } from 'vitest';
import type { KeyModesView } from '../../src/keys/modes';
import { isCtrlC, PaneKeys } from '../../src/keys/pane-keys';
import { type InputPage, keyInfo, PageInput, parseInputConfig } from '../../src/protocol/page-input';
import type { Clock } from '../../src/protocol/pane-protocol';
import type { Scope } from '../../src/protocol/scopes';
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

/** A scope and page that take keys, for the claim tests (tests/protocol/page-input.test.ts has the rest). */
const scope = { key: 'abcdef', short: '3', handshake: true, hash: 0n, deadline: 1e9 } as unknown as Scope;
const clock: Clock = { now: () => 0, setTimer: () => 0, clearTimer: () => {} };

/**
 * A pane's keys, typed through a real PageInput: what is written to the PTY is what PageInput writes, releases
 * after their presses included. `claim`: a page takes keys, and keeps the ones it returns true for.
 */
function pane(modes: Partial<KeyModesView>, options: { isMac?: boolean; claim?: (key: string) => boolean } = {}) {
  const written: string[] = [];
  const offered: { typed: string; key: string }[] = [];
  const user: boolean[] = [];
  const via = (_data: string, typing: boolean) => { user.push(typing); };
  const input = new PageInput({ send: () => true, writePty: (d) => written.push(d) }, clock);
  if (options.claim) {
    const claim = options.claim;
    const page: InputPage = {
      scope, item: 'i', index: 0, config: () => parseInputConfig(new Map(), true), handlers: () => ({ key: true, pointer: false, wheel: false }),
      post: (m) => {
        const { n, event } = m.data as { n: number; event: { key: string; typed: string } };
        offered.push({ typed: event.typed, key: event.key });
        input.answer(page, { n, claimed: claim(event.key) });
      },
      live: () => true, onScreen: () => true, under: () => false, outline: () => {}, hasKeyboard: () => false,
    };
    input.add(page);
  }
  const keys = new PaneKeys({
    modes: () => ({ win32: false, kitty: 0, modifyOtherKeys: 0, ...modes }),
    typed: (data, e, extra, through) => {
      through(data, !!e);
      return input.typed(data, e ? keyInfo(e) : null, extra);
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
  return { keys, handle: (e: KeyboardEvent) => keys.handle(e, via), written, offered, press, user };
}

describe("the pane menu's keys", () => {
  it('are never encoded for the program: the menu key, and Shift+F10 off the Mac, under win32-input-mode and kitty', () => {
    for (const modes of [{ win32: true }, { kitty: 8 }, { kitty: 31 }, { modifyOtherKeys: 2 }]) {
      const t = pane(modes);
      expect(t.press('ContextMenu', 'ContextMenu').handled).toBe(false);
      expect(t.press('F10', 'F10', { shift: true }).handled).toBe(false);
      expect(t.written).toEqual([]);
    }
    // On the Mac Shift+F10 stays the program's.
    const mac = pane({ kitty: 8 }, { isMac: true });
    expect(mac.press('F10', 'F10', { shift: true }).handled).toBe(true);
    expect(mac.written.length).toBeGreaterThan(0);
  });
});

describe("a pane's keys in win32-input-mode", () => {
  it('sends every press and release, offering the press as a key with its legacy bytes for a routed program', () => {
    const t = pane({ win32: true }, { claim: () => false });
    expect(t.press('Enter', 'Enter', { ctrl: true })).toEqual({ handled: true, released: true, prevented: true });
    expect(t.written).toEqual(['\x1b[13;28;10;1;8;1_', '\x1b[13;28;10;0;8;1_']);
    // Ctrl+Enter is told as Ctrl+J's LF, which its record carries (default-bindings.ts).
    expect(t.offered).toEqual([{ typed: '\n', key: 'Enter' }]);
    // Through the terminal's input: the press as a key typed (the pane goes to its end), the release not.
    expect(t.user).toEqual([true, false]);
  });

  it('sends the modifier keys themselves, never offered to a page', () => {
    const t = pane({ win32: true }, { claim: () => false });
    t.handle(key('keydown', 'Control', 'ControlLeft', { ctrl: true }));
    t.handle(key('keyup', 'Control', 'ControlLeft'));
    expect(t.written).toEqual(['\x1b[17;29;0;1;8;1_', '\x1b[17;29;0;0;0;1_']);
    expect(t.offered).toEqual([]);
    expect(t.user).toEqual([false, false]);
  });

  it("sends no release for a press a page kept, or one that went elsewhere (a shortcut)", () => {
    const t = pane({ win32: true }, { claim: (k) => k === 'x' });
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
    const t = pane({ win32: true }, { claim: () => false });
    t.handle(key('keydown', 'Control', 'ControlLeft', { ctrl: true }));
    t.handle(key('keydown', 'AltGraph', 'AltRight', { ctrl: true, alt: true }));
    t.handle(key('keydown', '@', 'KeyQ', { ctrl: true, alt: true }));
    expect(t.written[t.written.length - 1]).toBe('\x1b[81;16;64;1;9;1_');
    expect(t.offered[t.offered.length - 1]).toEqual({ typed: '@', key: '@' });
  });

  it('is xterm\'s again once the mode is off', () => {
    const modes = { win32: true };
    const t = pane(modes);
    t.handle(key('keydown', 'a', 'KeyA'));
    modes.win32 = false;
    expect(t.handle(key('keyup', 'a', 'KeyA'))).toBe(false);
    expect(t.press('Enter', 'Enter', { shift: true }).handled).toBe(false);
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
  it('kitty 1: Shift+Enter as CSI 13;2u, offered with those bytes; plain text and Enter left to xterm', () => {
    const t = pane({ kitty: 1 }, { claim: () => false });
    expect(t.press('Enter', 'Enter', { shift: true }).handled).toBe(true);
    expect(t.offered).toEqual([{ typed: '\x1b[13;2u', key: 'Enter' }]);
    expect(t.press('a', 'KeyA').handled).toBe(false);
    expect(t.press('Enter', 'Enter').handled).toBe(false);
    expect(t.written).toEqual(['\x1b[13;2u']);
  });

  it('kitty 3: a release follows its press; an arrow is sent from here so its release can follow it', () => {
    const t = pane({ kitty: 3 });
    t.press('Escape', 'Escape', { ctrl: true });
    t.press('ArrowUp', 'ArrowUp');
    // Shift+Enter has no release without flag 8 (kitty's rule for Enter, Tab and Backspace).
    t.press('Enter', 'Enter', { shift: true });
    expect(t.written).toEqual(['\x1b[27;5u', '\x1b[27;5:3u', '\x1b[A', '\x1b[1;1:3A', '\x1b[13;2u']);
  });

  it("kitty on macOS: Cmd's keys stay the app's", () => {
    const t = pane({ kitty: 1 }, { isMac: true });
    expect(t.press('v', 'KeyV', { meta: true }).handled).toBe(false);
  });

  it('modifyOtherKeys 2: Shift+Enter as CSI 27;2;13~, no releases; kitty first when both are set', () => {
    const t = pane({ modifyOtherKeys: 2 });
    expect(t.press('Enter', 'Enter', { shift: true })).toMatchObject({ handled: true, released: false });
    expect(t.written).toEqual(['\x1b[27;2;13~']);
    const both = pane({ kitty: 1, modifyOtherKeys: 2 });
    both.press('Enter', 'Enter', { shift: true });
    expect(both.written).toEqual(['\x1b[13;2u']);
  });
});

describe('dead keys with Shift between (a capital accented letter)', () => {
  // The layouts' dead keys, their physical keys, and the capital each makes with Shift and E or A.
  const layouts = [
    { name: 'French AZERTY', dead: 'BracketLeft', letter: 'Ê', code: 'KeyE' },
    { name: 'German', dead: 'Equal', letter: 'É', code: 'KeyE' },
    { name: 'Spanish', dead: 'Quote', letter: 'Á', code: 'KeyA' },
    { name: 'US-International', dead: 'Quote', letter: 'Á', code: 'KeyA' },
  ];
  for (const layout of layouts) {
    it(`leaves ${layout.letter} to the browser's composition on ${layout.name}: the Shift between does not end the dead key`, () => {
      const t = pane({ win32: true });
      expect(t.handle(key('keydown', 'Dead', layout.dead))).toBe(false);
      t.handle(key('keydown', 'Shift', 'ShiftLeft', { shift: true }));
      expect(t.handle(key('keydown', layout.letter, layout.code, { shift: true }))).toBe(false);
      expect(t.handle(key('keyup', layout.letter, layout.code, { shift: true }))).toBe(false);
      // The dead key is done with: the next key is a key again.
      expect(t.press('a', 'KeyA').handled).toBe(true);
    });
  }

  it('leaves a pair that does not combine (^ then Shift+X) to the browser too, under kitty as well', () => {
    const t = pane({ kitty: 1 });
    t.handle(key('keydown', 'Dead', 'BracketLeft'));
    t.handle(key('keydown', 'Shift', 'ShiftLeft', { shift: true }));
    expect(t.handle(key('keydown', 'X', 'KeyX', { shift: true, ctrl: true }))).toBe(false);
  });
});

describe('keys whose text the browser gives in no single character', () => {
  it('leaves a ligature key, and a key it cannot name, to xterm as text under win32-input-mode', () => {
    const t = pane({ win32: true });
    expect(t.handle(key('keydown', 'क्ष', 'KeyX'))).toBe(false);
    expect(t.handle(key('keydown', 'Unidentified', 'IntlRo', { keyCode: 0xc1 }))).toBe(false);
    // With Ctrl it is a chord, which xterm has no text for: its record goes.
    expect(t.handle(key('keydown', 'Unidentified', 'IntlRo', { ctrl: true, keyCode: 0xc1 }))).toBe(true);
    expect(t.written).toEqual(['\x1b[193;115;0;1;8;1_']);
  });
});

describe('keys let go when the pane loses the keyboard', () => {
  it("sends each held key's release, as if no modifier were held, after its press; none for a press a page kept", () => {
    const t = pane({ win32: true }, { claim: (k) => k === 'x' });
    t.handle(key('keydown', 'Alt', 'AltLeft', { alt: true }));
    t.handle(key('keydown', 'x', 'KeyX', { alt: true }));
    t.keys.releaseAll();
    expect(t.written).toEqual(['\x1b[18;56;0;1;2;1_', '\x1b[18;56;0;0;0;1_']);
    // The real releases, landing here later, have nothing to follow.
    expect(t.handle(key('keyup', 'Alt', 'AltLeft'))).toBe(false);
  });

  it('sends kitty releases only when the flags report them', () => {
    const t = pane({ kitty: 3 });
    t.handle(key('keydown', 'Escape', 'Escape', { ctrl: true }));
    t.keys.releaseAll();
    expect(t.written).toEqual(['\x1b[27;5u', '\x1b[27;1:3u']);
    const quiet = pane({ kitty: 1 });
    quiet.handle(key('keydown', 'Enter', 'Enter', { shift: true }));
    quiet.keys.releaseAll();
    expect(quiet.written).toEqual(['\x1b[13;2u']);
  });
});

describe('Ctrl+C, however it was typed', () => {
  it('is recognised in every mode, with the lock bits and on another layout (flag 4)', () => {
    for (const d of ['\x03', '\x1b[67;46;3;1;8;1_', '\x1b[67;46;3;1;40;1_', '\x1b[99;5u', '\x1b[99;5:2u', '\x1b[99;133u', '\x1b[99;69u', '\x1b[1089::99;5u', '\x1b[27;5;99~']) {
      expect(isCtrlC(d), JSON.stringify(d)).toBe(true);
    }
    for (const d of ['c', '\x1b[99;6u', '\x1b[99;5:3u', '\x1b[1089;5u', '\x1b[67;46;3;0;8;1_', '\x1b[99;7u']) {
      expect(isCtrlC(d), JSON.stringify(d)).toBe(false);
    }
  });
});

describe('a release that arrives in the other terminal (the strip closed under it)', () => {
  it('goes through the terminal it arrived in; releaseAll through the one each press came through', () => {
    const through: string[] = [];
    const keys = new PaneKeys({
      modes: () => ({ win32: true, kitty: 0, modifyOtherKeys: 0 }),
      typed: (data, _e, _extra, via) => { via(data, false); return { settled: true, write: true }; },
      applicationCursor: () => false,
      isMac: false,
      macOptionIsMeta: () => false,
    });
    const strip = (d: string) => { through.push(`strip ${d.split(';')[3]}`); };
    const main = (d: string) => { through.push(`main ${d.split(';')[3]}`); };
    keys.handle(key('keydown', 'Shift', 'ShiftLeft', { shift: true }), strip);
    keys.handle(key('keyup', 'Shift', 'ShiftLeft'), main);
    keys.handle(key('keydown', 'Control', 'ControlLeft', { ctrl: true }), strip);
    keys.releaseAll();
    expect(through).toEqual(['strip 1', 'main 0', 'strip 1', 'strip 0']);
  });
});

describe('Enter with Shift, Ctrl and Alt, in every mode (Claude Code takes Shift+Enter and Alt+Enter for a new line)', () => {
  const enter = (modes: Partial<KeyModesView>, mods: Mods) => {
    const t = pane(modes);
    const { handled } = t.press('Enter', 'Enter', mods);
    return handled ? t.written : 'xterm';
  };

  it('without a mode, xterm types Shift+Enter (CR) and Alt+Enter (ESC CR); Ctrl+Enter is Ctrl+J, LF', () => {
    for (const mods of [{ shift: true }, { alt: true }]) expect(enter({}, mods)).toBe('xterm');
    expect(enter({}, { ctrl: true })).toEqual(['\n']);
  });

  it('win32-input-mode alone: key records with the modifier in the control key state', () => {
    expect(enter({ win32: true }, { shift: true })).toEqual(['\x1b[13;28;13;1;16;1_', '\x1b[13;28;13;0;16;1_']);
    expect(enter({ win32: true }, { ctrl: true })).toEqual(['\x1b[13;28;10;1;8;1_', '\x1b[13;28;10;0;8;1_']);
    expect(enter({ win32: true }, { alt: true })).toEqual(['\x1b[13;28;13;1;2;1_', '\x1b[13;28;13;0;2;1_']);
  });

  it('kitty (flags 1, and 5 as Claude Code pushes them): CSI 13 ; mods u, on Windows too; Ctrl+Enter LF', () => {
    for (const modes of [{ kitty: 1 }, { kitty: 5 }, { kitty: 5, modifyOtherKeys: 2 }, { kitty: 5, win32: true }, { kitty: 5, modifyOtherKeys: 2, win32: true }]) {
      expect(enter(modes, { shift: true })).toEqual(['\x1b[13;2u']);
      expect(enter(modes, { ctrl: true })).toEqual('win32' in modes ? ['\x1b[13;28;10;1;8;1_', '\x1b[13;28;10;0;8;1_'] : ['\n']);
      expect(enter(modes, { alt: true })).toEqual(['\x1b[13;3u']);
      expect(enter(modes, { shift: true, ctrl: true })).toEqual(['\x1b[13;6u']);
    }
  });

  it('modifyOtherKeys 1 and 2: CSI 27 ; mods ; 13 ~, on Windows too; Ctrl+Enter LF', () => {
    for (const modes of [{ modifyOtherKeys: 2 }, { modifyOtherKeys: 2, win32: true }]) {
      expect(enter(modes, { shift: true })).toEqual(['\x1b[27;2;13~']);
      expect(enter(modes, { ctrl: true })).toEqual('win32' in modes ? ['\x1b[13;28;10;1;8;1_', '\x1b[13;28;10;0;8;1_'] : ['\n']);
      expect(enter(modes, { alt: true })).toEqual(['\x1b[27;3;13~']);
    }
    // Mode 1: only where the legacy bytes lose the modifier (Alt+Enter keeps its ESC CR).
    expect(enter({ modifyOtherKeys: 1 }, { shift: true })).toEqual(['\x1b[27;2;13~']);
    expect(enter({ modifyOtherKeys: 1 }, { ctrl: true })).toEqual(['\n']);
    expect(enter({ modifyOtherKeys: 1 }, { alt: true })).toBe('xterm');
    expect(enter({ modifyOtherKeys: 1, win32: true }, { alt: true })).toEqual(['\x1b[13;28;13;1;2;1_', '\x1b[13;28;13;0;2;1_']);
  });
});

describe('Windows: a program that asked for kitty or modifyOtherKeys gets them ahead of win32-input-mode', () => {
  it("what the protocol leaves to the legacy encoding still goes as key records, which ConPTY asked for", () => {
    const t = pane({ win32: true, kitty: 5 });
    t.press('a', 'KeyA');
    t.press('Enter', 'Enter');
    t.press('Enter', 'Enter', { shift: true });
    expect(t.written).toEqual([
      '\x1b[65;30;97;1;0;1_', '\x1b[65;30;97;0;0;1_',
      '\x1b[13;28;13;1;0;1_', '\x1b[13;28;13;0;0;1_',
      '\x1b[13;2u',
    ]);
  });

  it("a key record's release follows its press; kitty's releases (flag 2) follow a press sent as a record", () => {
    const t = pane({ win32: true, kitty: 3 });
    t.press('ArrowUp', 'ArrowUp');
    t.press('Escape', 'Escape', { ctrl: true });
    expect(t.written).toEqual(['\x1b[38;72;0;1;256;1_', '\x1b[1;1:3A', '\x1b[27;5u', '\x1b[27;5:3u']);
  });

  it("Escape sent by Termpaper: kitty's form under kitty, key records under modifyOtherKeys", () => {
    const esc = (modes: Partial<KeyModesView>) => new PaneKeys({
      modes: () => ({ win32: false, kitty: 0, modifyOtherKeys: 0, ...modes }),
      typed: () => ({ settled: true, write: true }),
      applicationCursor: () => false,
      isMac: false,
      macOptionIsMeta: () => false,
    }).escape();
    expect(esc({ win32: true, kitty: 5 })).toBe('\x1b[27u');
    expect(esc({ win32: true, modifyOtherKeys: 2 })).toBe('\x1b[27;1;27;1;0;1_\x1b[27;1;27;0;0;1_');
  });

  it('with the protocol popped, keys are records again', () => {
    let kitty = 5;
    const written: string[] = [];
    const keys = new PaneKeys({
      modes: () => ({ win32: true, kitty, modifyOtherKeys: 0 }),
      typed: (data) => { written.push(data); return { settled: true, write: true }; },
      applicationCursor: () => false,
      isMac: false,
      macOptionIsMeta: () => false,
    });
    const via = () => {};
    keys.handle(key('keydown', 'Enter', 'Enter', { shift: true }), via);
    keys.handle(key('keyup', 'Enter', 'Enter', { shift: true }), via);
    kitty = 0;
    keys.handle(key('keydown', 'Enter', 'Enter', { shift: true }), via);
    keys.handle(key('keyup', 'Enter', 'Enter', { shift: true }), via);
    expect(written).toEqual(['\x1b[13;2u', '\x1b[13;28;13;1;16;1_', '\x1b[13;28;13;0;16;1_']);
  });
});

describe("Termpaper's default key bindings (default-bindings.ts)", () => {
  it('Ctrl+Enter is Ctrl+J (LF) in every mode, keypad Enter too; with Shift it is not bound', () => {
    const modeList: Partial<KeyModesView>[] = [{}, { kitty: 1 }, { kitty: 5 }, { kitty: 31 }, { modifyOtherKeys: 1 }, { modifyOtherKeys: 2 }, { kitty: 5, modifyOtherKeys: 2 }];
    for (const modes of modeList) {
      const t = pane(modes, { claim: () => false });
      expect(t.press('Enter', 'Enter', { ctrl: true })).toMatchObject({ handled: true, released: false });
      expect(t.press('Enter', 'NumpadEnter', { ctrl: true }).handled).toBe(true);
      expect(t.written).toEqual(['\n', '\n']);
      expect(t.offered).toEqual([{ typed: '\n', key: 'Enter' }, { typed: '\n', key: 'Enter' }]);
    }
    expect(pane({}).press('Enter', 'Enter', { ctrl: true, shift: true }).handled).toBe(false);
    const kitty = pane({ kitty: 1 });
    kitty.press('Enter', 'Enter', { ctrl: true, shift: true });
    expect(kitty.written).toEqual(['\x1b[13;6u']);
  });

  it("on Windows it is Ctrl+Enter's own record, whose character is LF, in every mode", () => {
    for (const modes of [{ win32: true }, { win32: true, kitty: 5 }, { win32: true, modifyOtherKeys: 2 }]) {
      const t = pane(modes);
      t.press('Enter', 'Enter', { ctrl: true });
      expect(t.written).toEqual(['\x1b[13;28;10;1;8;1_', '\x1b[13;28;10;0;8;1_']);
    }
  });
});
