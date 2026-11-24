import { describe, it, expect, vi } from 'vitest';
import { ClipboardKeys, clipboardKeyOf, ctrlVPastesByDefault, ctrlVPastesSetting, type ClipboardKeyState, type KeyPlatform } from '../../src/keys/clipboard-keys';

const key = (k: string, code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } = {}) => ({
  key: k, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, metaKey: !!mods.meta,
});
const state = (platform: KeyPlatform, more: Partial<ClipboardKeyState> = {}): ClipboardKeyState => ({
  platform, ctrlVPastes: ctrlVPastesByDefault(platform), hasSelection: false, ...more,
});

describe('the copy and paste keys on Windows and Linux', () => {
  for (const platform of ['windows', 'linux'] as const) {
    it(`${platform}: Ctrl+Shift+C and Ctrl+Insert copy, Ctrl+Shift+V and Shift+Insert paste, selection or not`, () => {
      const s = state(platform);
      expect(clipboardKeyOf(key('C', 'KeyC', { ctrl: true, shift: true }), s)).toBe('copy');
      expect(clipboardKeyOf(key('V', 'KeyV', { ctrl: true, shift: true }), s)).toBe('paste');
      expect(clipboardKeyOf(key('Insert', 'Insert', { ctrl: true }), s)).toBe('copy');
      expect(clipboardKeyOf(key('Insert', 'Insert', { shift: true }), s)).toBe('paste');
      // Insert alone, or with both, is the program's (ESC [2~ and its modified forms).
      expect(clipboardKeyOf(key('Insert', 'Insert'), s)).toBeNull();
      expect(clipboardKeyOf(key('Insert', 'Insert', { ctrl: true, shift: true }), s)).toBeNull();
    });

    it(`${platform}: Ctrl+C copies only with a selection; with none it is the program's`, () => {
      expect(clipboardKeyOf(key('c', 'KeyC', { ctrl: true }), state(platform, { hasSelection: true }))).toBe('copy');
      expect(clipboardKeyOf(key('c', 'KeyC', { ctrl: true }), state(platform))).toBeNull();
    });

    it(`${platform}: Alt, AltGr (Ctrl+Alt) and the Windows key make none of them`, () => {
      const s = state(platform, { hasSelection: true, ctrlVPastes: true });
      expect(clipboardKeyOf(key('c', 'KeyC', { ctrl: true, alt: true }), s)).toBeNull();
      expect(clipboardKeyOf(key('V', 'KeyV', { ctrl: true, shift: true, alt: true }), s)).toBeNull();
      expect(clipboardKeyOf(key('v', 'KeyV', { meta: true }), s)).toBeNull();
      expect(clipboardKeyOf(key('Insert', 'Insert', { shift: true, alt: true }), s)).toBeNull();
    });
  }

  it('Ctrl+V pastes on Windows by default, and is the program\'s on Linux; the setting changes it on both', () => {
    expect(ctrlVPastesByDefault('windows')).toBe(true);
    expect(ctrlVPastesByDefault('linux')).toBe(false);
    expect(ctrlVPastesSetting(undefined, 'windows')).toBe(true);
    expect(ctrlVPastesSetting(undefined, 'linux')).toBe(false);
    expect(ctrlVPastesSetting(false, 'windows')).toBe(false);
    expect(ctrlVPastesSetting(true, 'linux')).toBe(true);
    const ctrlV = key('v', 'KeyV', { ctrl: true });
    expect(clipboardKeyOf(ctrlV, state('windows'))).toBe('paste');
    expect(clipboardKeyOf(ctrlV, state('linux'))).toBeNull();
    expect(clipboardKeyOf(ctrlV, state('windows', { ctrlVPastes: false }))).toBeNull();
    expect(clipboardKeyOf(ctrlV, state('linux', { ctrlVPastes: true }))).toBe('paste');
  });

  it('takes the letter by its place on a layout whose letters are not Latin, and by its key on one that moves them', () => {
    // Russian: the C key types с.
    expect(clipboardKeyOf(key('С', 'KeyC', { ctrl: true, shift: true }), state('linux'))).toBe('copy');
    expect(clipboardKeyOf(key('м', 'KeyV', { ctrl: true, shift: true }), state('linux'))).toBe('paste');
    // Dvorak: the key at QWERTY's C types j, which is no copy; the one that types c is.
    expect(clipboardKeyOf(key('J', 'KeyC', { ctrl: true, shift: true }), state('linux'))).toBeNull();
    expect(clipboardKeyOf(key('C', 'KeyI', { ctrl: true, shift: true }), state('linux'))).toBe('copy');
  });
});

describe('noPaste (selection cursor mode)', () => {
  it('keeps the paste keys from acting, and the copy keys not', () => {
    for (const platform of ['windows', 'linux', 'mac'] as const) {
      const s = state(platform, { noPaste: true, hasSelection: true, ctrlVPastes: true });
      expect(clipboardKeyOf(platform === 'mac' ? key('v', 'KeyV', { meta: true }) : key('V', 'KeyV', { ctrl: true, shift: true }), s)).toBeNull();
      expect(clipboardKeyOf(platform === 'mac' ? key('c', 'KeyC', { meta: true }) : key('C', 'KeyC', { ctrl: true, shift: true }), s)).toBe('copy');
    }
  });
});

describe('the copy and paste keys on the Mac', () => {
  it('Cmd+C copies, Cmd+V pastes, Cmd+A selects all, selection or not', () => {
    const s = state('mac');
    expect(clipboardKeyOf(key('c', 'KeyC', { meta: true }), s)).toBe('copy');
    expect(clipboardKeyOf(key('v', 'KeyV', { meta: true }), s)).toBe('paste');
    expect(clipboardKeyOf(key('a', 'KeyA', { meta: true }), s)).toBe('selectAll');
  });

  it('Ctrl+C and Ctrl+V are always the program\'s: no copy-if-selected rule, whatever the setting', () => {
    const s = state('mac', { hasSelection: true, ctrlVPastes: true });
    expect(clipboardKeyOf(key('c', 'KeyC', { ctrl: true }), s)).toBeNull();
    expect(clipboardKeyOf(key('v', 'KeyV', { ctrl: true }), s)).toBeNull();
    expect(clipboardKeyOf(key('C', 'KeyC', { ctrl: true, shift: true }), s)).toBeNull();
    expect(clipboardKeyOf(key('Insert', 'Insert', { shift: true }), s)).toBeNull();
    // Cmd with Shift, Option or Ctrl is something else.
    expect(clipboardKeyOf(key('v', 'KeyV', { meta: true, shift: true }), s)).toBeNull();
    expect(clipboardKeyOf(key('c', 'KeyC', { meta: true, alt: true }), s)).toBeNull();
    expect(clipboardKeyOf(key('c', 'KeyC', { meta: true, ctrl: true }), s)).toBeNull();
  });
});

describe('ClipboardKeys', () => {
  const event = (type: 'keydown' | 'keyup', k: string, code: string, mods: { ctrl?: boolean; shift?: boolean; repeat?: boolean } = {}) =>
    new KeyboardEvent(type, { key: k, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, repeat: !!mods.repeat, cancelable: true });

  it('takes a press and its release, acting once for the press and none of its repeats', () => {
    const act = vi.fn();
    const keys = new ClipboardKeys(() => state('linux'), act);
    const press = event('keydown', 'V', 'KeyV', { ctrl: true, shift: true });
    expect(keys.handle(press)).toBe(true);
    expect(press.defaultPrevented).toBe(true);
    const repeat = event('keydown', 'V', 'KeyV', { ctrl: true, shift: true, repeat: true });
    expect(keys.handle(repeat)).toBe(true);
    expect(repeat.defaultPrevented).toBe(true);
    // A repeat after Ctrl was let go is still the taken press's.
    expect(keys.handle(event('keydown', 'v', 'KeyV', { repeat: true }))).toBe(true);
    expect(keys.handle(event('keyup', 'v', 'KeyV'))).toBe(true);
    expect(act).toHaveBeenCalledTimes(1);
    expect(act.mock.calls[0]![0]).toBe('paste');
    // The next release of V is the program's.
    expect(keys.handle(event('keyup', 'v', 'KeyV'))).toBe(false);
  });

  it('tells `taken` of every keydown it takes, repeats included, and of no other key', () => {
    const taken = vi.fn();
    const keys = new ClipboardKeys(() => state('linux'), () => {}, taken);
    keys.handle(event('keydown', 'V', 'KeyV', { ctrl: true, shift: true }));
    keys.handle(event('keydown', 'V', 'KeyV', { ctrl: true, shift: true, repeat: true }));
    keys.handle(event('keydown', 'V', 'KeyV', { ctrl: true, shift: true, repeat: true }));
    keys.handle(event('keyup', 'V', 'KeyV'));
    keys.handle(event('keydown', 'x', 'KeyX'));
    expect(taken).toHaveBeenCalledTimes(3);
  });

  it('leaves a key that is none of them, press and release, to go on', () => {
    const act = vi.fn();
    const keys = new ClipboardKeys(() => state('linux'), act);
    const press = event('keydown', 'c', 'KeyC', { ctrl: true });
    expect(keys.handle(press)).toBe(false);
    expect(press.defaultPrevented).toBe(false);
    expect(keys.handle(event('keyup', 'c', 'KeyC', { ctrl: true }))).toBe(false);
    expect(act).not.toHaveBeenCalled();
  });

  it('forgets its presses when the pane loses the keyboard: their releases went elsewhere', () => {
    const keys = new ClipboardKeys(() => state('linux'), () => {});
    keys.handle(event('keydown', 'Insert', 'Insert', { shift: true }));
    keys.clear();
    expect(keys.handle(event('keyup', 'Insert', 'Insert'))).toBe(false);
  });
});
