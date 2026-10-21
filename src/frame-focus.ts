/**
 * Pages get the keyboard only from the user (RFC 11.3). A page's own script
 * can focus an element of its own document (`input.focus()`), which focuses
 * its frame in the terminal's document: a line feed item posing as a `sudo`
 * prompt would then catch what the user was typing. So a frame that gains
 * focus keeps it only when:
 * - the pointer is over it (pointerover on the frame), so a click put it there;
 * - the terminal itself just moved focus there (a nav key, a press on a
 *   canvas's interactive cell): `expectFrameFocus`;
 * - it had the keyboard already and nothing else in the document took it
 *   since (the window lost focus and got it back).
 * Otherwise the element that had the keyboard before gets it back, and the
 * frame's own focus listeners never hear of it.
 */

/**
 * How often the active element is checked as well: Chromium fires no focus
 * events while the window is in the background, yet a frame's script can
 * still make it the active element, which has the keyboard once the window
 * is brought forward.
 */
export const POLL_MS = 250;

/** How long after `expectFrameFocus` the frame's focus counts as the terminal's: out-of-process frames focus asynchronously. */
export const EXPECT_MS = 1000;

interface Guard {
  hovered: HTMLIFrameElement | null;
  granted: HTMLIFrameElement | null;
  /** The last element other than a frame to have the keyboard: where it goes back to. */
  before: HTMLElement | null;
  expected: WeakMap<HTMLIFrameElement, number>;
  /** Where the keyboard goes when nothing had it before: the frame's pane's terminal. */
  fallback: WeakMap<HTMLIFrameElement, () => void>;
  blocked: number;
}

const guards = new WeakMap<Document, Guard>();
let clock: () => number = () => performance.now();

/** Tests only. */
export function setFrameFocusClock(now: () => number): void {
  clock = now;
}

function guardOf(doc: Document): Guard {
  let guard = guards.get(doc);
  if (guard) return guard;
  const g: Guard = { hovered: null, granted: null, before: null, expected: new WeakMap(), fallback: new WeakMap(), blocked: 0 };
  guard = g;
  guards.set(doc, g);
  doc.addEventListener('pointerover', (e) => {
    // Only the parent's own events reach here: a page cannot dispatch events in this document.
    if (e.target instanceof HTMLIFrameElement) g.hovered = e.target;
  }, true);
  doc.addEventListener('pointerout', (e) => {
    if (e.target === g.hovered) g.hovered = null;
  }, true);
  /** Whether `frame` may have the keyboard now; granting it if so. */
  const allowed = (frame: HTMLIFrameElement): boolean => {
    const expectedAt = g.expected.get(frame);
    g.expected.delete(frame);
    const expected = expectedAt !== undefined && clock() - expectedAt <= EXPECT_MS;
    if (g.granted === frame || g.hovered === frame || expected) {
      g.granted = frame;
      return true;
    }
    return false;
  };
  const turnBack = (frame: HTMLIFrameElement): void => {
    g.blocked++;
    const back = g.before;
    const fallback = g.fallback.get(frame);
    if (back && back.isConnected) back.focus();
    else if (fallback) fallback();
    else frame.blur();
  };
  // Capture on the document runs before the frame's own focus listeners.
  doc.addEventListener('focus', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLIFrameElement)) {
      if (target instanceof HTMLElement) g.before = target;
      g.granted = null;
      return;
    }
    if (allowed(target)) return;
    e.stopImmediatePropagation();
    e.stopPropagation();
    turnBack(target);
  }, true);
  doc.defaultView?.setInterval(() => {
    const active = doc.activeElement;
    if (active instanceof HTMLIFrameElement) {
      if (!allowed(active)) turnBack(active);
    } else if (active instanceof HTMLElement && active !== doc.body) {
      g.before = active;
    }
  }, POLL_MS);
  return guard;
}

/** Install the guard on a document (once; every frame placed in it is covered). */
export function guardFrameFocus(doc: Document = document): void {
  guardOf(doc);
}

/** Guard `frame`'s document; `fallback` takes the keyboard back when nothing had it before (its pane's terminal). */
export function guardFrame(frame: HTMLIFrameElement, fallback?: () => void): void {
  const g = guardOf(frame.ownerDocument);
  if (fallback) g.fallback.set(frame, fallback);
}

/** The terminal is about to give `frame` the keyboard itself (a nav key, a press on a canvas page). */
export function expectFrameFocus(frame: HTMLIFrameElement): void {
  guardOf(frame.ownerDocument).expected.set(frame, clock());
}

/** Focus attempts the guard turned back, in this document. */
export function blockedFrameFocus(doc: Document = document): number {
  return guardOf(doc).blocked;
}

/**
 * The frame whose page posted from `source`, if that frame has the keyboard;
 * null otherwise. A page's keyboard shortcuts (`_nav_key`) count only from a
 * page the user is typing into: any other page could post them at load.
 */
export function focusedFrameOf(source: MessageEventSource | null, doc: Document = document): HTMLIFrameElement | null {
  const active = doc.activeElement;
  if (!source || !(active instanceof HTMLIFrameElement) || active.contentWindow !== source) return null;
  return active;
}
