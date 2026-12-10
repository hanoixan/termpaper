/**
 * A pane's keys, encoded as its program asked (modes.ts): the kitty keyboard protocol, else modifyOtherKeys,
 * else (Windows) win32-input-mode. Without any of them, every key is xterm's, as it always was.
 *
 * On Windows the program's protocol comes before ConPTY's win32-input-mode: ConPTY passes kitty and
 * modifyOtherKeys sequences through to a program reading VT input, where a key record would reach it with its
 * modifiers lost (Shift+Enter as CR). A program that reads key records asks for neither, and gets records.
 *
 * Before any of that, a key Termpaper binds to another (default-bindings.ts: Ctrl+Enter as Ctrl+J) is sent as
 * that one, in every mode and with none.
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
 * modifyOtherKeys, text typed without Ctrl or Alt is xterm's too: the protocols send it as text (on Windows it
 * goes as key records, as before, which ConPTY makes the same text).
 */
import { evaluateKeyboardEvent } from 'common/input/Keyboard';
import type { TypedExtra, TypedTicket } from '../protocol/page-input';
import { defaultBinding, type KeyAction } from './default-bindings';
import { encodeKitty, LEGACY, type KittyOptions } from './kitty';
import type { KeyModesView } from './modes';
import { encodeModifyOtherKeys } from './modify-other-keys';
import { encodeWin32, isModifierKey, type KeyLike, ModifierSides } from './win32-input';
import { isPaneMenuKey } from '../pane-right-click';

/**
 * Ctrl+C's press as typed, in whichever mode typed it: ETX, win32-input-mode's record (VK 'C' down with the
 * character 3), kitty's `CSI 99 ; 5 u` (a press, or a repeat), modifyOtherKeys' `CSI 27 ; 5 ; 99 ~`. A paste
 * still draining stops at it (input-progress.ts).
 */
export function isCtrlC(data: string): boolean {
  if (data === '\x03' || data === '\x1b[27;5;99~' || /^\x1b\[67;\d+;3;1;\d+;\d+_$/.test(data)) return true;
  // kitty: c by its code or, on another layout, its base layout key (flag 4); Ctrl alone with the lock bits
  // (64, 128) masked off (flag 8 reports them); a press or a repeat.
  const m = /^\x1b\[(\d+)(?::(\d*)(?::(\d+))?)?;(\d+)(?::([12]))?(?:;[\d:]*)?u$/.exec(data);
  if (!m) return false;
  const isC = m[1] === '99' || m[3] === '99';
  return isC && ((Number(m[4]) - 1) & ~0xc0) === 4;
}

/** macOS, as xterm tells it (its isMac): Cmd is the app's, Option may type text. */
export const ON_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

/**
 * The terminal a key was typed in, given the key's bytes as xterm's own typed keys are (its `input`): its
 * onData hands them on as typed, and, for a key that types (`user`), xterm does what it does for one: the pane
 * goes to its end (scrollOnUserInput), the selection goes, the next output's echo is drawn at once.
 */
type TypedVia = (data: string, user: boolean) => void;

/** A press that went out from here: what its release follows, and how to make that release. */
interface Down {
  ticket: TypedTicket;
  press: KeyLike;
  /** The terminal it came through: releaseAll's releases go back through it (a real release, through its own). */
  via: TypedVia;
  /** How its release is sent: as a key record, as kitty reports it (if the flags still do), or not at all. */
  release: Encoding;
}

/** How a press went out (its release follows it the same way): see PaneKeys.handle. */
type Encoding = 'win32' | 'kitty' | 'none';

interface PaneKeysIO {
  /** The pane's modes (its own terminal's, whichever terminal has the key). */
  modes(): KeyModesView;
  /**
   * Typed input for the pane's process, handed on through `via`, the terminal the key was typed in (see
   * TypedVia). `key`: a key that types, offered to the key page; `typed` is what its program is told was typed
   * (`ie`, for the routed path), the data itself if absent. `follows`: written only if that was (a release,
   * after its press).
   */
  typed(data: string, key: KeyboardEvent | null, extra: TypedExtra, via: TypedVia): TypedTicket;
  /** DECCKM, for the legacy cursor keys. */
  applicationCursor(): boolean;
  readonly isMac: boolean;
  macOptionIsMeta(): boolean;
  /** Settings > Keyboard: whether a key is bound to one of Termpaper's own actions (bindings.ts), left alone. */
  termpaperKey?(e: KeyLike): boolean;
}

export class PaneKeys {
  private readonly sides = new ModifierSides();
  /** The keys whose press went out from here, by physical key: what each one's release follows. */
  private readonly down = new Map<string, Down>();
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
    if (modes.kitty) {
      const press = encodeKitty(key('keydown'), 'press', modes.kitty, this.options());
      const release = encodeKitty(key('keyup'), 'release', modes.kitty, this.options());
      return (press === LEGACY ? '\x1b' : press) + (release === LEGACY ? '' : release);
    }
    if (modes.win32) {
      const sides = new ModifierSides();
      return (encodeWin32(key('keydown'), sides) ?? '') + (encodeWin32(key('keyup'), sides) ?? '');
    }
    return '\x1b';
  }

  /** A keydown or keyup in one of the pane's terminals: true when it went out from here (xterm then leaves it). */
  handle(e: KeyboardEvent, via: TypedVia): boolean {
    if (e.type !== 'keydown' && e.type !== 'keyup') return false;
    this.sides.note(e);
    const modes = this.io.modes();
    // A key bound to another (default-bindings.ts), in every mode, none included.
    const action = e.type === 'keydown' && !e.isComposing ? defaultBinding(e) : null;
    if (action) return this.bound(e, action, modes.win32, via);
    // The program's own protocol first; ConPTY's win32-input-mode for what it leaves to the legacy encoding.
    const protocol = modes.kitty ? 'kitty' : modes.modifyOtherKeys ? 'mok' : null;
    if (!protocol && !modes.win32) {
      this.down.clear();
      this.dead = false;
      return false;
    }
    if (e.type === 'keyup') return this.release(e, via);
    if (e.isComposing || e.keyCode === 229) return false;
    if (e.key === 'Dead') {
      this.dead = true;
      return false;
    }
    // The key that completes a dead key comes as text; a modifier pressed between (Shift, for a capital: dead
    // ^, Shift, E is Ê) completes nothing and keeps the dead key waiting.
    if (this.dead && !isModifierKey(e)) {
      this.dead = false;
      return false;
    }
    if (leftAlone(e, this.io.isMac) || this.io.termpaperKey?.(e)) return false;

    if (protocol === 'kitty') {
      const data = encodeKitty(e, e.repeat ? 'repeat' : 'press', modes.kitty, this.options());
      if (data !== LEGACY) return this.press(e, data, data, 'kitty', via);
      // A legacy key whose release is reported (an arrow under flag 2): its press goes out from here, so its
      // release can follow it.
      if (encodeKitty(e, 'release', modes.kitty, this.options())) {
        const record = modes.win32 ? this.record(e) : null;
        if (record) return this.press(e, record, () => this.legacy(e), 'kitty', via);
        const bytes = this.legacy(e);
        return bytes ? this.press(e, bytes, bytes, 'kitty', via) : false;
      }
    } else if (protocol === 'mok') {
      const data = encodeModifyOtherKeys(e, modes.modifyOtherKeys, this.options(), (k) => this.legacy(k));
      if (data !== LEGACY) return this.press(e, data, data, 'none', via);
    }
    // What the program's protocol leaves to the legacy encoding (or every key, with none): on Windows a key
    // record, as ConPTY asked, which it makes into the same VT bytes for a program reading VT input.
    if (!modes.win32) return false;
    const record = this.record(e);
    return record ? this.press(e, record, () => this.legacy(e), 'win32', via) : false;
  }

  /**
   * A bound key's press. `newline`: LF. Under win32-input-mode Ctrl+Enter's own record already carries it (its
   * character is LF, which ConPTY gives a program reading VT input; a console program reading records keeps its
   * Ctrl+Enter), elsewhere the byte, whatever the program's protocol (no release: a control character has none).
   */
  private bound(e: KeyboardEvent, action: KeyAction, win32: boolean, via: TypedVia): boolean {
    if (action !== 'newline') return false;
    const record = win32 ? encodeWin32(e, this.sides) : null;
    if (record) return this.press(e, record, '\n', 'win32', via);
    return this.press(e, '\n', '\n', 'none', via);
  }

  /** `e` as win32-input-mode records, or null for a key typed through xterm instead. */
  private record(e: KeyboardEvent): string | null {
    // A key the browser gives no single character or name for (a ligature key, an OEM key it cannot name)
    // types its text through xterm, as before: its record would carry no character.
    if (!e.ctrlKey && !e.altKey && !isNamedOrText(e.key)) return null;
    return encodeWin32(e, this.sides);
  }

  private press(e: KeyboardEvent, data: string, typed: string | (() => string), release: Encoding, via: TypedVia): boolean {
    e.preventDefault();
    e.stopPropagation();
    if (!data) return true;
    const types = !isModifierKey(e);
    const ticket = this.io.typed(data, types ? e : null, types ? { typed } : { textless: true }, via);
    // A repeat keeps its first press: the release follows the press the program saw first.
    if (!e.repeat || !this.down.has(e.code)) this.down.set(e.code, { ticket, press: copyOf(e), via, release });
    return true;
  }

  private releaseBytes(e: KeyLike, release: Encoding): string {
    if (release === 'win32') return encodeWin32(e, this.sides) ?? '';
    const flags = this.io.modes().kitty;
    if (release === 'kitty' && flags) {
      const data = encodeKitty(e, 'release', flags, this.options());
      return data === LEGACY ? '' : data;
    }
    return '';
  }

  private release(e: KeyboardEvent, via: TypedVia): boolean {
    const down = this.down.get(e.code);
    if (!down) return false;
    this.down.delete(e.code);
    const data = this.releaseBytes(e, down.release);
    if (!data) return false;
    e.preventDefault();
    this.io.typed(data, null, { follows: down.ticket, textless: true }, via);
    return true;
  }

  /**
   * The keys pressed here are let go, as far as the program knows: their releases will land elsewhere (the
   * pane lost the keyboard: Alt+Arrow to another pane, Alt+Tab out of the window) or nowhere (selection mode
   * takes them). Each release is sent as if every modifier were up, after its press, if that was written.
   */
  releaseAll(): void {
    const held = [...this.down.values()];
    this.down.clear();
    this.sides.clear();
    this.dead = false;
    for (const { ticket, press, via, release } of held) {
      const up: KeyLike = { ...press, type: 'keyup', ctrlKey: false, shiftKey: false, altKey: false, metaKey: false, repeat: false };
      const data = this.releaseBytes(up, release);
      if (data) this.io.typed(data, null, { follows: ticket, textless: true }, via);
    }
  }
}

/** A single character, or one of the DOM's key names (Enter, F1, ArrowUp): not a ligature, not Unidentified. */
function isNamedOrText(key: string): boolean {
  return [...key].length === 1 || (key !== 'Unidentified' && /^[A-Z][A-Za-z0-9]*$/.test(key));
}

/** A key event's fields, kept past the event. */
function copyOf(e: KeyLike): KeyLike {
  const locks = ['NumLock', 'CapsLock', 'ScrollLock'].filter((k) => !!e.getModifierState?.(k));
  return {
    type: e.type, key: e.key, code: e.code, keyCode: e.keyCode, ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey,
    metaKey: e.metaKey, repeat: e.repeat, getModifierState: (k: string) => locks.includes(k),
  };
}

/**
 * Keys that keep their meaning whatever the program asked: the clipboard's, the pane's scrolling, Cmd's, and
 * the pane menu's (the menu key, Shift+F10 off the Mac: split-view-keys.ts opens the menu ahead of this).
 */
function leftAlone(e: KeyLike, isMac: boolean): boolean {
  if (isMac && e.metaKey) return true;
  if (isPaneMenuKey(e, isMac)) return true;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (e.ctrlKey && e.shiftKey && !e.altKey && (k === 'c' || k === 'v')) return true;
  if (k === 'Insert' && (e.shiftKey !== e.ctrlKey) && !e.altKey) return true;
  if (e.shiftKey && !e.ctrlKey && !e.altKey && (k === 'PageUp' || k === 'PageDown')) return true;
  return false;
}
