/**
 * Under WSLg Termpaper turns WebKit's DMA-BUF renderer off (src-tauri/src/backend.rs: it hung the GPU), and on
 * the shared-memory path a terminal's WebGL drawing reaches the screen only when its canvas draws again: the
 * last drawing waits until something else draws (the owner's: keys, Delete and a selection each one behind in a
 * quiet shell; harness/checks/frame-shown.json). So there, each drawing of a terminal is followed by one more,
 * of a single row, in the next frame, which brings the one before to the screen. That one is followed by
 * nothing: one more drawing for each, never a loop, and nothing drawn while nothing changes.
 */

/** A listener's handle, as xterm's events give it. */
interface Listening {
  dispose(): void;
}
/** The rows a drawing covered, as xterm's render events tell them. */
export interface DrawnRows {
  start: number;
  end: number;
}
type OnDrawn = (listener: (rows?: DrawnRows) => void) => Listening;

/**
 * Listen to every drawing of `terminal`. xterm's public `onRender` fires only for drawings of new content: the ones
 * its renderer asks for itself (the focus and its blur, a selection, the cursor's blink) are "redraw only" and do not
 * fire it. Under WSLg such a drawing, unfollowed, waited for the next one: a click into a pane brought to the screen
 * the drawing before the focus (the faint cursor's, or none), and the focused cursor came only with a second click.
 * Its render service's `onRender` fires for each; where it cannot be reached, the public event.
 */
export function onEveryDrawing(terminal: { onRender: OnDrawn }, listener: (rows?: DrawnRows) => void): Listening {
  const service = (terminal as unknown as { _core?: { _renderService?: { onRender?: OnDrawn } } })._core?._renderService;
  return typeof service?.onRender === 'function' ? service.onRender(listener) : terminal.onRender(listener);
}

/** What a follow-up needs of a terminal: xterm's own. */
interface Drawn {
  refresh(start: number, end: number): void;
  readonly rows: number;
}

let on = false;

/** Turn the follow-up drawing on (the platform says frames show late) or off. */
export function setLateFrames(value: boolean): void {
  on = value;
}

/** Whether drawings are followed (the harness's reading). */
export function lateFramesOn(): boolean {
  return on;
}

const following = new WeakMap<Drawn, 'asked' | 'drawing'>();
/** Terminals written to since their follow-up was asked for: a drawing then is a change too, not only the follow-up. */
const written = new WeakSet<Drawn>();

/** `terminal` parsed output (its onWriteParsed). */
export function noteWritten(terminal: Drawn): void {
  if (on) written.add(terminal);
}

/**
 * `terminal` drew `rows` (its render service's onRender): unless that was a follow-up alone, one more drawing follows
 * in the next frame.
 */
export function followDrawing(terminal: Drawn, rows?: DrawnRows): void {
  if (!on) return;
  const state = following.get(terminal);
  if (state === 'drawing') {
    following.delete(terminal);
    // The follow-up itself (row 0 alone) is followed by nothing. One that drew new output with it, or that xterm
    // merged with another redraw (a click's focus asks for the whole viewport), drew more: a change like any.
    const more = rows !== undefined && (rows.start !== 0 || rows.end !== 0);
    if (!written.delete(terminal) && !more) return;
  }
  if (state === 'asked') return;
  written.delete(terminal);
  following.set(terminal, 'asked');
  requestAnimationFrame(() => {
    if (following.get(terminal) !== 'asked') return;
    following.set(terminal, 'drawing');
    try {
      terminal.refresh(0, 0);
    } catch {
      following.delete(terminal); // a terminal gone meanwhile
      return;
    }
    // A terminal whose drawing is paused (a hidden tab) or held draws nothing for the follow-up: the next frame
    // forgets it, so the drawing when it is shown again is followed as any (final review F5).
    requestAnimationFrame(() => {
      if (following.get(terminal) === 'drawing') following.delete(terminal);
    });
  });
}
