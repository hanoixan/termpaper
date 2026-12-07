import { describe, it, expect, vi } from 'vitest';
import { ClipboardKeys, clipboardKeyOf, type ClipboardKeyState, type KeyPlatform } from '../../src/keys/clipboard-keys';
import { Bindings } from '../../src/keys/bindings';

const key = (k: string, code: string, mods: { ctrl?: boolean; shift?: boolean; alt?: boolean; meta?: boolean } = {}) => ({
  key: k, code, ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, metaKey: !!mods.meta,
});
const state = (platform: KeyPlatform, more: Partial<ClipboardKeyState> = {}): ClipboardKeyState => ({
  platform, hasSelection: false, ...more,
});

describe('the copy and paste keys on Windows and Linux', () => {
  for (const platform of ['windows', 'linux'] as const) {
    it(`${platform}: Ctrl+Shift+C and Ctrl+Insert copy, Ctrl+Shift+V pastes, selection or not; Shift+Insert is the program's`, () => {
      const s = state(platform);
      expect(clipboardKeyOf(key('C', 'KeyC', { ctrl: true, shift: true }), s)).toBe('copy');
      expect(clipboardKeyOf(key('V', 'KeyV', { ctrl: true, shift: true }), s)).toBe('paste');
      expect(clipboardKeyOf(key('Insert', 'Insert', { ctrl: true }), s)).toBe('copy');
      expect(clipboardKeyOf(key('Insert', 'Insert', { shift: true }), s)).toBeNull();
      // Insert alone, or with both, is the program's (ESC [2~ and its modified forms).
      expect(clipboardKeyOf(key('Insert', 'Insert'), s)).toBeNull();
      expect(clipboardKeyOf(key('Insert', 'Insert', { ctrl: true, shift: true }), s)).toBeNull();
    });

    it(`${platform}: Ctrl+C copies only with a selection; with none it is the program's`, () => {
      expect(clipboardKeyOf(key('c', 'KeyC', { ctrl: true }), state(platform, { hasSelection: true }))).toBe('copy');
      expect(clipboardKeyOf(key('c', 'KeyC', { ctrl: true }), state(platform))).toBeNull();
    });

    it(`${platform}: Alt, AltGr (Ctrl+Alt) and the Windows key make none of them`, () => {
      const s = state(platform, { hasSelection: true });
      expect(clipboardKeyOf(key('c', 'KeyC', { ctrl: true, alt: true }), s)).toBeNull();
      expect(clipboardKeyOf(key('V', 'KeyV', { ctrl: true, shift: true, alt: true }), s)).toBeNull();
      expect(clipboardKeyOf(key('v', 'KeyV', { meta: true }), s)).toBeNull();
      expect(clipboardKeyOf(key('Insert', 'Insert', { shift: true, alt: true }), s)).toBeNull();
    });
  }

  it('Ctrl+V pastes on Windows by default, and is the program\'s on Linux; Paste\'s list changes it on both', () => {
    const ctrlV = key('v', 'KeyV', { ctrl: true });
    expect(clipboardKeyOf(ctrlV, state('windows'))).toBe('paste');
    expect(clipboardKeyOf(ctrlV, state('linux'))).toBeNull();
    // With the defaults as the bindings say them, the same.
    expect(clipboardKeyOf(ctrlV, state('windows', { bindings: new Bindings({}, 'windows') }))).toBe('paste');
    expect(clipboardKeyOf(ctrlV, state('linux', { bindings: new Bindings({}, 'linux') }))).toBeNull();
    // Ctrl+V removed from Windows' Paste: the program's; added to Linux's: it pastes.
    const windows = new Bindings(new Bindings({}, 'windows').removed('paste', 'Ctrl+V'), 'windows');
    expect(clipboardKeyOf(ctrlV, state('windows', { bindings: windows }))).toBeNull();
    expect(clipboardKeyOf(key('V', 'KeyV', { ctrl: true, shift: true }), state('windows', { bindings: windows }))).toBe('paste');
    const linux = new Bindings(new Bindings({}, 'linux').added('paste', 'Ctrl+V'), 'linux');
    expect(clipboardKeyOf(ctrlV, state('linux', { bindings: linux }))).toBe('paste');
  });

  it('Copy\'s Ctrl+C copies only with a selection, as a default or in the user\'s list; removed, it is always the program\'s', () => {
    const ctrlC = key('c', 'KeyC', { ctrl: true });
    const kept = new Bindings(new Bindings({}, 'windows').removed('copy', 'Ctrl+Insert'), 'windows');
    expect(kept.changed('copy')).toBe(true);
    expect(clipboardKeyOf(ctrlC, state('windows', { bindings: kept, hasSelection: true }))).toBe('copy');
    expect(clipboardKeyOf(ctrlC, state('windows', { bindings: kept, hasSelection: false }))).toBeNull();
    const gone = new Bindings(new Bindings({}, 'linux').removed('copy', 'Ctrl+C'), 'linux');
    expect(clipboardKeyOf(ctrlC, state('linux', { bindings: gone, hasSelection: true }))).toBeNull();
    expect(clipboardKeyOf(key('C', 'KeyC', { ctrl: true, shift: true }), state('linux', { bindings: gone }))).toBe('copy');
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
      const s = state(platform, { noPaste: true, hasSelection: true });
      expect(clipboardKeyOf(platform === 'mac' ? key('v', 'KeyV', { meta: true }) : key('V', 'KeyV', { ctrl: true, shift: true }), s)).toBeNull();
      expect(clipboardKeyOf(platform === 'mac' ? key('c', 'KeyC', { meta: true }) : key('C', 'KeyC', { ctrl: true, shift: true }), s)).toBe('copy');
    }
  });
});

describe('the copy and paste keys on the Mac', () => {
  it('Cmd+C copies, Cmd+V and Ctrl+Shift+V paste, Cmd+A selects all, selection or not', () => {
    const s = state('mac');
    expect(clipboardKeyOf(key('c', 'KeyC', { meta: true }), s)).toBe('copy');
    expect(clipboardKeyOf(key('v', 'KeyV', { meta: true }), s)).toBe('paste');
    expect(clipboardKeyOf(key('V', 'KeyV', { ctrl: true, shift: true }), s)).toBe('paste');
    expect(clipboardKeyOf(key('V', 'KeyV', { ctrl: true, shift: true }), state('mac', { bindings: new Bindings({}, 'mac') }))).toBe('paste');
    expect(clipboardKeyOf(key('a', 'KeyA', { meta: true }), s)).toBe('selectAll');
  });

  it('Ctrl+C and Ctrl+V are the program\'s: no copy-if-selected rule', () => {
    const s = state('mac', { hasSelection: true });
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
    keys.handle(event('keydown', 'Insert', 'Insert', { ctrl: true }));
    keys.clear();
    expect(keys.handle(event('keyup', 'Insert', 'Insert'))).toBe(false);
  });
});
