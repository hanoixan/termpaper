/**
 * A wheel gesture belongs to where it began (RFC 7.4: only turns the user makes over a page are offered to it).
 * A spun wheel, a free-spinning one above all, goes on sending turns after the finger has left it: turns that
 * began over text (at the bottom, where nothing scrolls) would otherwise reach a page the pointer is then put on,
 * one after another until the spin dies. Turns closer together than WHEEL_GESTURE_GAP_MS are one gesture, unless
 * one turns the other way or rises again after they had been dying away (a new trackpad swipe during the last
 * one's momentum); it belongs to what was under its first turn, as the engine's own scrolling latches to its
 * first scroller, both ways: the page under it is offered all its turns, wherever the pointer goes, and no other is.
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
/** The last two turns' sizes and the last one's direction: momentum dies away; a new swipe rises again. */
let lastSize = 0;
let sizeBefore = 0;
let lastSign = 0;
let current: { id: number; origin: EventTarget | null } = { id: 0, origin: null };
const known = new WeakMap<Event, WheelGesture>();

function note(e: Event): WheelGesture {
  const had = known.get(e);
  if (had) return had;
  // The turn's own time, not its dispatch: turns the engine queued behind a busy page arrive late, but close together.
  const at = e.timeStamp;
  const w = e as Partial<WheelEvent>;
  const dy = Number(w.deltaY ?? 0) || Number(w.deltaX ?? 0);
  const size = Math.abs(dy);
  const sign = Math.sign(dy);
  // A new gesture: after a pause; a turn the other way; or a turn that rises well past the last after they had been
  // dying away (a new swipe begun during the last one's momentum, final review F4).
  const reversed = sign !== 0 && lastSign !== 0 && sign !== lastSign;
  const risen = lastSize < sizeBefore && size > lastSize * 1.5 && size - lastSize > 2;
  const first = !(at - lastAt <= WHEEL_GESTURE_GAP_MS && at >= lastAt) || reversed || risen;
  lastAt = at;
  sizeBefore = first ? 0 : lastSize;
  lastSize = size;
  if (sign !== 0) lastSign = sign;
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
  lastSize = 0;
  sizeBefore = 0;
  lastSign = 0;
  current = { id: 0, origin: null };
}
