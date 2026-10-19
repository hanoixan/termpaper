/** A rectangle in client (CSS) pixels. A DOMRect is one. */
export interface Rect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export const ICON_SIZE = 24;
/** Between the icon and the right edge of the page's visible area. */
export const ICON_INSET = 2;
/** The icon is fully opaque this long after a blocked attempt, then half (spec 4.4). */
export const ICON_FULL_MS = 5000;

/**
 * Where a page's 🔊 icon goes (spec 4.4): at the right edge of the part of the
 * page's area inside the pane's viewport, at that part's vertical middle.
 * Null when no part of it is visible.
 */
export function iconPlace(area: Rect, viewport: Rect, size = ICON_SIZE): Rect | null {
  const left = Math.max(area.left, viewport.left);
  const right = Math.min(area.right, viewport.right);
  const top = Math.max(area.top, viewport.top);
  const bottom = Math.min(area.bottom, viewport.bottom);
  if (right <= left || bottom <= top) return null;
  const middle = (top + bottom) / 2;
  const iconRight = right - ICON_INSET;
  return { left: iconRight - size, top: middle - size / 2, right: iconRight, bottom: middle + size / 2 };
}

/**
 * The 🔊 icon over one page. Termpaper draws it with pointer-events: none, so
 * the user's real click passes through it to the page's unlock DIV beneath.
 */
export class SpeakerIcon {
  readonly element: HTMLDivElement;
  private bumped = 0;

  constructor(doc: Document = document) {
    const el = doc.createElement('div');
    el.className = 'termpaper-speaker';
    el.textContent = '\u{1F50A}';
    el.setAttribute('aria-hidden', 'true');
    Object.assign(el.style, {
      position: 'fixed', display: 'none', width: `${ICON_SIZE}px`, height: `${ICON_SIZE}px`,
      lineHeight: `${ICON_SIZE}px`, textAlign: 'center', fontSize: '15px', borderRadius: '50%',
      background: 'rgba(30, 30, 46, 0.85)', pointerEvents: 'none', zIndex: '2147483647', transition: 'opacity 0.3s',
    });
    doc.body.appendChild(el);
    this.element = el;
  }

  /** A new blocked attempt: fully opaque again. */
  bump(now: number): void {
    this.bumped = now;
  }

  place(rect: Rect | null, now: number): void {
    const s = this.element.style;
    if (!rect) {
      s.display = 'none';
      return;
    }
    s.display = 'block';
    s.left = `${rect.left}px`;
    s.top = `${rect.top}px`;
    s.opacity = now - this.bumped >= ICON_FULL_MS ? '0.5' : '1';
  }

  remove(): void {
    this.element.remove();
  }
}
