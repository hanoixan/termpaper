/**
 * A pane's pty resizes. Dragging a divider or the window resizes a pane many
 * times a second; only the last size of a burst goes to the pty, a short
 * moment after it (each resize makes the shell redraw). A change of both
 * width and height goes as two resizes. A failure is logged, not left unhandled.
 * `settled` says when the size asked for has reached the pty, for a pane that
 * holds its input until then (split-view, on Windows).
 */
import { invoke } from './invoke';
import { hasExited } from './process-exit';
import { log, warnWith } from './log';

/**
 * How long a pane's size must hold before it goes to the pty.
 * @internal Exported for its tests.
 */
export const RESIZE_DEBOUNCE_MS = 50;
/**
 * The longest a pane holds its input for a resize on its way (see split-view): a divider dragged for
 * seconds sends no size until it stops, and a program waiting on a reply (the Python client's wait 2 s)
 * should not wait on the drag.
 */
export const INPUT_HOLD_MAX_MS = 500;

/** The pty's pixel size is a u16 (winsize ws_xpixel, ws_ypixel): larger sizes are sent as this. */
const MAX_PTY_PIXELS = 65535;

interface PtySize {
  rows: number;
  cols: number;
  pixelWidth: number;
  pixelHeight: number;
}

interface PaneResizer {
  /** The pane's size changed: send it once it holds for RESIZE_DEBOUNCE_MS. */
  request(): void;
  /** Send the size now (the pane's first). */
  now(): void;
  /**
   * Resolves once the size asked for has gone to the pty and each resize sent for it has been
   * answered (applied, or failed); at once if none is waiting. Never rejects.
   */
  settled(): Promise<void>;
  dispose(): void;
}

/** Resizes session `sessionId`'s pty to `size()`, read when sent. */
export function paneResizer(sessionId: string, size: () => PtySize): PaneResizer {
  let timer: ReturnType<typeof setTimeout> | null = null;
  // Counts the pane's resizes: Rust applies the latest, whatever order they arrive in.
  let seq = 0;
  // The size asked for, until it has reached the pty: what `settled` waits on.
  let waiting: { promise: Promise<void>; done: () => void } | null = null;
  const wait = () => {
    if (!waiting) {
      let done!: () => void;
      const promise = new Promise<void>((resolve) => { done = resolve; });
      waiting = { promise, done };
    }
  };
  const reached = (sent: Promise<unknown>[]) => {
    const w = waiting;
    waiting = null;
    if (w) Promise.allSettled(sent).then(() => w.done()).catch(warnWith('resize', 'a resize did not settle:'));
  };
  const cancel = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  let last: { rows: number; cols: number } | null = null;
  const resize = (rows: number, cols: number, pixelWidth: number, pixelHeight: number): Promise<unknown> =>
    invoke('resize_pty', {
      sessionId,
      seq: ++seq,
      rows,
      cols,
      pixelWidth: Math.min(pixelWidth, MAX_PTY_PIXELS),
      pixelHeight: Math.min(pixelHeight, MAX_PTY_PIXELS),
    }).catch((e) => log.warn('resize', 'resize_pty failed:', e));
  const send = () => {
    cancel();
    if (hasExited(sessionId)) return reached([]);
    const { rows, cols, pixelWidth, pixelHeight } = size();
    const sent: Promise<unknown>[] = [];
    // Both at once go as two, the width first at the old height: so ConPTY rewraps its lines as xterm
    // does (a torn-off pane taking its new window's size was a row off from it, src/app-test tearOff3Pane).
    if (last && last.rows !== rows && last.cols !== cols) sent.push(resize(last.rows, cols, pixelWidth, pixelHeight));
    sent.push(resize(rows, cols, pixelWidth, pixelHeight));
    last = { rows, cols };
    reached(sent);
  };
  return {
    request: () => {
      cancel();
      wait();
      timer = setTimeout(send, RESIZE_DEBOUNCE_MS);
    },
    now: send,
    settled: () => waiting?.promise ?? Promise.resolve(),
    dispose: () => {
      cancel();
      reached([]);
    },
  };
}
