/**
 * Alt+Arrow between panes and the items in them (RFC 11.3), from a pane's
 * terminal or from an item that has the keyboard: one table for both.
 *
 * A pane is a stack, top to bottom: its items in view, then its terminal.
 * Up and Down step through the stack; past its top or bottom, and with Left
 * or Right, the keyboard leaves for the neighbouring pane that way (into its
 * first item when entering from above, else its terminal), or past the edge
 * of the tab.
 */
import { nth } from './bounds';

export type NavigationDirection = 'up' | 'down' | 'left' | 'right';

/** A pane as navigation sees it: the items it shows, top to bottom. */
interface NavigablePane {
  segmentManager: { getVisibleIframesSorted(): { id: string }[] };
}

interface NavigatorHost<P extends NavigablePane> {
  /** The pane next to `pane` that way, if any. */
  neighbor(pane: P, direction: NavigationDirection): P | null;
  /** Give the keyboard to `pane`'s item `item`, or its terminal (null); `entering` when it comes from another pane. */
  focus(pane: P, item: string | null, entering: boolean): void;
  /** No pane that way: past the edge of the tab. */
  edge(direction: NavigationDirection): void;
}

export class PaneNavigator<P extends NavigablePane> {
  constructor(private host: NavigatorHost<P>) {}

  /** One step from `pane`'s item `at` (its terminal when null). */
  move(pane: P, at: string | null, direction: NavigationDirection): void {
    const items = pane.segmentManager.getVisibleIframesSorted().map((f) => f.id);
    const stack: (string | null)[] = [...items, null];
    // An item no longer in view is above them all.
    const p = at === null ? stack.length - 1 : items.indexOf(at);
    if (direction === 'up' && p > 0) return this.host.focus(pane, nth(stack, p - 1), false);
    if (direction === 'down' && p < stack.length - 1) return this.host.focus(pane, nth(stack, p + 1), false);
    const neighbor = this.host.neighbor(pane, direction);
    if (!neighbor) return this.host.edge(direction);
    const first = direction === 'down' ? neighbor.segmentManager.getVisibleIframesSorted()[0]?.id ?? null : null;
    this.host.focus(neighbor, first, true);
  }
}

export function arrowToDirection(key: string): NavigationDirection | null {
  switch (key) {
    case 'ArrowUp': return 'up';
    case 'ArrowDown': return 'down';
    case 'ArrowLeft': return 'left';
    case 'ArrowRight': return 'right';
    default: return null;
  }
}
