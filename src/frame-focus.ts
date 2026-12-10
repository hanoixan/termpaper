/**
 * Pages get the keyboard only from the user (RFC 11.3). A page's own script
 * can focus an element of its own document (`input.focus()`), which focuses
 * its frame in the terminal's document: a line feed item posing as a `sudo`
 * prompt would then catch what the user was typing. So a frame that gains
 * focus keeps it only when:
 * - Termpaper itself just gave it the keyboard (`expectFrameFocus`): a press
 *   on the content's shield or a canvas page's interactive cell, Alt+Up, the
 *   maximize toggle. These are the terminal's own events, in its document:
 *   a page never sees the press that grants it;
 * - it had the keyboard already and nothing else took it since (the window
 *   lost focus and got it back).
 * The pointer being over a frame grants nothing: the page sees its own
 * pointer, and could focus itself whenever it rests there. A frame turned
 * back gives the keyboard to whatever had it before, another frame included,
 * and its own focus listeners never hear of it.
 */

import { trustedInput } from './trusted';

/**
 * How often the active element is checked as well: Chromium fires no focus
 * events while the window is in the background, yet a frame's script can
 * still make it the active element, which has the keyboard once the window
 * is brought forward.
 */
export const POLL_MS = 250;

/**
 * How long after `expectFrameFocus` the frame's focus counts as the terminal's: out-of-process frames focus asynchronously.
 * @internal Exported for its tests.
 */
export const EXPECT_MS = 1000;

/**
 * How long the user's press holds the keyboard for its frame against a move back with no act of the user's.
 * A press that activates the window is the case: the window's focus reaches the webview after the press gave the
 * frame the keyboard (Tauri focuses the webview on the window's focus, a programmatic move in WebView2), and it
 * restores the element focused before, the pane's terminal. The frame is given the keyboard again, once.
 * @internal Exported for its tests.
 */
export const HOLD_MS = 1000;

interface Hold {
  frame: HTMLIFrameElement;
  until: number;
  /** Gives the frame the keyboard again, as the press did (its pane's own grant). */
  regrant: () => void;
}

interface Guard {
  granted: HTMLIFrameElement | null;
  /** The user's press that gave a frame the keyboard, while it holds (HOLD_MS). */
  hold: Hold | null;
  /** The last element to have the keyboard rightly (the terminal, or a granted frame): where it goes back to. */
  before: HTMLElement | null;
  expected: WeakMap<HTMLIFrameElement, number>;
  /** Where the keyboard goes when nothing had it before: the frame's pane's terminal. */
  fallback: WeakMap<HTMLIFrameElement, () => void>;
  blocked: number;
}

const guards = new WeakMap<Document, Guard>();
let clock: () => number = () => performance.now();

/**
 * Tests only.
 * @internal Exported for its tests.
 */
export function setFrameFocusClock(now: () => number): void {
  clock = now;
}

function guardOf(doc: Document): Guard {
  const existing = guards.get(doc);
  if (existing) return existing;
  const g: Guard = { granted: null, hold: null, before: null, expected: new WeakMap(), fallback: new WeakMap(), blocked: 0 };
  guards.set(doc, g);
  /** Whether `frame` may have the keyboard now; granting it if so. */
  const allowed = (frame: HTMLIFrameElement): boolean => {
    const expectedAt = g.expected.get(frame);
    g.expected.delete(frame);
    const expected = expectedAt !== undefined && clock() - expectedAt <= EXPECT_MS;
    if (g.granted === frame || expected) {
      g.granted = frame;
      g.before = frame;
      return true;
    }
    return false;
  };
  const turnBack = (frame: HTMLIFrameElement): void => {
    g.blocked++;
    const back = g.before;
    const fallback = g.fallback.get(frame);
    if (back && back !== frame && back.isConnected) back.focus();
    else if (fallback) fallback();
    else frame.blur();
  };
  // The user's own next act (a press, a key in this document) ends a hold: the keyboard goes where it takes it.
  const userAct = (e: Event) => { if (trustedInput(e)) g.hold = null; };
  doc.addEventListener('pointerdown', userAct, true);
  doc.addEventListener('keydown', userAct, true);
  // Capture on the document runs before the frame's own focus listeners.
  doc.addEventListener('focus', (e) => {
    const target = e.target;
    if (!(target instanceof HTMLIFrameElement)) {
      if (target instanceof HTMLElement) g.before = target;
      g.granted = null;
      const hold = g.hold;
      g.hold = null;
      // The keyboard moved off a frame the user's press just gave it, by no act of the user's: back to the frame.
      if (hold && hold.frame !== target && hold.frame.isConnected && clock() <= hold.until) {
        doc.defaultView?.setTimeout(() => {
          if (doc.activeElement !== hold.frame && hold.frame.isConnected) hold.regrant();
        }, 0);
      }
      return;
    }
    if (allowed(target)) return;
    e.stopImmediatePropagation();
    e.stopPropagation();
    turnBack(target);
  }, true);
  const view = doc.defaultView;
  const poll = view?.setInterval(() => {
    // The document's own window's element classes, not the global ones: the check outlives a test's
    // environment (jsdom's globals go before its timers do).
    const { HTMLIFrameElement: FrameClass, HTMLElement: ElementClass } = view;
    // A document whose window has gone (a test's environment torn down first) has nothing to guard.
    if (typeof FrameClass !== 'function' || typeof ElementClass !== 'function') return;
    const active = doc.activeElement;
    if (active instanceof FrameClass) {
      if (!allowed(active)) turnBack(active);
    } else if (active === doc.body || !active) {
      // Something else took the keyboard (a press on chrome that cannot take focus leaves it on the body):
      // the frame that had it must be given it again, not take it back by itself.
      g.granted = null;
    } else if (active instanceof ElementClass) {
      g.before = active;
      g.granted = null;
    }
  }, POLL_MS);
  // The page going away ends the check, and the guard with it.
  view?.addEventListener('pagehide', () => {
    view.clearInterval(poll);
    guards.delete(doc);
  }, { once: true });
  return g;
}

/** Guard `frame`'s document; `fallback` takes the keyboard back when nothing had it before (its pane's terminal). */
export function guardFrame(frame: HTMLIFrameElement, fallback?: () => void): void {
  const g = guardOf(frame.ownerDocument);
  if (fallback) g.fallback.set(frame, fallback);
}

/**
 * Termpaper is about to give `frame` the keyboard itself (a press on it, a nav key): the only grant. For the
 * user's press, `regrant` gives it again should the keyboard move back with no act of the user's (HOLD_MS).
 */
export function expectFrameFocus(frame: HTMLIFrameElement, regrant?: () => void): void {
  const g = guardOf(frame.ownerDocument);
  g.expected.set(frame, clock());
  if (regrant) g.hold = { frame, until: clock() + HOLD_MS, regrant };
}

/** The keyboard leaves the frame by Termpaper's own act (Escape in the page, its content gone): no hold brings it back. */
export function releaseFrameHold(doc: Document = document): void {
  guardOf(doc).hold = null;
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
