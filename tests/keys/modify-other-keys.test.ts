// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LEGACY, type KittyOptions } from '../../src/keys/kitty';
import { encodeModifyOtherKeys } from '../../src/keys/modify-other-keys';
import { PaneKeys } from '../../src/keys/pane-keys';
import { down, type Mods } from './key-event';

const LINUX: KittyOptions = { isMac: false, macOptionIsMeta: false };
const xterm = new PaneKeys({
  modes: () => ({ win32: false, kitty: 0, modifyOtherKeys: 0 }),
  typed: () => ({ settled: true, write: true }),
  applicationCursor: () => false,
  isMac: false,
  macOptionIsMeta: () => false,
});
const legacy = (e: Parameters<PaneKeys['legacy']>[0]) => xterm.legacy(e);
const mok = (mode: number, key: string, code: string, mods: Mods = {}, options = LINUX) =>
  encodeModifyOtherKeys(down(key, code, mods), mode, options, legacy);

describe('modifyOtherKeys', () => {
  it('2: every key with Ctrl, Alt or Meta as CSI 27 ; mods ; code ~', () => {
    expect(mok(2, 'Enter', 'Enter', { ctrl: true })).toBe('\x1b[27;5;13~');
    expect(mok(2, 'Enter', 'Enter', { shift: true })).toBe('\x1b[27;2;13~');
    expect(mok(2, 'a', 'KeyA', { ctrl: true })).toBe('\x1b[27;5;97~');
    expect(mok(2, 'A', 'KeyA', { ctrl: true, shift: true })).toBe('\x1b[27;6;65~');
    expect(mok(2, 'a', 'KeyA', { alt: true })).toBe('\x1b[27;3;97~');
    expect(mok(2, 'Tab', 'Tab', { ctrl: true })).toBe('\x1b[27;5;9~');
    expect(mok(2, 'Backspace', 'Backspace', { alt: true })).toBe('\x1b[27;3;127~');
    expect(mok(2, 'Escape', 'Escape', { shift: true })).toBe('\x1b[27;2;27~');
  });

  it('leaves text, Shift with text (a space too), Shift+Tab and the cursor keys as before', () => {
    expect(mok(2, 'a', 'KeyA')).toBe(LEGACY);
    expect(mok(2, 'A', 'KeyA', { shift: true })).toBe(LEGACY);
    expect(mok(2, ' ', 'Space', { shift: true })).toBe(LEGACY);
    expect(mok(2, 'Tab', 'Tab', { shift: true })).toBe(LEGACY);
    expect(mok(2, 'ArrowUp', 'ArrowUp', { ctrl: true })).toBe(LEGACY);
    expect(mok(2, 'Enter', 'Enter')).toBe(LEGACY);
    expect(mok(0, 'Enter', 'Enter', { ctrl: true })).toBe(LEGACY);
    expect(mok(2, 'v', 'KeyV', { meta: true }, { isMac: true, macOptionIsMeta: false })).toBe(LEGACY);
  });

  it('1: only the keys whose legacy bytes lose the modifier', () => {
    expect(mok(1, 'Enter', 'Enter', { ctrl: true })).toBe('\x1b[27;5;13~');
    expect(mok(1, 'Enter', 'Enter', { shift: true })).toBe('\x1b[27;2;13~');
    expect(mok(1, 'Tab', 'Tab', { ctrl: true })).toBe('\x1b[27;5;9~');
    expect(mok(1, '1', 'Digit1', { ctrl: true })).toBe('\x1b[27;5;49~');
    expect(mok(1, 'a', 'KeyA', { ctrl: true })).toBe(LEGACY); // 0x01
    expect(mok(1, 'a', 'KeyA', { alt: true })).toBe(LEGACY); // ESC a
    expect(mok(1, ' ', 'Space', { ctrl: true })).toBe(LEGACY); // NUL
    expect(mok(1, 'Backspace', 'Backspace', { ctrl: true })).toBe(LEGACY); // BS
  });
});
