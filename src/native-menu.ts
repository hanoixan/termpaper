/**
 * A native menu at a point of the page (src-tauri/src/popup_menu.rs `popup_menu`), for the bar's dropdowns in
 * macOS's full screen, where the bar lives in the title bar's window (full-screen.ts) and a macOS menu keeps
 * the menu bar and title bar down while it is open. It answers the id of the item chosen, or null when the menu
 * closed without a choice.
 */
import { invoke } from './invoke';

/** One entry of a native menu: an action (an `id` and a `label`), a separator, a disabled header, or a submenu. */
export interface MenuItem {
  id?: string;
  label?: string;
  enabled?: boolean;
  checked?: boolean;
  separator?: boolean;
  /** Disabled text that names the items after it. */
  header?: boolean;
  submenu?: MenuItem[];
}

/** The page's height in points, as the app last reported it (full-screen.ts MENU_BAR_APP_EVENT); 0 before. */
let pageHeightPt = 0;
/** What shows the menu in place of the app (the dev harness and unit tests). */
let standIn: ((items: MenuItem[]) => Promise<string | null>) | null = null;
/** A menu is open: macOS shows one at a time. */
let open = false;

/** The page's height in points, as the app reports it, which turns CSS px into points (the page's zoom). */
export function setPageHeightPt(height: number): void {
  pageHeightPt = Number.isFinite(height) && height > 0 ? height : 0;
}

/**
 * A point of the page in CSS px (`x`, `y` from its top left) in points: the page `innerHeight` CSS px high
 * is `pageHeightPt` points high. The inverse of full-screen.ts `menuBarInPage`; no scaling where either is 0.
  @internal Exported for its tests. */
export function anchorInPoints(x: number, y: number, innerHeight: number, pageHeightPt: number): { x: number; y: number } {
  const scale = innerHeight > 0 && pageHeightPt > 0 ? pageHeightPt / innerHeight : 1;
  return { x: x * scale, y: y * scale };
}

/** Shows `stand` in place of the app's menu (null: the app's own again). */
export function setPopupStandIn(stand: ((items: MenuItem[]) => Promise<string | null>) | null): void {
  standIn = stand;
}

/** A native menu is open now. */
export function popupOpen(): boolean {
  return open;
}

/**
 * Opens a native menu of `items` at `x`, `y` (CSS px from the page's top left) and answers the chosen item's id,
 * or null when it closed without one. One menu at a time: asked while one is open, it answers null at once.
 */
export async function popupMenu(items: MenuItem[], x: number, y: number): Promise<string | null> {
  if (open) return null;
  open = true;
  try {
    if (standIn) return await standIn(items);
    const pt = anchorInPoints(x, y, window.innerHeight, pageHeightPt);
    return (await invoke<string | null>('popup_menu', { items, x: pt.x, y: pt.y })) ?? null;
  } finally {
    open = false;
  }
}
