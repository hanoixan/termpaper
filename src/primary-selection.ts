/**
 * Linux's primary selection in a pane (reference/designs/no-browser-surface.md): what is selected in the
 * terminal becomes the primary selection, and a middle click pastes it through the pane's own paste
 * (xterm's: bracketed when the program asks, then the pane's input with its flow control and progress),
 * asking first before more than one line where the program has not asked for bracketed paste (paste-warning.ts).
 * WebKitGTK would paste it into xterm's helper textarea itself, past all of that: the click's mouseup is
 * prevented, which keeps it from doing so. While the program takes mouse reports a middle click is the
 * program's; Shift+middle click pastes. Windows and macOS have no primary selection: nothing is wired.
 */
import type { Terminal } from '@xterm/xterm';
import { invoke } from './invoke';
import { warnWith } from './log';
import { pasteChecked } from './paste-warning';

let enabled = false;

/** Whether this window has a primary selection (window_platform, at start). */
export function setPrimarySelection(on: boolean): void {
  enabled = on;
}

/** Whether this window has a primary selection: Linux's (OSC 52's `p` goes there too, osc52.ts). */
export function primarySelectionHere(): boolean {
  return enabled;
}

export function wirePrimarySelection(terminal: Terminal, container: HTMLElement, signal: AbortSignal): void {
  if (!enabled) return;
  const selecting = terminal.onSelectionChange(() => {
    const text = terminal.getSelection();
    if (text) invoke('primary_selection_write', { text }).catch(warnWith('clipboard', 'Could not set the primary selection:'));
  });
  signal.addEventListener('abort', () => selecting.dispose());
  container.addEventListener('mouseup', (e) => {
    if (e.button !== 1) return;
    e.preventDefault();
    if (terminal.modes.mouseTrackingMode !== 'none' && !e.shiftKey) return;
    invoke<string | null>('primary_selection_read')
      .then(async (text) => {
        if (text) await pasteChecked(terminal, text);
      })
      .catch(warnWith('clipboard', 'Could not paste the primary selection:'));
  }, { capture: true, signal });
}
