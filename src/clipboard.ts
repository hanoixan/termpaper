/**
 * The system clipboard's text, read and written through Termpaper itself (src-tauri/src/clipboard.rs),
 * never through the engine's clipboard API: its read asks for a permission in the engine's own prompt
 * (reference/designs/no-browser-surface.md). One rule for copying from a pane: Ctrl+C, the selection
 * cursor and the pane menu's Copy; and for pasting into one: the pane menu's Paste.
 */
import type { Terminal } from '@xterm/xterm';
import { invoke } from './invoke';
import { warnWith } from './log';

/** A clipboard's text: the system's, or a check's own (`useClipboardForChecks`). */
interface ClipboardText {
  /** Its text; null when it holds none. */
  read(): Promise<string | null>;
  write(text: string): Promise<void>;
}

const system: ClipboardText = {
  read: () => invoke<string | null>('clipboard_read_text'),
  write: (text) => invoke<void>('clipboard_write_text', { text }),
};

let current: ClipboardText = system;

/** A clipboard of a check's own in place of the system's (the self-test, the dev harness); null: the system's again. */
export function useClipboardForChecks(clipboard: ClipboardText | null): void {
  current = clipboard ?? system;
}

/** The clipboard's text; null when it holds none. */
export function readClipboard(): Promise<string | null> {
  return current.read();
}

/** Writes `text` to the clipboard. A failure copies nothing, and is logged. */
export function copyText(text: string, what = 'copy'): void {
  current.write(text).catch(warnWith('clipboard', `Could not ${what}:`));
}

/**
 * The clipboard's text pasted into a pane, as typed (xterm's paste: bracketed when the program asks, then
 * the pane's input with its flow control, progress and key order). An empty clipboard pastes nothing; a
 * failure to read it is logged.
 */
export function pasteClipboard(terminal: Pick<Terminal, 'paste'>): Promise<void> {
  return readClipboard().then((text) => {
    if (text) terminal.paste(text);
  }, warnWith('clipboard', 'Could not paste:'));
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
