/**
 * Full screen mode (Settings' Hide menu bar when maximized): while it is on and the window is maximized (on
 * the Mac, in macOS's full screen or zoomed to fill the screen), the bar at the window's top (its tabs, the
 * new tab and new window buttons, window sets, the gear, the window buttons) is hidden, and the panes have
 * its room: only their own bars are at the top.
 *
 * The mouse at the top edge of the page for REVEAL_MS shows the bar again, sliding in over the panes (their
 * size does not change); it slides out again once the mouse has been out of it for HIDE_MS (a list or menu
 * of its own counts as in it). No key shows it by itself, but the keyboard in the bar does: the tab strip's
 * focus mode (Alt+Up from the top pane: BAR_KEYS_EVENT), or a control of the bar taking the keyboard (Tab
 * into the strip, the window sets or the gear). The bar shows at once and stays while the keyboard is in it,
 * and hides as soon as the keyboard leaves it for a pane (no HIDE_MS: that is the mouse's).
 *
 * In macOS's full screen the top edge is the system's: its menu bar comes down there (with the window's
 * title bar), and Termpaper's menus are in it (app-menu.ts), so the mouse there does not also slide the bar in
 * under it (`setSystemEdge`); the keyboard still shows it.
 *
 * In Windows' system frame DWM's caption buttons and its frame under the strip are taken off while the bar
 * hides (frame.rs `set_bar_hidden`): the bar shows Termpaper's own window buttons when it slides in.
 */
import { invoke } from './invoke';
import { warnWith } from './log';

/** How long the mouse rests at the top edge before the bar shows. */
const REVEAL_MS = 125;
/** How long the mouse is out of the shown bar before it hides again. */
const HIDE_MS = 1000;

/** The class on the document element while the bar hides, and while it shows over the panes. */
const HIDDEN = 'tp-bar-hidden';
const SHOWN = 'tp-bar-shown';
/** The class on the document element while the top edge is the system's (`setSystemEdge`). */
const SYSTEM_EDGE = 'tp-bar-edge-system';

/** The event tab-focus-mode.ts sends as the tab strip's focus mode starts (detail true) and ends (false). */
export const BAR_KEYS_EVENT = 'termpaper-bar-keys';

/**
 * The event that tells the page the window is in the system's full screen (detail true) or out of it, as
 * main.ts learns from the window: the dev harness's stand-in for macOS's (ui.systemFullScreen), which an
 * automatic run cannot enter without taking the focus.
 */
export const SYSTEM_FULL_SCREEN_EVENT = 'termpaper-system-full-screen';

/** The bar's lists and menus that are its own while they show (its new tab list, its shell picker). */
const BAR_POPUPS = '#titlebar-new-dropdown.open, .shell-picker';

export class FullScreen {
  private on = false;
  private maximized = false;
  /** The top edge is the system's (macOS's full screen): the mouse there does not show the bar. */
  private systemEdge = false;
  private hidden = false;
  private shown = false;
  private revealTimer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  /** The tab strip's focus mode is on (BAR_KEYS_EVENT). */
  private tabMode = false;
  /** The keyboard is in the bar: its focus mode, or one of its controls focused. */
  private keys = false;
  /** The last input was a key (not the mouse): a control focused now was reached from the keyboard. */
  private byKeys = false;
  /** The document's listening, until `dispose`. */
  private readonly listening = new AbortController();
  /** The strip at the top edge the mouse rests on. */
  private readonly edge: HTMLElement;

  constructor(private readonly bar: HTMLElement, private readonly doc: Document = document, private readonly tellApp = true) {
    this.edge = doc.createElement('div');
    this.edge.id = 'titlebar-reveal';
    this.edge.setAttribute('aria-hidden', 'true');
    doc.body.appendChild(this.edge);
    this.edge.addEventListener('mouseenter', () => this.atEdge(true));
    this.edge.addEventListener('mouseleave', () => this.atEdge(false));
    bar.addEventListener('mouseenter', () => this.inBar(true));
    bar.addEventListener('mouseleave', () => this.inBar(false));
    doc.addEventListener(BAR_KEYS_EVENT, (e) => {
      this.tabMode = (e as CustomEvent<boolean>).detail === true;
      this.keysMoved();
    }, { signal: this.listening.signal });
    // A control of the bar takes the keyboard by a key (Tab), not by the mouse (a press on a button focuses it
    // in some engines): which input came last.
    const { signal } = this.listening;
    doc.addEventListener(SYSTEM_FULL_SCREEN_EVENT, (e) => {
      const on = (e as CustomEvent<boolean>).detail === true;
      this.setSystemEdge(on);
      this.setMaximized(on);
    }, { signal });
    doc.addEventListener('keydown', () => { this.byKeys = true; }, { capture: true, signal });
    doc.addEventListener('pointerdown', () => { this.byKeys = false; }, { capture: true, signal });
    doc.addEventListener('mousedown', () => { this.byKeys = false; }, { capture: true, signal });
    bar.addEventListener('focusin', () => this.keysMoved());
    // Where the focus went is known once the blur is over.
    bar.addEventListener('focusout', () => setTimeout(() => this.keysMoved(), 0));
  }

  /** The keyboard came into the bar (or left it): shown at once while it is there, hidden as it leaves. */
  private keysMoved(): void {
    const active = this.doc.activeElement;
    const inBar = !!active && active !== this.doc.body && this.bar.contains(active);
    // A control focused by the mouse is the mouse's: the bar hides a second after it leaves, as ever.
    const keys = this.tabMode || (inBar && (this.byKeys || this.keys));
    if (keys === this.keys) return;
    this.keys = keys;
    if (!this.hidden) return;
    if (keys) this.show(true);
    // Left for a pane: hidden at once, unless the mouse or one of the bar's lists still holds it.
    else if (!this.bar.matches(':hover') && !this.doc.querySelector(BAR_POPUPS)) this.show(false);
  }

  /** Stops hearing the document (the bar's own listeners go with it). */
  dispose(): void {
    this.listening.abort();
    this.clear();
  }

  /** Settings' Hide menu bar when maximized. */
  setOn(on: boolean): void {
    this.on = on;
    this.update();
  }

  /** The window is maximized (or in full screen, or zoomed to fill the screen) or not. */
  setMaximized(on: boolean): void {
    this.maximized = on;
    this.update();
  }

  /** macOS's full screen (on) or not: its menu bar comes down at the top edge, so the bar does not. */
  setSystemEdge(on: boolean): void {
    if (on === this.systemEdge) return;
    this.systemEdge = on;
    this.doc.documentElement.classList.toggle(SYSTEM_EDGE, on);
    if (on && this.revealTimer !== null) {
      clearTimeout(this.revealTimer);
      this.revealTimer = null;
    }
  }

  /** Whether the bar hides now, whether it shows over the panes, and whether the keyboard holds it. */
  get state(): { hidden: boolean; shown: boolean; keys: boolean } {
    return { hidden: this.hidden, shown: this.shown, keys: this.keys };
  }

  private update(): void {
    const hidden = this.on && this.maximized;
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    // Hidden while the keyboard is in the bar: it shows for the keyboard at once.
    this.show(hidden && this.keys);
    this.doc.documentElement.classList.toggle(HIDDEN, hidden);
    // Windows' system frame: DWM's buttons and frame off while the bar hides (frame.rs); a no-op elsewhere.
    if (this.tellApp) invoke('window_bar_hidden', { hidden }).catch(warnWith('window', 'window_bar_hidden failed:'));
    // The panes have the bar's room, or give it back.
    this.doc.defaultView?.dispatchEvent(new Event('resize'));
  }

  private show(on: boolean): void {
    this.clear();
    if (on === this.shown) return;
    this.shown = on;
    this.doc.documentElement.classList.toggle(SHOWN, on);
  }

  private clear(): void {
    if (this.revealTimer !== null) clearTimeout(this.revealTimer);
    if (this.hideTimer !== null) clearTimeout(this.hideTimer);
    this.revealTimer = null;
    this.hideTimer = null;
  }

  /** The mouse came to the top edge (or left it): the bar shows after REVEAL_MS there. */
  private atEdge(on: boolean): void {
    if (!this.hidden || this.shown || this.systemEdge) return;
    if (!on) {
      this.clear();
      return;
    }
    this.revealTimer ??= setTimeout(() => {
      this.revealTimer = null;
      this.show(true);
    }, REVEAL_MS);
  }

  /** The mouse came into the shown bar (or left it): it hides after HIDE_MS out of it. */
  private inBar(on: boolean): void {
    if (!this.hidden || !this.shown) return;
    if (on) {
      this.clear();
      return;
    }
    this.hideTimer ??= setTimeout(() => this.hideUnlessHeld(), HIDE_MS);
  }

  /** Hides the shown bar, unless one of its own lists or menus shows: then later, once it is gone. */
  private hideUnlessHeld(): void {
    this.hideTimer = null;
    if (this.bar.matches(':hover') || this.keys) return;
    if (this.doc.querySelector(BAR_POPUPS)) {
      this.hideTimer = setTimeout(() => this.hideUnlessHeld(), HIDE_MS);
      return;
    }
    this.show(false);
  }
}
