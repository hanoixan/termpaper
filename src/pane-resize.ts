/**
 * A pane's pty resizes. Dragging a divider or the window resizes a pane many
 * times a second; only the last size of a burst goes to the pty, a short
 * moment after it (each resize makes the shell redraw). A failure is logged,
 * not left unhandled.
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
  const send = () => {
    cancel();
    if (hasExited(sessionId)) return;
    const { rows, cols, pixelWidth, pixelHeight } = size();
    invoke('resize_pty', {
      sessionId,
      seq: ++seq,
      rows,
      cols,
      pixelWidth: Math.min(pixelWidth, 65535),
      pixelHeight: Math.min(pixelHeight, 65535),
    }).catch((e) => console.warn('[RESIZE] resize_pty failed:', e));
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
