// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { encodeKitty, LEGACY, type KittyOptions } from '../../src/keys/kitty';
import { ev, type Mods } from './key-event';

const LINUX: KittyOptions = { isMac: false, macOptionIsMeta: false };
const MAC: KittyOptions = { isMac: true, macOptionIsMeta: false };

const press = (flags: number, key: string, code: string, mods: Mods = {}, options = LINUX) =>
  encodeKitty(ev('keydown', key, code, mods), mods.repeat ? 'repeat' : 'press', flags, options);
const release = (flags: number, key: string, code: string, mods: Mods = {}, options = LINUX) =>
  encodeKitty(ev('keyup', key, code, mods), 'release', flags, options);

describe('the kitty keyboard protocol: disambiguate (flag 1)', () => {
  it('sends Enter, Tab and Backspace with a modifier as CSI u, and as before without one', () => {
    expect(press(1, 'Enter', 'Enter', { ctrl: true })).toBe('\x1b[13;5u');
    expect(press(1, 'Enter', 'Enter', { shift: true })).toBe('\x1b[13;2u');
    expect(press(1, 'Enter', 'Enter', { alt: true })).toBe('\x1b[13;3u');
    expect(press(1, 'Enter', 'Enter', { ctrl: true, shift: true })).toBe('\x1b[13;6u');
    expect(press(1, 'Tab', 'Tab', { shift: true })).toBe('\x1b[9;2u');
    expect(press(1, 'Backspace', 'Backspace', { ctrl: true })).toBe('\x1b[127;5u');
    expect(press(1, 'Enter', 'Enter')).toBe(LEGACY);
    expect(press(1, 'Tab', 'Tab')).toBe(LEGACY);
    expect(press(1, 'Backspace', 'Backspace')).toBe(LEGACY);
  });

  it('sends Escape as CSI 27 u, and Ctrl, Alt and Super keys by their unshifted code', () => {
    expect(press(1, 'Escape', 'Escape')).toBe('\x1b[27u');
    expect(press(1, 'Escape', 'Escape', { shift: true })).toBe('\x1b[27;2u');
    expect(press(1, 'a', 'KeyA', { ctrl: true })).toBe('\x1b[97;5u');
    expect(press(1, 'K', 'KeyK', { ctrl: true, shift: true })).toBe('\x1b[107;6u');
    expect(press(1, '!', 'Digit1', { ctrl: true, shift: true })).toBe('\x1b[49;6u');
    expect(press(1, '1', 'Digit1', { ctrl: true })).toBe('\x1b[49;5u');
    expect(press(1, ' ', 'Space', { ctrl: true })).toBe('\x1b[32;5u');
    expect(press(1, 'x', 'KeyX', { alt: true })).toBe('\x1b[120;3u');
    expect(press(1, 'x', 'KeyX', { meta: true })).toBe('\x1b[120;9u');
    expect(press(1, '[', 'BracketLeft', { alt: true })).toBe('\x1b[91;3u');
  });

  it('leaves text as text: plain, with Shift, and Caps Lock\'s capitals', () => {
    expect(press(1, 'a', 'KeyA')).toBe(LEGACY);
    expect(press(1, 'A', 'KeyA', { shift: true })).toBe(LEGACY);
    expect(press(1, ' ', 'Space', { shift: true })).toBe(LEGACY);
    expect(press(1, 'A', 'KeyA', { locks: ['CapsLock'] })).toBe(LEGACY);
    expect(press(1, 'é', 'KeyE')).toBe(LEGACY);
  });

  it('keeps the legacy forms of the cursor and function keys, with their modifiers', () => {
    expect(press(1, 'ArrowUp', 'ArrowUp')).toBe(LEGACY);
    expect(press(1, 'ArrowUp', 'ArrowUp', { ctrl: true })).toBe('\x1b[1;5A');
    expect(press(1, 'Delete', 'Delete', { shift: true })).toBe('\x1b[3;2~');
    expect(press(1, 'F1', 'F1', { ctrl: true })).toBe('\x1b[1;5P');
    expect(press(1, 'F3', 'F3', { alt: true })).toBe('\x1b[13;3~');
    expect(press(1, 'F13', '', {})).toBe(LEGACY);
    expect(press(1, 'F13', '', { ctrl: true })).toBe('\x1b[57376;5u');
  });

  it('sends the keypad\'s keys that type no text as their own keys, and its text keys as text', () => {
    expect(press(1, 'Home', 'Numpad7')).toBe('\x1b[57423u');
    expect(press(1, 'Clear', 'Numpad5')).toBe('\x1b[57427u');
    expect(press(1, '7', 'Numpad7', { locks: ['NumLock'] })).toBe(LEGACY);
    expect(press(1, '7', 'Numpad7', { ctrl: true, locks: ['NumLock'] })).toBe('\x1b[57406;5u');
    expect(press(1, 'Enter', 'NumpadEnter')).toBe(LEGACY);
    expect(press(1, 'Enter', 'NumpadEnter', { shift: true })).toBe('\x1b[57414;2u');
  });

  it('reports no modifier key and no release, and leaves the lock modifiers out', () => {
    expect(press(1, 'Control', 'ControlLeft', { ctrl: true })).toBe(LEGACY);
    expect(press(1, 'CapsLock', 'CapsLock')).toBe(LEGACY);
    expect(release(1, 'Enter', 'Enter', { ctrl: true })).toBe('');
    expect(press(1, 'Enter', 'Enter', { ctrl: true, locks: ['NumLock', 'CapsLock'] })).toBe('\x1b[13;5u');
  });

  it("leaves Cmd's keys on macOS to the app, and Option's text to Option", () => {
    expect(press(1, 'v', 'KeyV', { meta: true }, MAC)).toBe(LEGACY);
    expect(press(1, 'å', 'KeyA', { alt: true }, MAC)).toBe(LEGACY);
    expect(press(1, 'å', 'KeyA', { alt: true, ctrl: true }, MAC)).toBe('\x1b[229;7u');
    expect(press(1, 'Enter', 'Enter', { alt: true }, MAC)).toBe('\x1b[13;3u');
  });
});

describe('the kitty keyboard protocol: the other flags', () => {
  it('report event types (2): repeats and releases of keys sent as escape codes', () => {
    expect(press(3, 'Enter', 'Enter', { ctrl: true, repeat: true })).toBe('\x1b[13;5:2u');
    expect(release(3, 'Escape', 'Escape', { ctrl: true })).toBe('\x1b[27;5:3u');
    // Enter, Tab and Backspace have none without flag 8, modified too (the spec: `reset` can still be typed).
    expect(release(3, 'Enter', 'Enter', { ctrl: true })).toBe('');
    expect(release(11, 'Enter', 'Enter', { ctrl: true })).toBe('\x1b[13;5:3u');
    expect(release(3, 'ArrowUp', 'ArrowUp')).toBe('\x1b[1;1:3A');
    expect(press(3, 'ArrowUp', 'ArrowUp', { repeat: true })).toBe('\x1b[1;1:2A');
    expect(release(3, 'Escape', 'Escape')).toBe('\x1b[27;1:3u');
    // Text, and Enter, Tab and Backspace, have no releases without flag 8.
    expect(release(3, 'a', 'KeyA')).toBe('');
    expect(release(3, 'Enter', 'Enter')).toBe('');
    expect(press(3, 'a', 'KeyA', { repeat: true })).toBe(LEGACY);
  });

  it('report alternate keys (4): the shifted key after the code', () => {
    expect(press(5, 'A', 'KeyA', { ctrl: true, shift: true })).toBe('\x1b[97:65;6u');
    expect(press(5, '!', 'Digit1', { ctrl: true, shift: true })).toBe('\x1b[49:33;6u');
    expect(press(5, 'a', 'KeyA', { ctrl: true })).toBe('\x1b[97;5u');
  });

  it('report all keys as escape codes (8): text, Enter and the modifier keys too, with the locks', () => {
    expect(press(8, 'a', 'KeyA')).toBe('\x1b[97u');
    expect(press(8, 'A', 'KeyA', { shift: true })).toBe('\x1b[97;2u');
    expect(press(8, 'Enter', 'Enter')).toBe('\x1b[13u');
    expect(press(8, 'ArrowUp', 'ArrowUp')).toBe('\x1b[A');
    expect(press(8, 'Shift', 'ShiftLeft', { shift: true })).toBe('\x1b[57441;2u');
    expect(press(8, 'Control', 'ControlRight', { ctrl: true })).toBe('\x1b[57448;5u');
    expect(press(8, 'a', 'KeyA', { locks: ['NumLock'] })).toBe('\x1b[97;129u');
    expect(release(11, 'a', 'KeyA')).toBe('\x1b[97;1:3u');
    expect(release(11, 'Shift', 'ShiftLeft')).toBe('\x1b[57441;1:3u');
    expect(press(8, 'Enter', 'NumpadEnter')).toBe('\x1b[57414u');
  });

  it('report associated text (16, with 8): the text as code points', () => {
    expect(press(24, 'a', 'KeyA')).toBe('\x1b[97;1;97u');
    expect(press(24, 'A', 'KeyA', { shift: true })).toBe('\x1b[97;2;65u');
    expect(press(24, 'a', 'KeyA', { ctrl: true })).toBe('\x1b[97;5u');
    expect(release(26, 'a', 'KeyA')).toBe('\x1b[97;1:3u');
  });
});

describe('the kitty keyboard protocol: the base layout key (flag 4)', () => {
  it("adds the US layout's key where the layout's own differs, so Ctrl+C is Ctrl+C on any layout", () => {
    expect(press(5, 'с', 'KeyC', { ctrl: true })).toBe('\x1b[1089::99;5u');
    expect(press(5, 'С', 'KeyC', { ctrl: true, shift: true })).toBe('\x1b[1089:1057:99;6u');
    expect(press(1, 'с', 'KeyC', { ctrl: true })).toBe('\x1b[1089;5u');
    expect(press(5, 'c', 'KeyC', { ctrl: true })).toBe('\x1b[99;5u');
  });
});
