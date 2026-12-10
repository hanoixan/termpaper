/**
 * Where the cursor sits inside a torn-off tab's new window, in logical pixels
 * from the window's top-left. The new window's only tab occupies the first tab
 * slot, so this is that slot's position plus the point where the tab was grabbed.
 */
export interface TearOffAnchor {
  x: number;
  y: number;
}

/** Top-left of the new window that puts the grabbed tab under the cursor. */
export function tearOffWindowOrigin(
  screenX: number,
  screenY: number,
  anchor: TearOffAnchor,
): { x: number; y: number } {
  return { x: screenX - anchor.x, y: screenY - anchor.y };
}

/**
 * Where the pointer is over a window a tab was dropped on, as Rust reads it (`drop_pointer`) where no window
 * knows its place on the screen (Wayland: every window reads 0, 0, and a mouse event's screen point is the
 * dragging window's own, so the screen point a drop announces cannot be matched to another window). `over`:
 * the pointer is over this window; `x`, `y` within its web view in logical px; `width`, the web view's.
 */
export interface DropPointer {
  over: boolean;
  x: number;
  y: number;
  width: number;
}

/** The tab strip's box (a DOMRect's fields), as the hit tests read it. */
export interface StripBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** How far above and below the strip a drop still lands in it. */
const STRIP_SLACK_PX = 20;

/** Whether a point in this window's page (CSS px) is over its tab strip, or near enough above or below it. */
export function overStrip(x: number, y: number, strip: StripBox): boolean {
  return y >= strip.top - STRIP_SLACK_PX && y <= strip.bottom + STRIP_SLACK_PX && x >= strip.left && x <= strip.right;
}

/**
 * Where a tab dropped on this window lands, from the pointer Rust read (`DropPointer`): null when the pointer is
 * not over this window (another takes it, or a new window opens for it); else the point in the page (CSS px:
 * the web view's logical px scaled by the page's width over the web view's, which a zoom makes differ) and
 * whether it is over the strip (then the tab goes where it is dropped, else last).
 */
export function dropLanding(
  pointer: DropPointer,
  innerWidth: number,
  strip: StripBox,
): { x: number; y: number; inStrip: boolean } | null {
  if (!pointer.over) return null;
  const scale = pointer.width > 0 && innerWidth > 0 ? innerWidth / pointer.width : 1;
  const x = pointer.x * scale;
  const y = pointer.y * scale;
  return { x, y, inStrip: overStrip(x, y, strip) };
}

/** How near the strip's edge a dragged tab's pointer scrolls the strip. */
const EDGE_SCROLL_PX = 40;
/**
 * The fastest a dragged tab scrolls the strip, in px a frame.
 * @internal Exported for its tests.
 */
export const EDGE_SCROLL_MAX = 14;

/**
 * How far to scroll the strip in a frame for a pointer at `x` over a strip from `left` to `right`: none away
 * from its edges, more the nearer the edge within EDGE_SCROLL_PX (the most at it and past it); negative at the
 * left edge.
 * @internal Exported for its tests.
 */
export function edgeScrollStep(x: number, left: number, right: number): number {
  const fromLeft = x - left;
  const fromRight = right - x;
  const speed = (d: number) => Math.ceil(EDGE_SCROLL_MAX * (1 - Math.max(0, d) / EDGE_SCROLL_PX));
  if (fromLeft < EDGE_SCROLL_PX && fromLeft <= fromRight) return -speed(fromLeft);
  if (fromRight < EDGE_SCROLL_PX) return speed(fromRight);
  return 0;
}

interface TabDragCallbacks {
  onReorder(fromIndex: number, toIndex: number): void;
  onTearOff(tabId: string, screenX: number, screenY: number, anchor: TearOffAnchor): void;
  canTearOff(): boolean;
  /** The dragged tab is off the strip at (`screenX`, `screenY`), the mouse event's, (`clientX`, `clientY`) in the page. */
  onDragMove?(tabId: string, screenX: number, screenY: number, clientX: number, clientY: number): void;
  onDragEnd?(): void;
  /**
   * The dragged tab is off the strip at (`clientX`, `clientY`), in the page or not: show where it would land
   * (a pane's half, pane-drop.ts). True where a release there would not tear it off (a pane's edge slice, or
   * a pane's middle, where a drop does nothing).
   */
  overBody?(tabId: string, clientX: number, clientY: number): boolean;
  /**
   * The dragged tab let go off the strip at (`clientX`, `clientY`): true if that was handled here (dropped
   * into a pane, or nothing done in a pane's middle); false, and it tears off as before.
   */
  dropOnBody?(tabId: string, clientX: number, clientY: number): boolean;
  /** The dragged tab is back on the strip: clear what `overBody` showed. */
  leaveBody?(): void;
}

export class TabDragController {
  private tabBar: HTMLElement;
  private callbacks: TabDragCallbacks;

  private dragging = false;
  private startX = 0;
  private startY = 0;
  private dragTab: HTMLElement | null = null;
  private ghost: HTMLElement | null = null;
  private placeholder: HTMLElement | null = null;
  private originalIndex = -1;
  private anchor: TearOffAnchor = { x: 0, y: 0 };

  private onMouseMove: ((e: MouseEvent) => void) | null = null;
  private onMouseUp: ((e: MouseEvent) => void) | null = null;
  private lastDragMoveTime = 0;
  /** The edge scroll's frame, and the pointer's x it scrolls for (`edgeScroll`). */
  private edgeFrame: number | null = null;
  private edgeX = 0;
  /** The drag's Esc and blur listeners (`cancel`). */
  private abandon: AbortController | null = null;

  constructor(tabBar: HTMLElement, callbacks: TabDragCallbacks) {
    this.tabBar = tabBar;
    this.callbacks = callbacks;
  }

  attachTab(tabEl: HTMLElement): void {
    tabEl.addEventListener('mousedown', (e: MouseEvent) => {
      // The left button only, and not on the tab's close button.
      if (e.button !== 0) return;
      if ((e.target as HTMLElement).closest('.tab-close')) return;
      // A press while one is still held (its release never heard): that one ends first, its listeners with it.
      this.cancel();

      this.startX = e.clientX;
      this.startY = e.clientY;
      this.dragTab = tabEl;
      this.originalIndex = this.getTabIndex(tabEl);

      // Measured now, before dragging restyles the tab: the grab point within the tab, shifted to the first
      // tab slot, where a torn-off tab lands. That slot is the strip's first as it lies unscrolled (the
      // torn-off window's strip is not scrolled): with this one scrolled, the first tab's place now is off
      // by the scroll.
      const tabRect = tabEl.getBoundingClientRect();
      const firstTab = this.tabBar.querySelector('.titlebar-tab') as HTMLElement | null;
      const slotLeft = firstTab ? firstTab.getBoundingClientRect().left + this.tabBar.scrollLeft : tabRect.left;
      this.anchor = {
        x: slotLeft + (e.clientX - tabRect.left),
        y: e.clientY,
      };

      this.onMouseMove = (ev: MouseEvent) => this.handleMouseMove(ev);
      this.onMouseUp = (ev: MouseEvent) => this.handleMouseUp(ev);
      document.addEventListener('mousemove', this.onMouseMove);
      document.addEventListener('mouseup', this.onMouseUp);
      // Esc, the window losing the focus, or a release the page never heard ends the drag where it began.
      this.abandon = new AbortController();
      const { signal } = this.abandon;
      document.addEventListener('keydown', (ev) => {
        if (ev.key !== 'Escape' || !this.dragTab) return;
        ev.preventDefault();
        ev.stopPropagation();
        this.cancel();
      }, { capture: true, signal });
      window.addEventListener('blur', () => this.cancel(), { signal });
    });
  }

  private getTabIndex(tabEl: HTMLElement): number {
    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab'));
    return tabs.indexOf(tabEl);
  }

  /**
   * Whether a drag at this point is still over this window's tab bar strip.
   * Height alone is not enough: a sideways drag at tab-bar height into a
   * neighboring window must leave the strip, or it is treated as a reorder.
   */
  private isInTabBar(clientX: number, clientY: number): boolean {
    const rect = this.tabBar.getBoundingClientRect();
    return (
      clientY >= rect.top - STRIP_SLACK_PX &&
      clientY <= rect.bottom + STRIP_SLACK_PX &&
      clientX >= 0 &&
      clientX <= window.innerWidth
    );
  }

  private handleMouseMove(e: MouseEvent): void {
    // No button held: it was let go where the page could not hear it (outside the window).
    if (e.buttons === 0) {
      this.cancel();
      return;
    }
    const dx = e.clientX - this.startX;
    const dy = e.clientY - this.startY;

    if (!this.dragging) {
      if (Math.abs(dx) < 5 && Math.abs(dy) < 5) return;
      this.dragging = true;
      this.createGhost(e);
      this.dragTab!.classList.add('dragging');
    }

    // The ghost centered on the pointer.
    this.ghost!.style.left = `${e.clientX - this.ghost!.offsetWidth / 2}px`;
    this.ghost!.style.top = `${e.clientY - this.ghost!.offsetHeight / 2}px`;

    const inTabBar = this.isInTabBar(e.clientX, e.clientY);

    if (inTabBar) {
      // Reorder mode: no pane shows where it would land.
      this.callbacks.leaveBody?.();
      this.ghost!.classList.remove('tearing');
      this.ensurePlaceholder();
      this.positionPlaceholder(e.clientX);
      this.edgeScroll(e.clientX);
    } else {
      this.stopEdgeScroll();
      // Tear-off mode, unless it is over a pane, where it would go into the pane or nowhere.
      const kept = this.callbacks.overBody?.(this.dragTab!.dataset.tabId!, e.clientX, e.clientY) ?? false;
      this.ghost!.classList.toggle('tearing', !kept);
      this.removePlaceholder();

      // Its place, for the other windows' placeholders (at most every 50 ms).
      if (this.callbacks.onDragMove) {
        const now = Date.now();
        if (now - this.lastDragMoveTime >= 50) {
          this.lastDragMoveTime = now;
          const tabId = this.dragTab!.dataset.tabId!;
          this.callbacks.onDragMove(tabId, e.screenX, e.screenY, e.clientX, e.clientY);
        }
      }
    }
  }

  /**
   * End the drag with nothing done: the tab where it was (only the placeholder moved), the ghost and the
   * placeholder gone, the strip's edge scroll stopped.
   */
  cancel(): void {
    if (!this.dragTab) return;
    this.stopListening();
    const was = this.dragging;
    this.cleanup();
    this.dragTab = null;
    if (was) this.callbacks.onDragEnd?.();
  }

  private stopListening(): void {
    if (this.onMouseMove) document.removeEventListener('mousemove', this.onMouseMove);
    if (this.onMouseUp) document.removeEventListener('mouseup', this.onMouseUp);
    this.onMouseMove = null;
    this.onMouseUp = null;
    this.abandon?.abort();
    this.abandon = null;
  }

  private handleMouseUp(e: MouseEvent): void {
    this.stopListening();

    if (!this.dragging) {
      this.dragTab = null;
      return;
    }

    const inTabBar = this.isInTabBar(e.clientX, e.clientY);
    const tabId = this.dragTab!.dataset.tabId!;

    if (!inTabBar && this.callbacks.dropOnBody?.(tabId, e.clientX, e.clientY)) {
      // Into a pane, or nowhere (a pane's middle).
      this.cleanup();
      this.callbacks.onDragEnd?.();
    } else if (!inTabBar && this.callbacks.canTearOff()) {
      // Torn off: no onDragEnd, as the window it lands in shows its placeholder until the tab arrives.
      this.cleanup();
      this.callbacks.onTearOff(tabId, e.screenX, e.screenY, this.anchor);
    } else if (inTabBar && this.placeholder) {
      const toIndex = this.getInsertionIndex(e.clientX);
      this.cleanup();
      this.callbacks.onDragEnd?.();
      if (toIndex !== this.originalIndex && toIndex !== this.originalIndex + 1) {
        this.callbacks.onReorder(this.originalIndex, toIndex);
      }
    } else {
      this.cleanup();
      this.callbacks.onDragEnd?.();
    }

    this.dragTab = null;
  }

  private createGhost(e: MouseEvent): void {
    const rect = this.dragTab!.getBoundingClientRect();
    this.ghost = this.dragTab!.cloneNode(true) as HTMLElement;
    this.ghost.className = 'titlebar-tab tab-drag-ghost';
    this.ghost.style.width = `${rect.width}px`;
    this.ghost.style.height = `${rect.height}px`;
    this.ghost.style.left = `${e.clientX - rect.width / 2}px`;
    this.ghost.style.top = `${e.clientY - rect.height / 2}px`;
    document.body.appendChild(this.ghost);
  }

  private ensurePlaceholder(): void {
    if (this.placeholder) return;
    this.placeholder = document.createElement('div');
    this.placeholder.className = 'tab-drag-placeholder';
    this.tabBar.appendChild(this.placeholder);
  }

  private removePlaceholder(): void {
    if (this.placeholder) {
      this.placeholder.remove();
      this.placeholder = null;
    }
  }

  private positionPlaceholder(clientX: number): void {
    if (!this.placeholder) return;

    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    let insertBefore: HTMLElement | null = null;

    for (const tab of tabs) {
      if (tab === this.dragTab) continue;
      const rect = tab.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (clientX < midX) {
        insertBefore = tab;
        break;
      }
    }

    if (insertBefore) {
      this.tabBar.insertBefore(this.placeholder, insertBefore);
    } else {
      // After the last tab (before anything else the strip holds).
      const lastTab = tabs[tabs.length - 1];
      if (lastTab && lastTab !== this.dragTab) {
        lastTab.after(this.placeholder);
      } else {
        this.tabBar.appendChild(this.placeholder);
      }
    }
  }

  private getInsertionIndex(clientX: number): number {
    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    let index = 0;
    for (const tab of tabs) {
      if (tab === this.dragTab) {
        index++;
        continue;
      }
      const rect = tab.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (clientX < midX) return index;
      index++;
    }
    return index;
  }

  /** Whether a tab is being dragged (the strip it scrolls is no browse for View tab on hover). */
  get isDragging(): boolean {
    return this.dragging;
  }

  /**
   * A dragged tab's pointer near the strip's edge scrolls the strip that way, faster the nearer the edge
   * (`edgeScrollStep`), a step a frame while it stays there, the placeholder following: so a tab can be dragged
   * to a place scrolled out of view.
   */
  private edgeScroll(clientX: number): void {
    this.edgeX = clientX;
    if (this.edgeFrame !== null) return;
    const step = () => {
      this.edgeFrame = null;
      if (!this.dragging || !this.placeholder) return;
      const r = this.tabBar.getBoundingClientRect();
      const by = edgeScrollStep(this.edgeX, r.left, r.right);
      if (by === 0) return;
      const before = this.tabBar.scrollLeft;
      this.tabBar.scrollLeft = before + by;
      if (this.tabBar.scrollLeft === before) return;
      this.positionPlaceholder(this.edgeX);
      this.edgeFrame = requestAnimationFrame(step);
    };
    this.edgeFrame = requestAnimationFrame(step);
  }

  private stopEdgeScroll(): void {
    if (this.edgeFrame !== null) cancelAnimationFrame(this.edgeFrame);
    this.edgeFrame = null;
  }

  private cleanup(): void {
    this.stopEdgeScroll();
    if (this.ghost) {
      this.ghost.remove();
      this.ghost = null;
    }
    this.removePlaceholder();
    if (this.dragTab) {
      this.dragTab.classList.remove('dragging');
    }
    this.dragging = false;
  }
}
