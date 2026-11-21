/**
 * xterm's modifyOtherKeys (`CSI > 4 ; n m`): a modified key as `CSI 27 ; mods ; code ~`, the modifiers as
 * xterm counts them (1 + Shift 1, Alt 2, Ctrl 4, Meta 8) and the code the character the key types (with
 * Shift: Ctrl+Shift+a is 65), or CR, HT, DEL and ESC for Enter, Tab, Backspace and Escape.
 *
 * - Mode 2: every key with Ctrl, Alt or Meta; Enter, Backspace and Escape with Shift too. Shift alone with a
 *   text key (Space too: a space typed with Shift held stays a space) types its text, and Shift+Tab keeps its
 *   back tab (`CSI Z`).
 * - Mode 1: only the keys whose legacy bytes lose the modifier (the bytes are the unmodified key's, or none):
 *   Ctrl+Enter and Shift+Enter, Ctrl+Tab, Ctrl+1; Ctrl+a keeps its 0x01 and Alt+a its ESC a.
 *
 * Kitty flags, when a program set both, come first (pane-keys.ts).
 */
import type { KeyLike } from './win32-input';
import { LEGACY, type KittyOptions, type KittyResult } from './kitty';

const SPECIAL: Readonly<Record<string, number>> = { Enter: 13, Tab: 9, Backspace: 127, Escape: 27 };

/** `legacy` gives the key's legacy bytes (xterm's encoding), for mode 1's test. */
export function encodeModifyOtherKeys(e: KeyLike, mode: number, options: KittyOptions, legacy: (e: KeyLike) => string): KittyResult {
  if (mode <= 0 || e.type !== 'keydown') return LEGACY;
  if (options.isMac && e.metaKey) return LEGACY;
  const optionText = options.isMac && !options.macOptionIsMeta && e.altKey && !e.ctrlKey;
  const alt = e.altKey && !optionText;
  const meta = e.metaKey && !options.isMac;
  const text = [...e.key].length === 1 ? e.key : '';
  const code = SPECIAL[e.key] ?? (text ? text.codePointAt(0)! : undefined);
  if (code === undefined) return LEGACY;
  const mods = (e.shiftKey ? 1 : 0) | (alt ? 2 : 0) | (e.ctrlKey ? 4 : 0) | (meta ? 8 : 0);
  if (!mods) return LEGACY;
  if (!(mods & ~1)) {
    // Shift alone: text keys (Space too) type their text; Shift+Tab is a back tab.
    if (text || e.key === 'Tab') return LEGACY;
  }
  if (mode === 1) {
    const plain = legacy(plainOf(e));
    const bytes = legacy(e);
    if (bytes && bytes !== plain) return LEGACY;
  }
  return `\x1b[27;${mods + 1};${code}~`;
}

/** `e` without its modifiers. */
function plainOf(e: KeyLike): KeyLike {
  return { type: e.type, key: e.key.length === 1 ? e.key.toLowerCase() : e.key, code: e.code, keyCode: e.keyCode, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: e.repeat };
}
