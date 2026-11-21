import type { KeyLike } from '../../src/keys/win32-input';

/** Physical keys' keyCodes (the Windows virtual keys Chromium gives), for the keys the tests press. */
const KEY_CODES: Record<string, number> = {
  Enter: 13, NumpadEnter: 13, Tab: 9, Backspace: 8, Escape: 27, Space: 32, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37,
  ArrowRight: 39, Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45, Delete: 46, F1: 112, F3: 114, F5: 116,
  ShiftLeft: 16, ShiftRight: 16, ControlLeft: 17, ControlRight: 17, AltLeft: 18, AltRight: 18, MetaLeft: 91,
  CapsLock: 20, Minus: 189, Equal: 187, BracketLeft: 219, BracketRight: 221, Backslash: 220, Semicolon: 186,
  Quote: 222, Comma: 188, Period: 190, Slash: 191, Backquote: 192, Numpad0: 96, Numpad1: 97, Numpad7: 103,
  NumpadAdd: 107, NumpadDecimal: 110,
};

export interface Mods {
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
  meta?: boolean;
  repeat?: boolean;
  locks?: string[];
}

/** A key event as the browser makes one: `key` its value, `code` the physical key. */
export function ev(type: 'keydown' | 'keyup', key: string, code: string, mods: Mods = {}): KeyLike {
  const keyCode = KEY_CODES[code] ?? (/^Key[A-Z]$/.test(code) ? code.charCodeAt(3) : /^Digit\d$/.test(code) ? code.charCodeAt(5) : 0);
  return {
    type, key, code, keyCode,
    ctrlKey: !!mods.ctrl, shiftKey: !!mods.shift, altKey: !!mods.alt, metaKey: !!mods.meta, repeat: !!mods.repeat,
    getModifierState: (k: string) => (mods.locks ?? []).includes(k),
  };
}

export const down = (key: string, code: string, mods: Mods = {}) => ev('keydown', key, code, mods);
export const up = (key: string, code: string, mods: Mods = {}) => ev('keyup', key, code, mods);
