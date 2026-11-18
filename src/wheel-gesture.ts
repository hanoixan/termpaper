/**
 * A wheel gesture belongs to where it began (RFC 7.4: only turns the user makes over a page are offered to it).
 * A spun wheel, a free-spinning one above all, goes on sending turns after the finger has left it: turns that
 * began over text (at the bottom, where nothing scrolls) would otherwise reach a page the pointer is then put on,
 * one after another until the spin dies. Turns closer together than WHEEL_GESTURE_GAP_MS are one gesture; it
 * belongs to what was under its first turn, as the engine's own scrolling latches to its first scroller.
 */

/** Turns closer together than this are one gesture. */
const WHEEL_GESTURE_GAP_MS = 300;

interface WheelGesture {
  /** The gesture's number: a new one after a pause of WHEEL_GESTURE_GAP_MS. */
  readonly id: number;
  /** Whether this turn began it. */
  readonly first: boolean;
  /** What its first turn was dispatched to. */
  readonly origin: EventTarget | null;
}

let lastAt = -Infinity;
let current: { id: number; origin: EventTarget | null } = { id: 0, origin: null };
const known = new WeakMap<Event, WheelGesture>();

function note(e: Event): WheelGesture {
  const had = known.get(e);
  if (had) return had;
  // The turn's own time, not its dispatch: turns the engine queued behind a busy page arrive late, but close together.
  const at = e.timeStamp;
  const first = !(at - lastAt <= WHEEL_GESTURE_GAP_MS && at >= lastAt);
  lastAt = at;
  if (first) current = { id: current.id + 1, origin: e.target };
  const gesture = { id: current.id, first, origin: current.origin };
  known.set(e, gesture);
  return gesture;
}

let listening = false;

/** Hear every wheel turn of `win` first, wherever it lands (the mini split, the tab bar, a page's shield). */
export function watchWheelGestures(win: Window = window): void {
  if (listening) return;
  listening = true;
  win.addEventListener('wheel', note, { capture: true, passive: true });
}

/** The gesture a wheel turn belongs to. */
export function wheelGesture(e: Event): WheelGesture {
  return note(e);
}

/**
 * Tests only: forget the gestures so far.
 * @internal Exported for its tests.
 */
export function resetWheelGestures(): void {
  lastAt = -Infinity;
  current = { id: 0, origin: null };
}
