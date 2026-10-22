/**
 * A pane's pty resizes. Dragging a divider or the window resizes a pane many
 * times a second; only the last size of a burst goes to the pty, a short
 * moment after it (each resize makes the shell redraw). A change of both
 * width and height goes as two resizes. A failure is logged, not left unhandled.
 */
import { invoke } from '@tauri-apps/api/core';
import { hasExited } from './process-exit';

/** How long a pane's size must hold before it goes to the pty. */
export const RESIZE_DEBOUNCE_MS = 50;

export interface PtySize {
  rows: number;
  cols: number;
  pixelWidth: number;
  pixelHeight: number;
}

export interface PaneResizer {
  /** The pane's size changed: send it once it holds for RESIZE_DEBOUNCE_MS. */
  request(): void;
  /** Send the size now (the pane's first). */
  now(): void;
  dispose(): void;
}

/** Resizes session `sessionId`'s pty to `size()`, read when sent. */
export function paneResizer(sessionId: string, size: () => PtySize): PaneResizer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Counts the pane's resizes: Rust applies the latest, whatever order they arrive in.
  let seq = 0;
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  let last: { rows: number; cols: number } | null = null;
  const resize = (rows: number, cols: number, pixelWidth: number, pixelHeight: number) => {
    invoke('resize_pty', {
      sessionId,
      seq: ++seq,
      rows,
      cols,
      pixelWidth: Math.min(pixelWidth, 65535),
      pixelHeight: Math.min(pixelHeight, 65535),
    }).catch((e) => console.warn('[RESIZE] resize_pty failed:', e));
  };
  const send = () => {
    cancel();
    if (hasExited(sessionId)) return;
    const { rows, cols, pixelWidth, pixelHeight } = size();
    // Both at once go as two, the width first at the old height: so ConPTY rewraps its lines as xterm
    // does (a torn-off pane taking its new window's size was a row off from it, src/app-test tearOff3Pane).
    if (last && last.rows !== rows && last.cols !== cols) resize(last.rows, cols, pixelWidth, pixelHeight);
    resize(rows, cols, pixelWidth, pixelHeight);
    last = { rows, cols };
  };
  return {
    request: () => {
      cancel();
      timer = setTimeout(send, RESIZE_DEBOUNCE_MS);
    },
    now: send,
    dispose: cancel,
  };
}
