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
 * On the Mac the very top of the screen is often the system's: in macOS's full screen its menu bar comes down
 * there (with the window's title bar), and in a zoom that fills the screen with the menu bar set to hide
 * itself it comes down over the window; the page never hears the mouse there. While the bar hides the app
 * watches for that menu bar (src-tauri/src/menu_bar.rs: MENU_BAR_EVENT): as it comes down over the window
 * the bar slides in at once, directly under it (and the full screen's title bar), and stays while it is
 * down; once it has gone up the bar hides as the mouse's does, a second after the mouse is out of it.
 *
 * In macOS's full screen the app can put the bar in the full screen title bar's own window (an accessory of it,
 * src-tauri/src/full_screen_bar.rs): macOS keeps its menu bar and title bar down while the pointer is on it, so
 * they, the bar and the bar's dropdowns come down, stay and go up together. The accessory is a transparent view
 * over the place the page draws its bar at, handing the mouse (moves, presses, drags, the wheel) on to the page,
 * so the bar under it works as anywhere else. The app tells the page when it is there
 * (BAR_ACCESSORY_APP_EVENT), and reads of the menu bar's place (MENU_BAR_APP_EVENT) then come from it: `down`
 * while the accessory shows, `top` its top (negative while it slides in or out above the page's top). The bar
 * then follows the accessory exactly, with no slide of its own: at `top` at each reading, shown while it is
 * down and hidden as soon as it is up (the bars go up together; no second's hold for the mouse, whose hover
 * the forwarded events can leave stale). The keyboard in the bar holds it once the accessory is up, at the
 * top as anywhere else.
 * While it is, the + and [+] lists open as native macOS menus (native-menu.ts): one of them open holds the bar
 * shown like the HTML list does.
 *
 * In Windows' system frame DWM's caption buttons and its frame under the strip are taken off while the bar
 * hides (frame.rs `set_bar_hidden`): the bar shows Termpaper's own window buttons when it slides in.
 */
import { invoke } from './invoke';
import { warnWith } from './log';
import { popupOpen } from './native-menu';

/** How long the mouse rests at the top edge before the bar shows. */
const REVEAL_MS = 125;
/** How long the mouse is out of the shown bar before it hides again. */
const HIDE_MS = 1000;

/** The class on the document element while the bar hides, and while it shows over the panes. */
const HIDDEN = 'tp-bar-hidden';
const SHOWN = 'tp-bar-shown';
/** The class on the document element while the bar shows under macOS's menu bar, and how far down it is. */
const UNDER_MENU = 'tp-bar-under-menu';
const UNDER_VAR = '--tp-bar-under';
/** The class on the document element while the bar is in the full screen title bar's window: no slide of its own. */
const ACCESSORY = 'tp-bar-accessory';

/** The event tab-focus-mode.ts sends as the tab strip's focus mode starts (detail true) and ends (false). */
export const BAR_KEYS_EVENT = 'termpaper-bar-keys';

/**
 * The event that tells the page the window is in the system's full screen (detail true) or out of it, as
 * window/chrome.ts learns from the window: the dev harness's stand-in for macOS's (ui.systemFullScreen), which an
 * automatic run cannot enter without taking the focus.
 */
export const SYSTEM_FULL_SCREEN_EVENT = 'termpaper-system-full-screen';

/**
 * The event that tells the page macOS's menu bar came down over the window's top (detail `{ down: true, top }`,
 * `top` in CSS px from the page's top to the bottom of what came down: the menu bar, and in full screen the
 * window's title bar under it) or went up again (`{ down: false }`). window/chrome.ts sends it as the app tells
 * (MENU_BAR_APP_EVENT); the dev harness's ui.systemMenuBar stands in for it, as an automatic run cannot
 * move the mouse to the screen's top.
 */
export const MENU_BAR_EVENT = 'termpaper-menu-bar';

/** The app's event (src-tauri/src/menu_bar.rs `EVENT`): `top` and `height` in points, the page's height. */
export const MENU_BAR_APP_EVENT = 'window-menu-bar';

/** The app's event (src-tauri/src/full_screen_bar.rs): the bar is in the full screen title bar's window (`attached`) or not. */
export const BAR_ACCESSORY_APP_EVENT = 'window-bar-accessory';

/**
 * The event that tells the page the bar is in the title bar's window (detail true) or not (false): window/chrome.ts sends
 * it as the app tells (BAR_ACCESSORY_APP_EVENT); the dev harness's ui.barAccessory stands in for it.
 */
export const BAR_ACCESSORY_EVENT = 'termpaper-bar-accessory';

/** What MENU_BAR_EVENT tells. */
interface MenuBar {
  down: boolean;
  /**
   * CSS px from the page's top to the bottom of the menu bar (and full screen's title bar); 0 when up. From the
   * full screen title bar's accessory, its top: negative while it slides above the page's top.
   */
  top: number;
}

/**
 * The app's reading (MENU_BAR_APP_EVENT: `top` and the page's `height` in points) in the page's CSS px, the page
 * `innerHeight` CSS px high (points and CSS px differ by the page's zoom). `top` keeps its sign: the accessory's
 * is negative while it slides (FullScreen takes negatives as 0 outside the accessory).
 */
export function menuBarInPage(reading: { down?: unknown; top?: unknown; height?: unknown }, innerHeight: number): MenuBar {
  const down = reading.down === true;
  const top = typeof reading.top === 'number' && Number.isFinite(reading.top) ? reading.top : 0;
  const height = typeof reading.height === 'number' && reading.height > 0 ? reading.height : 0;
  const scale = height > 0 && innerHeight > 0 ? innerHeight / height : 1;
  // `+ 0`: a small negative rounds to -0, which is 0.
  return { down, top: down ? Math.round(top * scale) + 0 : 0 };
}

/** The bar's lists and menus that are its own while they show (its new tab list, its shell picker). */
const BAR_POPUPS = '#titlebar-new-dropdown.open, .shell-picker';

export class FullScreen {
  private on = false;
  private maximized = false;
  /** macOS's menu bar is down over the window's top (MENU_BAR_EVENT). */
  private menuDown = false;
  /** How far down the shown bar is (CSS px): under macOS's menu bar (the accessory's top: negative while it slides), else 0. */
  private under = 0;
  /** The mouse is in the bar (its mouseenter and mouseleave). */
  private mouseIn = false;
  /** The bar is in the full screen title bar's window (BAR_ACCESSORY_EVENT): its lists open as native menus. */
  private inAccessory = false;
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
  /** The document's and the bar's listening, until `dispose`. */
  private readonly listening = new AbortController();
  /** The strip at the top edge the mouse rests on. */
  private readonly edge: HTMLElement;

  constructor(private readonly bar: HTMLElement, private readonly doc: Document = document, private readonly tellApp = true) {
    this.edge = doc.createElement('div');
    this.edge.id = 'titlebar-reveal';
    this.edge.setAttribute('aria-hidden', 'true');
    doc.body.appendChild(this.edge);
    const { signal } = this.listening;
    this.edge.addEventListener('mouseenter', () => this.atEdge(true), { signal });
    this.edge.addEventListener('mouseleave', () => this.atEdge(false), { signal });
    bar.addEventListener('mouseenter', () => {
      this.mouseIn = true;
      this.inBar(true);
    }, { signal });
    bar.addEventListener('mouseleave', () => {
      this.mouseIn = false;
      this.inBar(false);
    }, { signal });
    doc.addEventListener(BAR_KEYS_EVENT, (e) => {
      this.tabMode = (e as CustomEvent<boolean>).detail === true;
      this.keysMoved();
    }, { signal });
    doc.addEventListener(SYSTEM_FULL_SCREEN_EVENT, (e) => {
      this.setMaximized((e as CustomEvent<boolean>).detail === true);
    }, { signal });
    doc.addEventListener(BAR_ACCESSORY_EVENT, (e) => {
      this.setAccessory((e as CustomEvent<boolean>).detail === true);
    }, { signal });
    doc.addEventListener(MENU_BAR_EVENT, (e) => {
      const bar = (e as CustomEvent<Partial<MenuBar> | null>).detail;
      this.setMenuBar(bar?.down === true, typeof bar?.top === 'number' ? bar.top : 0);
    }, { signal });
    // A control of the bar takes the keyboard by a key (Tab), not by the mouse (a press on a button focuses it
    // in some engines): which input came last.
    doc.addEventListener('keydown', () => { this.byKeys = true; }, { capture: true, signal });
    doc.addEventListener('pointerdown', () => { this.byKeys = false; }, { capture: true, signal });
    doc.addEventListener('mousedown', () => { this.byKeys = false; }, { capture: true, signal });
    bar.addEventListener('focusin', () => this.keysMoved(), { signal });
    // Where the focus went is known once the blur is over.
    bar.addEventListener('focusout', () => setTimeout(() => { if (!signal.aborted) this.keysMoved(); }, 0), { signal });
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
    // In the full screen title bar's window, down: it stays with the accessory (hidden as that goes up).
    else if (this.inAccessory && this.menuDown) return;
    // Left for a pane: hidden at once, unless the mouse or one of the bar's lists still holds it. Held by a
    // list (a native menu too), it hides a second after the list is gone, as when the mouse leaves.
    else if (!this.bar.matches(':hover')) {
      if (this.doc.querySelector(BAR_POPUPS) || popupOpen()) this.hideTimer ??= setTimeout(() => this.hideUnlessHeld(), HIDE_MS);
      else this.show(false);
    }
  }

  /** Stops hearing the document and the bar, and takes the top edge's strip away. */
  dispose(): void {
    this.listening.abort();
    this.clear();
    this.edge.remove();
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

  /**
   * macOS's menu bar came down over the window's top (`down`, `top` CSS px from the page's top to its bottom,
   * full screen's title bar included) or went up. Down while the bar hides: the bar shows at once, under it,
   * and follows it down as it slides in. Up: the bar stays where it is while the mouse or the keyboard is in
   * it, and hides a second after the mouse is out of it, as the top edge's does. With the bar in the full
   * screen title bar's window (`followAccessory`) it follows the accessory instead.
   */
  setMenuBar(down: boolean, top = 0): void {
    this.menuDown = down;
    if (!this.hidden) return;
    if (this.inAccessory) {
      this.followAccessory(down, top);
      return;
    }
    if (down) {
      this.show(true);
      this.setUnder(Math.max(this.under, top, 0));
      return;
    }
    if (this.shown && this.hideTimer === null && !this.mouseIn && !this.bar.matches(':hover')) {
      this.hideTimer = setTimeout(() => this.hideUnlessHeld(), HIDE_MS);
    }
  }

  /**
   * The bar is in the full screen title bar's window (`on`) or not. Off while a native menu is open is safe: the
   * menu's answer is the caller's to ignore, and the bar's state stays as it was.
   */
  setAccessory(on: boolean): void {
    this.inAccessory = on;
    this.doc.documentElement.classList.toggle(ACCESSORY, on);
    // Out of it while above the page's top (sliding): back in the page.
    if (!on && this.under < 0) this.setUnder(0);
  }

  /**
   * The accessory's reading: `down` with its top `top` CSS px from the page's (negative while it slides in or
   * out above it), or up. Down: the bar shows at once, exactly there. Up: it hides at once, as the bars all go
   * up together, whatever the mouse; held only by the keyboard, at the top as when the bar is not there.
   */
  private followAccessory(down: boolean, top: number): void {
    if (down) {
      this.show(true);
      this.setUnder(top);
      return;
    }
    if (this.keys) {
      this.show(true);
      this.setUnder(0);
      return;
    }
    this.show(false);
  }

  /** The bar is in the full screen title bar's window: its lists open as native menus. */
  get accessory(): boolean {
    return this.inAccessory;
  }

  private setUnder(px: number): void {
    if (px === this.under) return;
    this.under = px;
    const root = this.doc.documentElement;
    root.classList.toggle(UNDER_MENU, px !== 0);
    if (px !== 0) root.style.setProperty(UNDER_VAR, `${px}px`);
    else root.style.removeProperty(UNDER_VAR);
  }

  /** Whether the bar hides now, whether it shows over the panes, whether the keyboard holds it, and how far
   * down it is under macOS's menu bar (CSS px). */
  get state(): { hidden: boolean; shown: boolean; keys: boolean; under: number } {
    return { hidden: this.hidden, shown: this.shown, keys: this.keys, under: this.under };
  }

  private update(): void {
    const hidden = this.on && this.maximized;
    if (hidden === this.hidden) return;
    this.hidden = hidden;
    // The app watches macOS's menu bar only while the bar hides (menu_bar.rs): what it said last is old now.
    if (!hidden) this.menuDown = false;
    // Hidden while the keyboard is in the bar, or macOS's menu bar is down: it shows at once.
    this.show(hidden && (this.keys || this.menuDown));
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
    // Hidden: up out of sight from the top, the next showing at the top edge's place.
    if (!on) this.setUnder(0);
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

  /** Hides the shown bar, unless one of its own lists or menus (a native menu too) shows: then later, once it is gone. */
  private hideUnlessHeld(): void {
    this.hideTimer = null;
    // macOS's menu bar down: the mouse is up in it; the bar's second starts again once it has gone up.
    if (this.bar.matches(':hover') || this.keys || this.menuDown) return;
    if (this.doc.querySelector(BAR_POPUPS) || popupOpen()) {
      this.hideTimer = setTimeout(() => this.hideUnlessHeld(), HIDE_MS);
      return;
    }
    this.show(false);
  }
}
