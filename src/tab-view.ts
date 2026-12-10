/**
 * Settings' View tab on hover: a tab's view shown over the selected tab's while the mouse rests on its tab
 * (tab-hover.ts tells which), kept unseen until its panes have drawn, its panes taking WebGL contexts once
 * the mouse has stayed (on the Mac at once).
 */
import { keyPlatform } from './keys/clipboard-keys';
import type { TabSession, TabsHost } from './tab-session';

/**
 * How long a tab is viewed on hover before its panes may take WebGL contexts, from those free (`view`).
 * @internal Exported for its tests.
 */
export const VIEW_WEBGL_DWELL_MS = 150;
/**
 * The longest a viewed tab is kept unseen while its panes draw (`revealWhenDrawn`); two frames are usual.
 * @internal Exported for its tests.
 */
export const VIEW_REVEAL_MAX_MS = 100;
/**
 * Whether a tab viewed on hover takes its WebGL contexts as the view begins, rather than after
 * VIEW_WEBGL_DWELL_MS (`view`): on the Mac, where a change of renderer while shown shows.
 * @internal Exported for its tests.
 */
export function hoverWebglAtOnce(): boolean {
  return keyPlatform() === 'mac';
}

/** The tab viewed on hover in place of the selected one (tab-manager.ts). */
export class TabView {
  /** The tab whose view shows in place of the selected tab's while the mouse is on it (tab-hover.ts), or null. */
  viewedTabId: string | null = null;
  /** A viewed tab's view waiting to be shown until its panes have drawn (`revealWhenDrawn`). */
  private revealing: { frame: number; cap: ReturnType<typeof setTimeout>; subs: ({ dispose(): void } | undefined)[] } | null = null;
  /** The wait before a viewed tab's panes may take WebGL contexts (`viewTab`). */
  private viewDwell: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly host: TabsHost) {}

  /**
   * The view on hover ended as a tab is selected (the selected one or another): the view is the selected
   * tab's alone again.
   */
  endForSwitch(): void {
    if (this.viewedTabId !== null) {
      const viewed = this.host.tabs.get(this.viewedTabId);
      viewed?.tabElement.classList.remove('viewed');
      viewed?.container.classList.remove('tab-content-viewed');
      this.viewedTabId = null;
    }
    this.showUnderView();
    if (this.viewDwell !== null) clearTimeout(this.viewDwell);
    this.viewDwell = null;
    this.endReveal();
  }

  /**
   * Show tab `tabId`'s view over the selected tab's, while the mouse is on its tab (Settings' View tab on
   * hover, tab-hover.ts); null, or the selected tab, shows the selected tab's again. Nothing else changes:
   * the selected tab stays selected, its pane keeps the keyboard, and its view stays under the one shown
   * (laid over it, the same size: neither is resized), so what it has keeps going as it was.
   */
  view(tabId: string | null): void {
    const next = tabId !== null && tabId !== this.host.activeTabId && this.host.tabs.has(tabId) ? tabId : null;
    if (next === this.viewedTabId) return;
    const was = this.viewedTabId !== null ? this.host.tabs.get(this.viewedTabId) : undefined;
    this.viewedTabId = next;
    this.endReveal();
    // The selected tab's view shown again the moment a view on hover ends (`revealWhenDrawn` hid it).
    this.showUnderView();
    if (was) {
      was.tabElement.classList.remove('viewed');
      was.container.classList.remove('tab-content-viewed');
      was.container.style.display = 'none';
      was.container.style.visibility = '';
      for (const leaf of was.viewTree.getAllLeaves()) {
        if (!leaf.miniSplit.holding) leaf.renderer.release();
        leaf.miniSplit.release();
      }
    }
    if (this.viewDwell !== null) clearTimeout(this.viewDwell);
    this.viewDwell = null;
    const tab = next !== null ? this.host.tabs.get(next) : undefined;
    if (tab) {
      tab.tabElement.classList.add('viewed');
      tab.container.classList.add('tab-content-viewed');
      // Laid out, but not seen until its panes have drawn with their cells measured (`revealWhenDrawn`):
      // the first frame of a pane shown again was drawn with its cell metrics from before, its letters
      // spaced out, then redrawn.
      tab.container.style.visibility = 'hidden';
      tab.container.style.display = 'flex';
      if (hoverWebglAtOnce()) {
        // The Mac: WebKit's DOM text and the WebGL atlas's glyphs differ in weight and smoothing, so a change
        // of renderer while the view shows is seen as its font changing. One look a hover: WebGL at once from
        // the contexts free, the view kept unseen until it has drawn; a pane with none stays on DOM throughout.
        for (const leaf of tab.viewTree.getAllLeaves()) leaf.renderer.restoreForHover();
        this.revealWhenDrawn(tab);
      } else {
        this.revealWhenDrawn(tab);
        // Drawn at once by xterm's DOM renderer (its panes' WebGL released while hidden); WebGL only once the
        // mouse has stayed VIEW_WEBGL_DWELL_MS, and only from contexts free: a glance along the strip makes no
        // context, and the selected tab's panes never lose theirs to a tab only viewed. Mini splits stay on DOM.
        this.armViewDwell();
      }
    }
    // Pages of the tab no longer shown left the screen, those of the one shown reached it (RFC 3.8).
    for (const t of [was, tab]) for (const leaf of t?.viewTree.getAllLeaves() ?? []) leaf.protocol.pages.refresh();
  }

  /**
   * Show the viewed tab's view once each of its panes has drawn since it was laid out, and two frames have
   * passed (its cells measured and its rows drawn with them), or VIEW_REVEAL_MAX_MS at most.
   */
  private revealWhenDrawn(tab: TabSession): void {
    const waiting = new Set(tab.viewTree.getAllLeaves().map((l) => l.terminal));
    let frames = 0;
    const subs = [...waiting].map((t) => t.onRender?.(() => {
      waiting.delete(t);
      check();
    }));
    // Drawn now it is laid out (xterm draws a terminal shown again only where it was asked to while hidden).
    for (const t of waiting) t.refresh?.(0, t.rows - 1);
    const done = () => {
      if (this.revealing !== reveal) return;
      this.endReveal();
      if (this.viewedTabId !== tab.id) return;
      tab.container.style.visibility = '';
      // The selected tab's view unseen under it: a pane over a webpage background (or one less than opaque)
      // is transparent, and the selected tab's text would show through the view. Its opacity alone, so it
      // keeps its size, renderers and the keyboard.
      const active = this.host.activeTabId !== null ? this.host.tabs.get(this.host.activeTabId) : undefined;
      if (active && active !== tab) active.container.classList.add('tab-content-under-view');
    };
    const check = () => { if (frames >= 2 && waiting.size === 0) done(); };
    const frame = () => {
      frames++;
      check();
      if (frames < 2 && this.revealing === reveal) reveal.frame = requestAnimationFrame(frame);
    };
    const reveal = {
      frame: requestAnimationFrame(frame),
      cap: setTimeout(done, VIEW_REVEAL_MAX_MS),
      subs,
    };
    this.revealing = reveal;
  }

  /** Every tab's view seen again that a view on hover hid (`revealWhenDrawn`). */
  showUnderView(): void {
    for (const [, t] of this.host.tabs) t.container.classList.remove('tab-content-under-view');
  }

  /** A reveal under way (`revealWhenDrawn`) stopped. */
  endReveal(): void {
    const r = this.revealing;
    if (!r) return;
    this.revealing = null;
    cancelAnimationFrame(r.frame);
    clearTimeout(r.cap);
    for (const s of r.subs) s?.dispose();
  }

  /**
   * The viewed tab's panes take WebGL contexts once VIEW_WEBGL_DWELL_MS pass from now (`viewTab`): armed
   * again at each scroll of the strip, as the mouse is passing tabs then, not resting on one.
   */
  armViewDwell(): void {
    if (this.viewDwell !== null) clearTimeout(this.viewDwell);
    this.viewDwell = null;
    // The Mac's hover took its renderers as it began, for its whole length (`viewTab`).
    if (hoverWebglAtOnce()) return;
    const tab = this.viewedTabId !== null ? this.host.tabs.get(this.viewedTabId) : undefined;
    if (!tab) return;
    this.viewDwell = setTimeout(() => {
      this.viewDwell = null;
      if (this.viewedTabId !== tab.id) return;
      for (const leaf of tab.viewTree.getAllLeaves()) leaf.renderer.restoreForHover();
    }, VIEW_WEBGL_DWELL_MS);
  }
}
