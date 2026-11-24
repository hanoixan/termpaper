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
  private settle: ReturnType<typeof setTimeout> | null = null;
  private readonly abort = new AbortController();

  constructor(strip: HTMLElement, private readonly host: TabHoverHost, private readonly now: () => number = () => performance.now()) {
    const { signal } = this.abort;
    strip.addEventListener('mousemove', (e) => {
      this.pointer = { x: e.clientX, y: e.clientY };
      if (e.buttons !== 0) return;
      // Just scrolled: the engine's own moves after a scroll wait for the strip to settle too.
      if (this.now() - this.scrolledAt < SCROLL_SETTLE_MS) return;
      this.show(tabOf(e.target));
    }, { signal });
    strip.addEventListener('mouseleave', () => {
      this.pointer = null;
      this.clearSettle();
      this.host.view(null);
    }, { signal });
    strip.addEventListener('scroll', () => {
      // A tab brought into view by the app (`ownScroll`) is no browse through the strip.
      if (this.host.ownScroll?.()) return;
      this.scrolledAt = this.now();
      this.host.scrolled();
      this.clearSettle();
      this.settle = setTimeout(() => {
        this.settle = null;
        const at = this.pointer;
        if (at) this.show(this.host.tabAt(at.x, at.y));
      }, SCROLL_SETTLE_MS);
    }, { signal, passive: true });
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
