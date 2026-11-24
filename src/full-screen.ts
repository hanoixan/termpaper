/**
 * Full screen mode (Settings' Hide menu bar when maximized): while it is on and the window is maximized (on
 * the Mac, in macOS's full screen or zoomed to fill the screen), the bar at the window's top (its tabs, the
 * new tab and new window buttons, window sets, the gear, the window buttons) is hidden, and the panes have
 * its room: only their own bars are at the top.
 *
 * The mouse at the top edge of the page for REVEAL_MS shows the bar again, sliding in over the panes (their
 * size does not change); it slides out again once the mouse has been out of it for HIDE_MS (a list or menu
 * of its own counts as in it). There is no key for it: the top edge alone shows it.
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

/** The bar's lists and menus that are its own while they show (its new tab list, its shell picker). */
const BAR_POPUPS = '#titlebar-new-dropdown.open, .shell-picker';

export class FullScreen {
  private on = false;
  private maximized = false;
  private hidden = false;
  private shown = false;
  private revealTimer: ReturnType<typeof setTimeout> | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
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

  /** Whether the bar hides now, and whether it shows over the panes. */
  get state(): { hidden: boolean; shown: boolean } {
    return { hidden: this.hidden, shown: this.shown };
  }

  private update(): void {
    const hidden = this.on && this.maximized;
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    this.show(false);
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
    if (!this.hidden || this.shown) return;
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
    if (this.bar.matches(':hover')) return;
    if (this.doc.querySelector(BAR_POPUPS)) {
      this.hideTimer = setTimeout(() => this.hideUnlessHeld(), HIDE_MS);
      return;
    }
    this.show(false);
  }
}
