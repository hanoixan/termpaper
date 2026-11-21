/**
 * The kitty keyboard protocol's key encoding (https://sw.kovidgoyal.net/kitty/keyboard-protocol/), for the
 * flags a program pushed (modes.ts keeps them):
 *
 * | Flag | Name | What changes |
 * |---|---|---|
 * | 1 | disambiguate | Escape, and any key with Ctrl, Alt or Super, as `CSI code ; mods u` (keys with a legacy `CSI 1 ; mods X` or `CSI n ; mods ~` form keep it); Enter, Tab and Backspace with a modifier too, unmodified they stay CR, HT and DEL; the keypad's keys that type no text (NumLock off) |
 * | 2 | report event types | repeats (`:2`) and releases (`:3`) after the modifiers, for keys sent as escape codes (not Enter, Tab and Backspace: theirs need flag 8, so `reset` can still be typed) |
 * | 4 | report alternate keys | the shifted key and the base layout's (the US layout's, by physical key) after the code (`code:shifted:base`), each where it differs |
 * | 8 | report all keys as escape codes | every key, text and Enter, Tab and Backspace too, and the modifier keys themselves; the lock modifiers |
 * | 16 | report associated text | (with 8) the text a key types, as code points after the modifiers |
 *
 * Any flag at all turns disambiguation on. The terminal's own choices, where the spec says otherwise:
 * - the keypad's keys that type text (digits, operators, with NumLock on) stay text under flag 1 without a
 *   modifier, and the keypad's Enter stays CR, unless flag 8: they type what the main keys do, for a shell
 *   left in the mode by a program that crashed;
 * - Caps Lock and Num Lock show in the modifiers only with flag 8 (the spec leaves them out only for keys that
 *   type text), so a program that knows only Shift, Alt, Ctrl and Super still reads Ctrl+Enter as such with
 *   Num Lock on;
 * - the flags a program left on go when the shell has the keyboard again, and the alternate screen's stack
 *   starts afresh when it is entered (modes.ts).
 *
 * The result is the bytes to send, `''` for nothing (a release the flags do not report), or `legacy` for the
 * key's legacy encoding, as xterm makes it (text is typed as it always was, through xterm, which keeps input
 * methods and dead keys working).
 */
import type { KeyLike } from './win32-input';

export const LEGACY = 'legacy' as const;
export type KittyResult = string | typeof LEGACY;

export interface KittyOptions {
  /** macOS: Option types text (macOptionIsMeta off): Option with a text key is that text, not Alt. Cmd is the app's. */
  readonly isMac: boolean;
  readonly macOptionIsMeta: boolean;
}

const SHIFT = 1;
const ALT = 2;
const CTRL = 4;
const SUPER = 8;
const CAPS_LOCK = 64;
const NUM_LOCK = 128;

/** Functional keys by the DOM's key name: [number, final]. */
const FUNCTIONAL: Readonly<Record<string, readonly [number, string]>> = {
  Escape: [27, 'u'], Enter: [13, 'u'], Tab: [9, 'u'], Backspace: [127, 'u'],
  Insert: [2, '~'], Delete: [3, '~'], ArrowLeft: [1, 'D'], ArrowRight: [1, 'C'], ArrowUp: [1, 'A'], ArrowDown: [1, 'B'],
  PageUp: [5, '~'], PageDown: [6, '~'], Home: [1, 'H'], End: [1, 'F'],
  F1: [1, 'P'], F2: [1, 'Q'], F3: [13, '~'], F4: [1, 'S'], F5: [15, '~'], F6: [17, '~'], F7: [18, '~'], F8: [19, '~'],
  F9: [20, '~'], F10: [21, '~'], F11: [23, '~'], F12: [24, '~'],
  CapsLock: [57358, 'u'], ScrollLock: [57359, 'u'], NumLock: [57360, 'u'], PrintScreen: [57361, 'u'], Pause: [57362, 'u'],
  ContextMenu: [57363, 'u'], AltGraph: [57453, 'u'],
};

/** The modifier keys by physical key (their own events are reported with flag 8 only). */
const MODIFIER: Readonly<Record<string, number>> = {
  ShiftLeft: 57441, ControlLeft: 57442, AltLeft: 57443, MetaLeft: 57444,
  ShiftRight: 57447, ControlRight: 57448, AltRight: 57449, MetaRight: 57450,
};

/** The keypad's keys that type text (NumLock on), by physical key. */
const KEYPAD_TEXT: Readonly<Record<string, number>> = {
  Numpad0: 57399, Numpad1: 57400, Numpad2: 57401, Numpad3: 57402, Numpad4: 57403, Numpad5: 57404, Numpad6: 57405,
  Numpad7: 57406, Numpad8: 57407, Numpad9: 57408, NumpadDecimal: 57409, NumpadDivide: 57410, NumpadMultiply: 57411,
  NumpadSubtract: 57412, NumpadAdd: 57413, NumpadEqual: 57415, NumpadComma: 57416,
};

/** The keypad's keys with NumLock off, by the key they then are. */
const KEYPAD_NAV: Readonly<Record<string, number>> = {
  ArrowLeft: 57417, ArrowRight: 57418, ArrowUp: 57419, ArrowDown: 57420, PageUp: 57421, PageDown: 57422,
  Home: 57423, End: 57424, Insert: 57425, Delete: 57426, Clear: 57427,
};

/** The unshifted key of a shifted one, by physical key (the US layout): the code a shifted key is reported by. */
const UNSHIFTED: Readonly<Record<string, string>> = {
  Digit1: '1', Digit2: '2', Digit3: '3', Digit4: '4', Digit5: '5', Digit6: '6', Digit7: '7', Digit8: '8', Digit9: '9',
  Digit0: '0', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Backslash: '\\', Semicolon: ';', Quote: "'",
  Backquote: '`', Comma: ',', Period: '.', Slash: '/',
};

/** The US layout's unshifted key for a physical key: letters, digits and punctuation. */
function baseLayoutKey(code: string): string | undefined {
  if (/^Key[A-Z]$/.test(code)) return code.charAt(3).toLowerCase();
  return UNSHIFTED[code];
}

const single = (key: string) => [...key].length === 1;
const cp = (s: string) => s.codePointAt(0)!;

/** kitty's modifier bits for `e` (without 1 added). */
function modifierBits(e: KeyLike, options: KittyOptions, locks: boolean): number {
  let bits = 0;
  if (e.shiftKey) bits |= SHIFT;
  if (e.altKey) bits |= ALT;
  if (e.ctrlKey) bits |= CTRL;
  if (e.metaKey && !options.isMac) bits |= SUPER;
  if (locks) {
    if (e.getModifierState?.('CapsLock')) bits |= CAPS_LOCK;
    if (e.getModifierState?.('NumLock')) bits |= NUM_LOCK;
  }
  return bits;
}

/** `CSI number ; mods[:event] [; text] final`, the parts left out where they are the defaults. */
function csi(number: number | string, final: string, mods: number, event: number, text: string): string {
  const head = number === 1 && final !== 'u' && final !== '~' ? '' : String(number);
  let tail = '';
  if (text) tail = `;${mods + 1}${event > 1 ? `:${event}` : ''};${text}`;
  else if (mods || event > 1) tail = `;${mods + 1}${event > 1 ? `:${event}` : ''}`;
  if (!tail && !head) return `\x1b[${final}`;
  return `\x1b[${head || '1'}${tail}${final}`;
}

/**
 * `e` under the kitty `flags` (non-zero). `kind` is a press, a repeat (a keydown with `repeat`) or a release.
 */
export function encodeKitty(e: KeyLike, kind: 'press' | 'repeat' | 'release', flags: number, options: KittyOptions): KittyResult {
  const types = (flags & 2) !== 0;
  const alternates = (flags & 4) !== 0;
  const all = (flags & 8) !== 0;
  const withText = all && (flags & 16) !== 0;
  const release = kind === 'release';
  if (release && !types) return '';
  const event = !types || kind === 'press' ? 1 : kind === 'repeat' ? 2 : 3;
  // The app's own (Cmd on macOS): as before, whatever the flags.
  if (options.isMac && e.metaKey) return release ? '' : LEGACY;
  // Option typing text on macOS: text, not Alt.
  const optionText = options.isMac && !options.macOptionIsMeta && e.altKey && !e.ctrlKey && single(e.key);
  const mods = modifierBits(e, options, all) & ~(optionText ? ALT : 0);
  const chord = (mods & (ALT | CTRL | SUPER)) !== 0;
  // What a release is, where the press was legacy: no release.
  const legacy = (): KittyResult => (release ? '' : LEGACY);

  const modifier = MODIFIER[e.code];
  if (modifier !== undefined || ['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) {
    if (!all || modifier === undefined) return legacy();
    return csi(modifier, 'u', mods, event, '');
  }

  if (e.code.startsWith('Numpad')) {
    if (e.code === 'NumpadEnter') {
      if (!all && !mods) return legacy();
      return csi(57414, 'u', mods, event, '');
    }
    const nav = KEYPAD_NAV[e.key];
    if (nav !== undefined) return csi(nav, 'u', mods, event, '');
    const kp = KEYPAD_TEXT[e.code];
    if (kp !== undefined && single(e.key)) {
      if (!all && !chord) return legacy();
      return csi(kp, 'u', mods, event, withText && !chord && !release ? String(cp(e.key)) : '');
    }
  }

  const fn = FUNCTIONAL[e.key] ?? (/^F(1[3-9]|2\d|3[0-5])$/.test(e.key) ? [57376 + Number(e.key.slice(1)) - 13, 'u'] as const : undefined);
  if (fn) {
    const [number, final] = fn;
    if (e.key === 'Escape') return csi(number, final, mods, event, '');
    if (e.key === 'Enter' || e.key === 'Tab' || e.key === 'Backspace') {
      // No release without flag 8, modified or not (the spec: so `reset` can still be typed at a shell).
      if (release && !all) return '';
      if (!all && !mods) return legacy();
      return csi(number, final, mods, event, '');
    }
    if (['CapsLock', 'ScrollLock', 'NumLock', 'PrintScreen', 'Pause', 'ContextMenu', 'AltGraph'].includes(e.key) && !all) return legacy();
    // Arrows, Home, End, Insert, Delete, the page keys and F1-F35: their legacy form unmodified, unless
    // releases or repeats are reported (sent as `CSI 1 ; 1:3 A`).
    if (!all && !mods && event === 1) return legacy();
    return csi(number, final, mods, event, '');
  }

  // A text key.
  if (!single(e.key)) return legacy();
  if (!all && !chord) return legacy();
  const typed = e.key;
  const base = e.shiftKey ? UNSHIFTED[e.code] ?? typed.toLowerCase() : typed.toLowerCase();
  let number: string = String(cp(base));
  if (alternates) {
    const shifted = e.shiftKey && typed !== base ? String(cp(typed)) : '';
    // The base layout's key (the US layout's, by physical key) where the layout's own differs: Ctrl+C on a
    // Cyrillic layout is 1089::99, which a program can match as Ctrl+C.
    const us = baseLayoutKey(e.code);
    const layout = us !== undefined && us !== base ? String(cp(us)) : '';
    if (layout) number += `:${shifted}:${layout}`;
    else if (shifted) number += `:${shifted}`;
  }
  const text = withText && !chord && !release ? [...typed].map((c) => cp(c)).join(':') : '';
  return csi(number, 'u', mods, event, text);
}
