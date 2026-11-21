/**
 * A pane's keys, encoded as its program asked (modes.ts): win32-input-mode on Windows, the kitty keyboard
 * protocol or modifyOtherKeys elsewhere. Without any of them, every key is xterm's, as it always was.
 *
 * It runs where a key is about to go to the pane's process: in the terminal's key handler (terminal.ts,
 * mini-split.ts), after Termpaper's own shortcuts (the accelerators, the mini split's keys, Ctrl+C's copy)
 * have had it and left it. What it encodes goes the way xterm's typed keys go (RFC 7.4,
 * reference/designs/focus-model.md): a key that types is offered to the pane's key page first, and written to
 * the PTY only when no page keeps it, in order with everything else typed. Releases, and keys that type
 * nothing by themselves (Ctrl, Shift), are never offered; a release is written only when its press was.
 *
 * Left to xterm whatever the mode: an input method's keys (and its text), dead keys and the key that completes
 * one (their text comes as text, which ConPTY reads too), the clipboard keys (Ctrl+Shift+C and V, Shift and
 * Ctrl+Insert), Shift+Page Up and Page Down (they scroll the pane), and on macOS Cmd's keys. Under kitty and
 * modifyOtherKeys, text typed without Ctrl or Alt is xterm's too: the protocols send it as text.
 */
import { evaluateKeyboardEvent } from 'common/input/Keyboard';
import type { TypedTicket } from '../protocol/page-input';
import { encodeKitty, LEGACY, type KittyOptions } from './kitty';
import type { KeyModesView } from './modes';
import { encodeModifyOtherKeys } from './modify-other-keys';
import { encodeWin32, isModifierKey, type KeyLike, ModifierSides } from './win32-input';

/**
 * Ctrl+C's press as typed, in whichever mode typed it: ETX, win32-input-mode's record (VK 'C' down with the
 * character 3), kitty's `CSI 99 ; 5 u` (a press, or a repeat), modifyOtherKeys' `CSI 27 ; 5 ; 99 ~`. A paste
 * still draining stops at it (input-progress.ts).
 */
export function isCtrlC(data: string): boolean {
  return data === '\x03' || /^\x1b\[67;\d+;3;1;\d+;\d+_$/.test(data) || /^\x1b\[99;5(:[12])?u$/.test(data) || data === '\x1b[27;5;99~';
}

/** macOS, as xterm tells it (its isMac): Cmd is the app's, Option may type text. */
export const ON_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/**
 * The terminal a key was typed in, given the key's bytes as xterm's own typed keys are (its `input`): its
 * onData hands them on as typed, and, for a key that types (`user`), xterm does what it does for one: the pane
 * goes to its end (scrollOnUserInput), the selection goes, the next output's echo is drawn at once.
 */
type TypedVia = (data: string, user: boolean) => void;

interface PaneKeysIO {
  /** The pane's modes (its own terminal's, whichever terminal has the key). */
  modes(): KeyModesView;
  /**
   * Typed input for the pane's process, handed on through `via`, the terminal the key was typed in (see
   * TypedVia). `key`: a key that types, offered to the key page; `typed` is what its program is told was typed
   * (`ie`, for the routed path), the data itself if absent. `follows`: written only if that was (a release,
   * after its press).
   */
  typed(data: string, key: KeyboardEvent | null, extra: { typed?: string; follows?: TypedTicket }, via: TypedVia): TypedTicket;
  /** DECCKM, for the legacy cursor keys. */
  applicationCursor(): boolean;
  readonly isMac: boolean;
  macOptionIsMeta(): boolean;
}

export class PaneKeys {
  private readonly sides = new ModifierSides();
  /** The keys whose press went out from here, by physical key: what each one's release follows. */
  private readonly down = new Map<string, TypedTicket>();
  /** A dead key was pressed: the key after it completes its character, which comes as text. */
  private dead = false;

  constructor(private readonly io: PaneKeysIO) {}

  private options(): KittyOptions {
    return { isMac: this.io.isMac, macOptionIsMeta: this.io.macOptionIsMeta() };
  }

  /** The key's legacy bytes: what xterm types for it (text typed through its input event included). */
  legacy(e: KeyLike): string {
    const { isMac } = this.io;
    const thirdLevel = (!isMac && e.ctrlKey && e.altKey && !e.metaKey) || !!e.getModifierState?.('AltGraph')
      || (isMac && !this.io.macOptionIsMeta() && e.altKey && !e.ctrlKey && !e.metaKey);
    const text = [...e.key].length === 1 ? e.key : '';
    if (thirdLevel && text) return text;
    const bytes = evaluateKeyboardEvent(e, this.io.applicationCursor(), isMac, this.io.macOptionIsMeta()).key;
    if (bytes) return bytes;
    return text && !e.ctrlKey && !e.altKey && !e.metaKey ? text : '';
  }

  /**
   * An Escape press and release, as the pane's mode types them, for an Esc Termpaper sends itself
   * (input-progress.ts, after a paste): a bare ESC under win32-input-mode would begin ConPTY's next sequence.
   */
  escape(): string {
    const modes = this.io.modes();
    const key = (type: 'keydown' | 'keyup'): KeyLike => ({
      type, key: 'Escape', code: 'Escape', keyCode: 27, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false,
    });
    if (modes.win32) {
      const sides = new ModifierSides();
      return (encodeWin32(key('keydown'), sides) ?? '') + (encodeWin32(key('keyup'), sides) ?? '');
    }
    if (modes.kitty) {
      const press = encodeKitty(key('keydown'), 'press', modes.kitty, this.options());
      const release = encodeKitty(key('keyup'), 'release', modes.kitty, this.options());
      return (press === LEGACY ? '\x1b' : press) + (release === LEGACY ? '' : release);
    }
    return '\x1b';
  }

  /** A keydown or keyup in one of the pane's terminals: true when it went out from here (xterm then leaves it). */
  handle(e: KeyboardEvent, via: TypedVia): boolean {
    if (e.type !== 'keydown' && e.type !== 'keyup') return false;
    this.sides.note(e);
    const modes = this.io.modes();
    const mode = modes.win32 ? 'win32' : modes.kitty ? 'kitty' : modes.modifyOtherKeys ? 'mok' : null;
    if (!mode) {
      this.down.clear();
      this.dead = false;
      return false;
    }
    if (e.type === 'keyup') return this.release(e, mode, modes.kitty, via);
    if (e.isComposing || e.keyCode === 229) return false;
    if (e.key === 'Dead') {
      this.dead = true;
      return false;
    }
    if (this.dead) {
      this.dead = false;
      if (!isModifierKey(e)) return false;
    }
    if (leftAlone(e, this.io.isMac)) return false;

    if (mode === 'win32') {
      const data = encodeWin32(e, this.sides);
      if (!data) return false;
      return this.press(e, data, this.legacy(e), via);
    }
    if (mode === 'kitty') {
      const data = encodeKitty(e, e.repeat ? 'repeat' : 'press', modes.kitty, this.options());
      if (data !== LEGACY) return this.press(e, data, data, via);
      // A legacy key whose release is reported (an arrow under flag 2): its press goes out from here, so its
      // release can follow it.
      if (!encodeKitty(e, 'release', modes.kitty, this.options())) return false;
      const bytes = this.legacy(e);
      return bytes ? this.press(e, bytes, bytes, via) : false;
    }
    const data = encodeModifyOtherKeys(e, modes.modifyOtherKeys, this.options(), (k) => this.legacy(k));
    return data === LEGACY ? false : this.press(e, data, data, via);
  }

  private press(e: KeyboardEvent, data: string, typed: string, via: TypedVia): boolean {
    e.preventDefault();
    e.stopPropagation();
    if (!data) return true;
    const types = !isModifierKey(e);
    const ticket = this.io.typed(data, types ? e : null, { typed }, via);
    // A repeat keeps its first press: the release follows the press the program saw first.
    if (!e.repeat || !this.down.has(e.code)) this.down.set(e.code, ticket);
    return true;
  }

  private release(e: KeyboardEvent, mode: 'win32' | 'kitty' | 'mok', flags: number, via: TypedVia): boolean {
    const press = this.down.get(e.code);
    if (!press) return false;
    this.down.delete(e.code);
    const data = mode === 'win32' ? encodeWin32(e, this.sides) : mode === 'kitty' ? encodeKitty(e, 'release', flags, this.options()) : '';
    if (!data || data === LEGACY) return false;
    e.preventDefault();
    this.io.typed(data, null, { follows: press }, via);
    return true;
  }
}

/** Keys that keep their meaning whatever the program asked: the clipboard's, the pane's scrolling, Cmd's. */
function leftAlone(e: KeyLike, isMac: boolean): boolean {
  if (isMac && e.metaKey) return true;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.ctrlKey && e.shiftKey && !e.altKey && (k === 'c' || k === 'v')) return true;
  if (k === 'Insert' && (e.shiftKey !== e.ctrlKey) && !e.altKey) return true;
  if (e.shiftKey && !e.ctrlKey && !e.altKey && (k === 'PageUp' || k === 'PageDown')) return true;
  return false;
}
