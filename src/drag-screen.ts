/**
 * A tab or pane dragged across windows where no window knows its place on the screen (Wayland): a mouse
 * event's screen point there is the dragging window's own surface's, so it says nothing of where the pointer
 * is over another window, and the compositor gives the pointer to the dragging window alone until the drop
 * (no other window hears it move). Under KDE's KWin each window can have its page's place read
 * (`window_kwin_client`): the window dragged from puts the pointer on the screen by its own place
 * (`toScreen`), and each window it is told to finds the pointer in its page by its own (`toPage`), so it can
 * show where a drop would land as it does where the places are known (main.ts, tab-manager.ts).
 */

/** Where a page is on the screen: its top left (logical px), and logical px to a CSS px (a zoom's). */
export interface PagePlace {
  x: number;
  y: number;
  scale: number;
}

/** A page's place from KWin's client area (`window_kwin_client`) and the page's width in CSS px. */
export function pagePlaceOf(client: { x: number; y: number; width: number }, innerWidth: number): PagePlace {
  const scale = client.width > 0 && innerWidth > 0 ? client.width / innerWidth : 1;
  return { x: client.x, y: client.y, scale };
}

/** The screen point of (`x`, `y`) in a page at `place`. */
export function toScreen(place: PagePlace, x: number, y: number): { x: number; y: number } {
  return { x: place.x + x * place.scale, y: place.y + y * place.scale };
}

/** The point in a page at `place` of screen point (`x`, `y`). */
export function toPage(place: PagePlace, x: number, y: number): { x: number; y: number } {
  return { x: (x - place.x) / place.scale, y: (y - place.y) / place.scale };
}

/**
 * This window's page place for the drag under way: read once a drag (`read`, a KWin script, too slow for
 * each move; the window does not move while the pointer drags), read again for the next once it ends (`end`).
 */
export class DragPlace {
  private place: Promise<PagePlace | null> | null = null;
  private turn = 0;

  constructor(private readonly read: () => Promise<PagePlace | null>) {}

  /** The place; null where it cannot be read, or when the drag ended while it was. */
  async current(): Promise<PagePlace | null> {
    const turn = this.turn;
    this.place ??= this.read().catch(() => null);
    const place = await this.place;
    return turn === this.turn ? place : null;
  }

  /** The drag ended: what is still being read for it comes to nothing, and the next drag reads again. */
  end(): void {
    this.place = null;
    this.turn++;
  }
}
