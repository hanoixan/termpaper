/**
 * Copying from a pane: one rule for Ctrl+C, the selection cursor and the
 * pane menu's Copy.
 */
import type { Terminal } from '@xterm/xterm';
import { warnWith } from './log';

/** Writes `text` to the clipboard. A refusal (no permission, the window not focused) copies nothing, and is logged. */
export function copyText(text: string): void {
  navigator.clipboard.writeText(text).catch(warnWith('clipboard', 'Could not copy:'));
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
