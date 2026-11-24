/**
 * Settings' View tab on hover: the window shows the tab under the mouse while it is there, and its own
 * (the selected tab) again once the mouse leaves the tab strip or comes to the selected tab. Moved onto
 * a tab, the view is that tab's at once. A tab brought under a still mouse by scrolling the strip
 * (Shift+wheel) is shown once the strip has stopped for SCROLL_SETTLE_MS, so a fast scroll does not show
 * every tab it passes. A press is never a hover: with a button down (a tab dragged) nothing changes.
 */

/** How long the strip is still after a scroll before the tab under the mouse is shown. */
export const SCROLL_SETTLE_MS = 80;

/** What the hover asks of the window's tabs. */
interface TabHoverHost {
  /** Settings' View tab on hover. */
  enabled(): boolean;
  /** The tab at a point of the window, or null. */
  tabAt(x: number, y: number): string | null;
  /** Show tab `tabId`'s view in place of the selected tab's (null: the selected tab's again). */
  view(tabId: string | null): void;
  /** The strip scrolled: the user is passing tabs, not looking at one. */
  scrolled(): void;
  /** Whether the strip's scroll now is the app's own (a tab brought into view), not the user's. */
  ownScroll?(): boolean;
}

/** The tab an event's target is in, by its `data-tab-id`. */
function tabOf(target: EventTarget | null): string | null {
  const tab = target instanceof Element ? target.closest<HTMLElement>('.titlebar-tab') : null;
  return tab?.dataset.tabId ?? null;
}

export class TabHover {
  private pointer: { x: number; y: number } | null = null;
  private scrolledAt = -Infinity;
  /**
   * Where the mouse was when the app scrolled the strip itself (a tab brought into view): a move that has not
   * left it (the engine's own, after the scroll) shows nothing, so a click on a tab half out of view never
   * shows the neighbour that slid under the mouse.
   */
  private stillAt: { x: number; y: number } | null = null;
  private settle: ReturnType<typeof setTimeout> | null = null;
  private readonly abort = new AbortController();

  constructor(strip: HTMLElement, private readonly host: TabHoverHost, private readonly now: () => number = () => performance.now()) {
    const { signal } = this.abort;
    strip.addEventListener('mousemove', (e) => {
      this.pointer = { x: e.clientX, y: e.clientY };
      if (this.stillAt && this.stillAt.x === e.clientX && this.stillAt.y === e.clientY) return;
      this.stillAt = null;
      if (e.buttons !== 0) return;
      // Just scrolled: a move waits for the strip and the mouse to settle, SCROLL_SETTLE_MS from it, then
      // shows the tab under the mouse (a move that stops on a tab shows it once still).
      if (this.now() - this.scrolledAt < SCROLL_SETTLE_MS) {
        this.armSettle();
        return;
      }
      this.show(tabOf(e.target));
    }, { signal });
    strip.addEventListener('mouseleave', () => {
      this.pointer = null;
      this.clearSettle();
      this.host.view(null);
    }, { signal });
    strip.addEventListener('scroll', () => {
      // A tab brought into view by the app (`ownScroll`), or the strip scrolled under a dragged tab, is no
      // browse through the strip: nothing is shown for it, and the mouse must move before anything is.
      if (this.host.ownScroll?.()) {
        this.scrolledAt = this.now();
        this.stillAt = this.pointer ? { ...this.pointer } : null;
        this.clearSettle();
        return;
      }
      this.scrolledAt = this.now();
      this.host.scrolled();
      this.armSettle();
    }, { signal, passive: true });
  }

  /** The tab under the mouse shown SCROLL_SETTLE_MS from now, unless the strip scrolls or the mouse moves again. */
  private armSettle(): void {
    this.clearSettle();
    this.settle = setTimeout(() => {
      this.settle = null;
      const at = this.pointer;
      if (at) this.show(this.host.tabAt(at.x, at.y));
    }, SCROLL_SETTLE_MS);
  }

  private show(tabId: string | null): void {
    this.host.view(this.host.enabled() ? tabId : null);
  }

  private clearSettle(): void {
    if (this.settle !== null) clearTimeout(this.settle);
    this.settle = null;
  }

  dispose(): void {
    this.clearSettle();
    this.abort.abort();
  }
}
