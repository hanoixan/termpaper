/**
 * win32-input-mode (DECSET 9001): every key press and release as a console input record, as Windows Terminal
 * sends them to ConPTY (microsoft/terminal, doc/specs/#4999 - Improved keyboard handling in Conpty.md):
 *
 *   ESC [ Vk ; Sc ; Uc ; Kd ; Cs ; Rc _
 *
 * the virtual key, the scan code, the character (a UTF-16 code unit), 1 down or 0 up, the control key state
 * (the record's dwControlKeyState) and the repeat count. ConPTY asks for the mode with `ESC [ ? 9001 h` when
 * a session starts and turns each sequence back into a KEY_EVENT record, so a console program reading its
 * input records (ReadConsoleInputW) sees the key with its modifiers: Ctrl+Enter is VK_RETURN with
 * LEFT_CTRL_PRESSED and the character 0x0A, where the VT bytes said only CR.
 *
 * The browser gives the virtual key (Chromium's keyCode on Windows is the VK), the physical key (`code`, from
 * which the scan code and the enhanced flag follow) and the key's text; the character Windows' keyboard
 * layout gives with Ctrl held (the control characters) is worked out here, as the US layout has it.
 */

/** A key event as the encoders read it (a KeyboardEvent, or a test's plain object). */
export interface KeyLike {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly keyCode: number;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  getModifierState?(key: string): boolean;
}

// dwControlKeyState (wincon.h).
const RIGHT_ALT_PRESSED = 0x0001;
const LEFT_ALT_PRESSED = 0x0002;
const RIGHT_CTRL_PRESSED = 0x0004;
const LEFT_CTRL_PRESSED = 0x0008;
const SHIFT_PRESSED = 0x0010;
const NUMLOCK_ON = 0x0020;
const SCROLLLOCK_ON = 0x0040;
const CAPSLOCK_ON = 0x0080;
const ENHANCED_KEY = 0x0100;

/** Scan codes (set 1, the record's wVirtualScanCode) by the DOM's physical key; E0-prefixed keys in ENHANCED. */
const SCAN: Readonly<Record<string, number>> = {
  Escape: 0x01, Digit1: 0x02, Digit2: 0x03, Digit3: 0x04, Digit4: 0x05, Digit5: 0x06, Digit6: 0x07, Digit7: 0x08,
  Digit8: 0x09, Digit9: 0x0a, Digit0: 0x0b, Minus: 0x0c, Equal: 0x0d, Backspace: 0x0e, Tab: 0x0f,
  KeyQ: 0x10, KeyW: 0x11, KeyE: 0x12, KeyR: 0x13, KeyT: 0x14, KeyY: 0x15, KeyU: 0x16, KeyI: 0x17, KeyO: 0x18,
  KeyP: 0x19, BracketLeft: 0x1a, BracketRight: 0x1b, Enter: 0x1c, ControlLeft: 0x1d, KeyA: 0x1e, KeyS: 0x1f,
  KeyD: 0x20, KeyF: 0x21, KeyG: 0x22, KeyH: 0x23, KeyJ: 0x24, KeyK: 0x25, KeyL: 0x26, Semicolon: 0x27,
  Quote: 0x28, Backquote: 0x29, ShiftLeft: 0x2a, Backslash: 0x2b, KeyZ: 0x2c, KeyX: 0x2d, KeyC: 0x2e,
  KeyV: 0x2f, KeyB: 0x30, KeyN: 0x31, KeyM: 0x32, Comma: 0x33, Period: 0x34, Slash: 0x35, ShiftRight: 0x36,
  NumpadMultiply: 0x37, AltLeft: 0x38, Space: 0x39, CapsLock: 0x3a, F1: 0x3b, F2: 0x3c, F3: 0x3d, F4: 0x3e,
  F5: 0x3f, F6: 0x40, F7: 0x41, F8: 0x42, F9: 0x43, F10: 0x44, NumLock: 0x45, ScrollLock: 0x46, Numpad7: 0x47,
  Numpad8: 0x48, Numpad9: 0x49, NumpadSubtract: 0x4a, Numpad4: 0x4b, Numpad5: 0x4c, Numpad6: 0x4d,
  NumpadAdd: 0x4e, Numpad1: 0x4f, Numpad2: 0x50, Numpad3: 0x51, Numpad0: 0x52, NumpadDecimal: 0x53,
  IntlBackslash: 0x56, F11: 0x57, F12: 0x58, NumpadEqual: 0x59, F13: 0x64, F14: 0x65, F15: 0x66, F16: 0x67,
  F17: 0x68, F18: 0x69, F19: 0x6a, F20: 0x6b, F21: 0x6c, F22: 0x6d, F23: 0x6e, KanaMode: 0x70, IntlRo: 0x73,
  F24: 0x76, Convert: 0x79, NonConvert: 0x7b, IntlYen: 0x7d, NumpadComma: 0x7e,
  // E0-prefixed: the same low byte, with ENHANCED_KEY in the control key state.
  NumpadEnter: 0x1c, ControlRight: 0x1d, NumpadDivide: 0x35, PrintScreen: 0x37, AltRight: 0x38, Pause: 0x45,
  Home: 0x47, ArrowUp: 0x48, PageUp: 0x49, ArrowLeft: 0x4b, ArrowRight: 0x4d, End: 0x4f, ArrowDown: 0x50,
  PageDown: 0x51, Insert: 0x52, Delete: 0x53, MetaLeft: 0x5b, MetaRight: 0x5c, ContextMenu: 0x5d,
};

/** The keys Windows marks ENHANCED_KEY (their scan codes come after E0; NumLock too). */
const ENHANCED: ReadonlySet<string> = new Set([
  'NumpadEnter', 'ControlRight', 'NumpadDivide', 'PrintScreen', 'AltRight', 'NumLock', 'Home', 'ArrowUp', 'PageUp',
  'ArrowLeft', 'ArrowRight', 'End', 'ArrowDown', 'PageDown', 'Insert', 'Delete', 'MetaLeft', 'MetaRight', 'ContextMenu',
]);

const MODIFIER_CODES: ReadonlySet<string> = new Set([
  'ShiftLeft', 'ShiftRight', 'ControlLeft', 'ControlRight', 'AltLeft', 'AltRight', 'MetaLeft', 'MetaRight',
]);

/** The modifier and lock keys by the DOM's key name. */
const MODIFIER_KEYS: ReadonlySet<string> = new Set(['Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'OS', 'CapsLock', 'NumLock', 'ScrollLock']);

/** The characters of the named keys that have one, without Ctrl and with it (the US layout's). */
const NAMED_CHARS: Readonly<Record<string, number>> = { Enter: 0x0d, Tab: 0x09, Backspace: 0x08, Escape: 0x1b };
const CTRL_CHARS: Readonly<Record<string, number>> = {
  Enter: 0x0a, Backspace: 0x7f, Escape: 0x1b, ' ': 0x20, '[': 0x1b, '\\': 0x1c, ']': 0x1d, '^': 0x1e, '_': 0x1f,
};

/** A key that types nothing by itself: Shift, Ctrl, Alt, the logo keys, the locks. */
export function isModifierKey(e: Pick<KeyLike, 'key' | 'code'>): boolean {
  return MODIFIER_CODES.has(e.code) || MODIFIER_KEYS.has(e.key);
}

/**
 * Which side's modifier keys are held. The DOM says Ctrl is down, not which Ctrl; the record says which
 * (LEFT_CTRL_PRESSED or RIGHT_CTRL_PRESSED). Each modifier's own press and release is noted; a modifier the
 * event says is up is forgotten (its release went elsewhere), and one it says is down but was never seen
 * counts as the left one.
 */
export class ModifierSides {
  private readonly held = new Set<string>();

  note(e: Pick<KeyLike, 'type' | 'code' | 'ctrlKey' | 'shiftKey' | 'altKey' | 'metaKey'>): void {
    if (MODIFIER_CODES.has(e.code)) {
      if (e.type === 'keydown') this.held.add(e.code);
      else if (e.type === 'keyup') this.held.delete(e.code);
    }
    const drop = (on: boolean, left: string, right: string) => {
      if (on) return;
      this.held.delete(left);
      this.held.delete(right);
    };
    drop(e.ctrlKey, 'ControlLeft', 'ControlRight');
    drop(e.shiftKey, 'ShiftLeft', 'ShiftRight');
    drop(e.altKey, 'AltLeft', 'AltRight');
    drop(e.metaKey, 'MetaLeft', 'MetaRight');
  }

  has(code: string): boolean {
    return this.held.has(code);
  }

  clear(): void {
    this.held.clear();
  }
}

/** The record's dwControlKeyState for `e`. */
function controlKeyState(e: KeyLike, sides: ModifierSides): number {
  let cs = 0;
  if (e.ctrlKey) {
    if (sides.has('ControlRight')) cs |= RIGHT_CTRL_PRESSED;
    if (sides.has('ControlLeft') || !sides.has('ControlRight')) cs |= LEFT_CTRL_PRESSED;
  }
  if (e.altKey) {
    if (sides.has('AltRight')) cs |= RIGHT_ALT_PRESSED;
    if (sides.has('AltLeft') || !sides.has('AltRight')) cs |= LEFT_ALT_PRESSED;
  }
  if (e.shiftKey) cs |= SHIFT_PRESSED;
  const lock = (name: string) => !!e.getModifierState?.(name);
  if (lock('NumLock')) cs |= NUMLOCK_ON;
  if (lock('ScrollLock')) cs |= SCROLLLOCK_ON;
  if (lock('CapsLock')) cs |= CAPSLOCK_ON;
  if (ENHANCED.has(e.code)) cs |= ENHANCED_KEY;
  return cs;
}

/** The key's text: one character (one code point), or none. */
function textOf(key: string): string {
  return [...key].length === 1 ? key : '';
}

/**
 * The record's character, as UTF-16 code units (two for a character outside the BMP, sent as two records, as
 * Windows does), or [0] for none: what the US layout gives (ToUnicode). Ctrl makes the control characters:
 * Ctrl+letter 0x01-0x1A, Ctrl+[ ESC, Ctrl+\ 0x1C, Ctrl+] 0x1D, Ctrl+^ 0x1E, Ctrl+_ 0x1F, Ctrl+Enter LF,
 * Ctrl+Backspace DEL; Ctrl with another key types nothing. Ctrl with Alt is AltGr: the key's own text.
 * @internal Exported for its tests.
 */
export function recordChars(e: KeyLike): number[] {
  const text = textOf(e.key);
  const units = (s: string) => [...s].flatMap((c) => (c.length === 2 ? [c.charCodeAt(0), c.charCodeAt(1)] : [c.charCodeAt(0)]));
  if (!e.ctrlKey || (e.altKey && text && !/^[a-z]$/i.test(text))) {
    if (text) return units(text);
    return [NAMED_CHARS[e.key] ?? 0];
  }
  // Ctrl, without AltGr.
  if (e.keyCode >= 0x41 && e.keyCode <= 0x5a && (/^[a-z]$/i.test(text) || !text)) return [e.keyCode - 0x40];
  if (e.key in CTRL_CHARS) return [CTRL_CHARS[e.key]!];
  // Ctrl+letter on a layout whose letters are not Latin (keyCode still names the letter's key).
  if (text && /^\p{L}$/u.test(text) && e.keyCode >= 0x41 && e.keyCode <= 0x5a) return [e.keyCode - 0x40];
  return [0];
}

/**
 * `e` (a keydown or keyup) as win32-input-mode sequences, or null when it cannot be one: no virtual key (an
 * input method's 229, or 0), or a key the browser could not name.
 */
export function encodeWin32(e: KeyLike, sides: ModifierSides): string | null {
  const vk = e.keyCode;
  if (!vk || vk === 229 || vk > 0xfe) return null;
  const down = e.type === 'keydown' ? 1 : 0;
  const sc = SCAN[e.code] ?? 0;
  const cs = controlKeyState(e, sides);
  return recordChars(e).map((uc) => `\x1b[${vk};${sc};${uc};${down};${cs};1_`).join('');
}
