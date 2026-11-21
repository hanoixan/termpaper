// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { encodeWin32, ModifierSides, recordChars } from '../../src/keys/win32-input';
import { down, ev, up, type Mods } from './key-event';

/** A key as win32-input-mode encodes it, its sides noted first as the pane notes them. */
function encode(type: 'keydown' | 'keyup', key: string, code: string, mods: Mods = {}, sides = new ModifierSides()) {
  const e = ev(type, key, code, mods);
  sides.note(e);
  return encodeWin32(e, sides);
}

describe('win32-input-mode: a key as Windows Terminal sends it to ConPTY (CSI Vk;Sc;Uc;Kd;Cs;Rc _)', () => {
  it('gives Enter its modifiers: Ctrl+Enter is VK_RETURN with LEFT_CTRL_PRESSED and a line feed', () => {
    expect(encode('keydown', 'Enter', 'Enter')).toBe('\x1b[13;28;13;1;0;1_');
    expect(encode('keydown', 'Enter', 'Enter', { ctrl: true })).toBe('\x1b[13;28;10;1;8;1_');
    expect(encode('keydown', 'Enter', 'Enter', { shift: true })).toBe('\x1b[13;28;13;1;16;1_');
    expect(encode('keydown', 'Enter', 'Enter', { alt: true })).toBe('\x1b[13;28;13;1;2;1_');
    expect(encode('keyup', 'Enter', 'Enter', { ctrl: true })).toBe('\x1b[13;28;10;0;8;1_');
  });

  it("gives the characters Windows' US layout gives with Ctrl", () => {
    const ch = (key: string, code: string, mods: Mods) => recordChars(down(key, code, mods));
    expect(ch('a', 'KeyA', { ctrl: true })).toEqual([1]);
    expect(ch('K', 'KeyK', { ctrl: true, shift: true })).toEqual([11]);
    expect(ch('Backspace', 'Backspace', { ctrl: true })).toEqual([0x7f]);
    expect(ch('Backspace', 'Backspace', {})).toEqual([8]);
    expect(ch(' ', 'Space', { ctrl: true })).toEqual([0x20]);
    expect(ch('[', 'BracketLeft', { ctrl: true })).toEqual([0x1b]);
    expect(ch('\\', 'Backslash', { ctrl: true })).toEqual([0x1c]);
    expect(ch(']', 'BracketRight', { ctrl: true })).toEqual([0x1d]);
    expect(ch('^', 'Digit6', { ctrl: true, shift: true })).toEqual([0x1e]);
    expect(ch('_', 'Minus', { ctrl: true, shift: true })).toEqual([0x1f]);
    expect(ch('1', 'Digit1', { ctrl: true })).toEqual([0]);
    expect(ch('Tab', 'Tab', { ctrl: true })).toEqual([0]);
    expect(ch('ArrowUp', 'ArrowUp', {})).toEqual([0]);
    expect(ch('a', 'KeyA', { alt: true })).toEqual([0x61]);
    expect(ch('A', 'KeyA', { shift: true })).toEqual([0x41]);
    // Ctrl with a letter key on a layout whose letters are not Latin: its keyCode names the key.
    expect(ch('ф', 'KeyA', { ctrl: true })).toEqual([1]);
    // AltGr (Ctrl and Alt) types the layout's character.
    expect(ch('@', 'KeyQ', { ctrl: true, alt: true })).toEqual([0x40]);
    // A character outside the BMP: two records, as Windows sends it.
    expect(ch('😀', 'KeyA', {})).toEqual([0xd83d, 0xde00]);
  });

  it('says which side a modifier is on, and marks the enhanced keys', () => {
    const sides = new ModifierSides();
    expect(encode('keydown', 'Control', 'ControlRight', { ctrl: true }, sides)).toBe('\x1b[17;29;0;1;260;1_'); // RIGHT_CTRL | ENHANCED
    expect(encode('keydown', 'ArrowUp', 'ArrowUp', { ctrl: true }, sides)).toBe('\x1b[38;72;0;1;260;1_');
    expect(encode('keyup', 'Control', 'ControlRight', {}, sides)).toBe('\x1b[17;29;0;0;256;1_');
    // A Ctrl whose press was not seen is the left one.
    expect(encode('keydown', 'ArrowUp', 'ArrowUp', { ctrl: true })).toBe('\x1b[38;72;0;1;264;1_');
    // AltGr: Windows' LEFT_CTRL | RIGHT_ALT.
    const altGr = new ModifierSides();
    encode('keydown', 'Control', 'ControlLeft', { ctrl: true }, altGr);
    encode('keydown', 'AltGraph', 'AltRight', { ctrl: true, alt: true }, altGr);
    expect(encode('keydown', '@', 'KeyQ', { ctrl: true, alt: true }, altGr)).toBe('\x1b[81;16;64;1;9;1_');
  });

  it('gives the locks, the keypad its own virtual keys, and a repeat its own press', () => {
    expect(encode('keydown', '1', 'Numpad1', { locks: ['NumLock'] })).toBe('\x1b[97;79;49;1;32;1_');
    expect(encode('keydown', 'Enter', 'NumpadEnter')).toBe('\x1b[13;28;13;1;256;1_');
    expect(encode('keydown', 'a', 'KeyA', { locks: ['CapsLock'] })).toBe('\x1b[65;30;97;1;128;1_');
    expect(encode('keydown', 'a', 'KeyA', { repeat: true })).toBe('\x1b[65;30;97;1;0;1_');
  });

  it('encodes nothing for an input method\'s key (229) or a key with no virtual key', () => {
    expect(encodeWin32({ ...down('Process', 'KeyA'), keyCode: 229 }, new ModifierSides())).toBeNull();
    expect(encodeWin32({ ...down('Unidentified', ''), keyCode: 0 }, new ModifierSides())).toBeNull();
    expect(encodeWin32(up('a', 'KeyA'), new ModifierSides())).toBe('\x1b[65;30;97;0;0;1_');
  });
});
