/**
 * The tab strip's scroll and marks: a tab scrolled into view whole (`reveal`), the fades at edges with
 * tabs out of view, and the placeholder where a tab dragged from another window would go.
 */

/**
 * The strip's fade at an edge where tabs are out of view (titlebar.css `--tp-strip-fade`): a revealed tab is
 * kept clear of it.
 * @internal Exported for its tests.
 */
export const STRIP_FADE_PX = 24;

/** The window's tab strip (tab-manager.ts). */
export class TabStrip {
  /** The strip's scroll the app set last (`reveal`), and until when its scroll event is the app's. */
  private ownScrollTo: number | null = null;
  private ownScrollUntil = 0;
  private externalPlaceholder: HTMLElement | null = null;
  private externalDropIndex: number | null = null;

  constructor(private readonly tabBar: HTMLElement, private readonly tabElementOf: (tabId: string) => HTMLElement | null) {}

  /** Whether the strip's scroll now is the one the app set (`reveal`), not the user's. */
  isOwnScroll(): boolean {
    return this.ownScrollTo !== null && Math.abs(this.tabBar.scrollLeft - this.ownScrollTo) < 1 && performance.now() < this.ownScrollUntil;
  }

  /**
   * Scroll the strip, and nothing else, so tab `tabId` shows whole: tabs keep Settings' width, so a dozen
   * overflow the strip, and the selected tab is always in view (switched to by a click, a key or the menu,
   * made, moved, restored or brought back from another window). Its scroll is the app's, no browse through
   * the strip for View tab on hover (`ownScroll`).
   */
  reveal(tabId: string): void {
    const el = this.tabElementOf(tabId);
    const strip = this.tabBar;
    if (!el || !el.isConnected) return;
    const s = strip.getBoundingClientRect();
    const t = el.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(strip).paddingLeft) || 0;
    // Clear of the fade on a side with more tabs beyond it (titlebar.css): its close button and glyph never
    // faded.
    const all = [...strip.querySelectorAll('.titlebar-tab')];
    const before = all.indexOf(el) > 0 ? STRIP_FADE_PX : pad;
    const after = all.indexOf(el) < all.length - 1 ? STRIP_FADE_PX : 0;
    let to = strip.scrollLeft;
    if (t.left < s.left + before) to -= s.left + before - t.left;
    else if (t.right > s.right - after) to += t.right - (s.right - after);
    to = Math.max(0, Math.min(to, strip.scrollWidth - strip.clientWidth));
    if (Math.abs(to - strip.scrollLeft) >= 0.5) {
      this.ownScrollTo = to;
      this.ownScrollUntil = performance.now() + 200;
      strip.scrollLeft = to;
    }
    this.showStripEdges();
  }

  /** Whether the strip has tabs out of view at its left and its right: `tp-more-left`, `tp-more-right`. */
  showStripEdges(): void {
    const strip = this.tabBar;
    strip.classList.toggle('tp-more-left', strip.scrollLeft > 0.5);
    strip.classList.toggle('tp-more-right', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 0.5);
  }

  showExternalDropPlaceholder(localX: number): void {
    if (!this.externalPlaceholder) {
      this.externalPlaceholder = document.createElement('div');
      this.externalPlaceholder.className = 'tab-drag-placeholder';
    }

    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    let insertBefore: HTMLElement | null = null;
    let insertIndex = tabs.length;

    for (const [i, tab] of tabs.entries()) {
      const rect = tab.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (localX < midX) {
        insertBefore = tab;
        insertIndex = i;
        break;
      }
    }

    if (insertBefore) {
      this.tabBar.insertBefore(this.externalPlaceholder, insertBefore);
    } else {
      const lastTab = tabs[tabs.length - 1];
      if (lastTab) {
        lastTab.after(this.externalPlaceholder);
      } else {
        this.tabBar.appendChild(this.externalPlaceholder);
      }
    }

    this.externalDropIndex = insertIndex;
  }

  hideExternalDropPlaceholder(): void {
    if (this.externalPlaceholder) {
      this.externalPlaceholder.remove();
      this.externalPlaceholder = null;
    }
    this.externalDropIndex = null;
  }

  getExternalDropIndex(): number | null {
    return this.externalDropIndex;
  }
}
