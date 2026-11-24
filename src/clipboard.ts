/**
 * The system clipboard's text, read and written through Termpaper itself (src-tauri/src/clipboard.rs),
 * never through the engine's clipboard API: its read asks for a permission in the engine's own prompt
 * (reference/designs/no-browser-surface.md). One rule for copying from a pane: the copy keys
 * (keys/clipboard-keys.ts), the selection cursor, the pane menu's Copy and a program's OSC 52 (osc52.ts); and
 * for pasting into one: the paste keys and the pane menu's Paste, each asking first before a multi-line paste
 * (paste-warning.ts).
 */
import type { Terminal } from '@xterm/xterm';
import { invoke } from './invoke';
import { warnWith } from './log';
import { pasteChecked } from './paste-warning';

/** A clipboard's text: the system's, or a check's own (`useClipboardForChecks`). */
interface ClipboardText {
  /** Its text; null when it holds none. */
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
  /** Linux's primary selection set (OSC 52's `p`); absent, nothing (a check's clipboard without one). */
  writePrimary?(text: string): Promise<void>;
}

/** A Mac (as keys/pane-keys.ts's ON_MAC; not imported, to keep this module free of xterm's). */
const ON_MAC = typeof navigator !== 'undefined' && /Mac/.test(navigator.platform);

const system: ClipboardText = {
  read: () => invoke<string | null>('clipboard_read_text'),
  write: (text) => invoke<void>('clipboard_write_text', { text }),
  writePrimary: (text) => invoke<void>('primary_selection_write', { text }),
};

let current: ClipboardText = system;

/** A clipboard of a check's own in place of the system's (the self-test, the dev harness); null: the system's again. */
export function useClipboardForChecks(clipboard: ClipboardText | null): void {
  current = clipboard ?? system;
}

/**
 * The Mac pastes natively (src-tauri/src/clipboard.rs `native_paste`): macOS may ask the user before an app reads
 * another app's pasteboard ("Allow Paste"), but never at a native paste, as Cmd+V's. A check's own clipboard
 * (`useClipboardForChecks`) is read as everywhere.
 */
function nativePaste(): boolean {
  return ON_MAC && current === system;
}

/** How long a native paste's paste event may take to reach its target before the paste counts as not made. */
const NATIVE_PASTE_WAIT_MS = 1000;

/**
 * Pastes the clipboard into `target`, an element of the page that takes text (a pane's xterm textarea, a text
 * field), as the Mac's Cmd+V does: `target` gets the keyboard, then AppKit's paste. Whether it was sent so (on
 * the Mac); elsewhere false, and the caller reads the clipboard itself. AppKit pastes where the keyboard is when
 * WebKit runs it, a moment later: when `target` could not take the keyboard, nothing is sent, and when its paste
 * event has not come within NATIVE_PASTE_WAIT_MS (the keyboard went elsewhere meanwhile, the view took no
 * `paste:`), `notice` says so.
 */
export function pasteNatively(target: HTMLElement | null | undefined, notice: (text: string) => void = () => {}): boolean {
  if (!nativePaste() || !target) return false;
  target.focus();
  if (document.activeElement !== target) {
    notice('Not pasted: the keyboard could not be put where the paste goes');
    return true;
  }
  let arrived = false;
  const heard = () => { arrived = true; };
  target.addEventListener('paste', heard, { capture: true, once: true });
  setTimeout(() => {
    target.removeEventListener('paste', heard, { capture: true });
    if (!arrived) notice('Not pasted: the paste did not arrive');
  }, NATIVE_PASTE_WAIT_MS);
  invoke('native_paste').catch(warnWith('clipboard', 'Could not paste:'));
  return true;
}

/** The clipboard's text; null when it holds none. */
export function readClipboard(): Promise<string | null> {
  return current.read();
}

/** Writes `text` to the clipboard. A failure copies nothing, and is logged. */
export function copyText(text: string, what = 'copy'): void {
  current.write(text).catch(warnWith('clipboard', `Could not ${what}:`));
}

/** Makes `text` Linux's primary selection (nothing elsewhere: the command does nothing there). A failure is logged. */
export function copyPrimary(text: string, what = 'copy'): void {
  current.writePrimary?.(text).catch(warnWith('clipboard', `Could not ${what} to the primary selection:`));
}

/**
 * The clipboard's text pasted into a pane, as typed (xterm's paste: bracketed when the program asks, then
 * the pane's input with its flow control, progress and key order), asking first when it is more than one line
 * and the program has not asked for bracketed paste (paste-warning.ts: on the Mac, at the native paste's paste
 * event). An empty clipboard pastes nothing. A failure to read it (another program holds the clipboard, its
 * text is too big) is logged, and `notice` tells the pane, which shows it in its strip.
 */
export function pasteClipboard(terminal: Pick<Terminal, 'paste'> & { textarea?: HTMLElement; modes: Pick<Terminal['modes'], 'bracketedPasteMode'> }, notice: (text: string) => void = () => {}): Promise<void> {
  if (pasteNatively(terminal.textarea, notice)) return Promise.resolve();
  return readClipboard().then(async (text) => {
    if (text) await pasteChecked(terminal, text);
  }, (e: unknown) => {
    warnWith('clipboard', 'Could not paste:')(e);
    notice(`Not pasted: ${e instanceof Error ? e.message : String(e)}`);
  });
}

/**
 * Copies a pane's selection: its rectangle selection (`rectText`, from the
 * selection cursor) if it has one, else the terminal's selection, which is
 * then cleared. Whether there was anything to copy.
 */
export function copySelection(rectText: string | null, terminal: Pick<Terminal, 'hasSelection' | 'getSelection' | 'clearSelection'>): boolean {
  if (rectText !== null) {
    copyText(rectText);
    return true;
  }
  if (!terminal.hasSelection()) return false;
  copyText(terminal.getSelection());
  terminal.clearSelection();
  return true;
}
