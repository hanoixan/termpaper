/**
 * Tabs and panes dragged from another window: where one would land here shown while it is dragged
 * (the strip's marker, or a pane's half), and one dropped here taken (cross-window tab merging, and
 * panes dragged by their bars).
 */
import { emit, listen } from '@tauri-apps/api/event';
import { DragPlace, pagePlaceOf, toPage } from '../drag-screen';
import { invoke } from '../invoke';
import { log, warnWith } from '../log';
import { dropLanding, type DropPointer } from '../tab-drag';
import type { WindowContext } from './context';

interface DragHover {
  tabId: string;
  shellName: string;
  screenX: number;
  screenY: number;
  sourceLabel: string;
  kind?: 'tab' | 'pane';
  inSource?: boolean;
}

interface Drop {
  token: string;
  shellName: string;
  screenX: number;
  screenY: number;
  sourceLabel: string;
  kind?: 'tab' | 'pane';
}

/** Where no window knows its place on the screen (Wayland), the pointer over this window as Rust reads it
 * (`drop_pointer`); null where the windows' places and the drag's screen point tell (Windows, macOS, X11). */
function dropPointer(): Promise<DropPointer | null> {
  return invoke<DropPointer | null>('drop_pointer').catch((e) => {
    log.warn('tab', 'drop_pointer failed:', e);
    return null;
  });
}

/** Cross-window drag hover and drop, heard from the other windows. */
export async function wireForeignDrags({ win, tabBar, tabManager, hooks }: WindowContext): Promise<void> {
  /** This window's page place, read on a drag's first hover. */
  let dragCache: { posX: number; posY: number } | null = null;
  // Whether the windows' places are known, asked once. Where they are not (Wayland), a drag's screen point is
  // the dragging window's own surface's and says nothing of this one, and the compositor gives the pointer to
  // the dragging window alone until the drop: under KWin each window's page place is read once a drag
  // (drag-screen.ts), the dragging window telling the pointer on the screen by its own, this one finding it
  // in its page by its own; without KWin nothing follows the drag here.
  const placesKnown = dropPointer().then((p) => p === null);
  const kwinPlace = new DragPlace(async () => {
    const client = await invoke<{ x: number; y: number; width: number } | null>('window_kwin_client');
    return client ? pagePlaceOf(client, window.innerWidth) : null;
  });
  placesKnown.then((known) => {
    if (!known) tabManager.dragPlace = kwinPlace;
  }).catch(warnWith('tab', 'Could not tell whether the windows know their places:'));
  /** Where this window's page is on the screen (logical px): its inner position. */
  const pagePlace = async () => {
    const scaleFactor = await win.scaleFactor();
    const pos = (await win.innerPosition()).toLogical(scaleFactor);
    return { posX: pos.x, posY: pos.y };
  };

  const showDropPlaceholder = async ({ screenX, screenY, sourceLabel, inSource }: DragHover) => {
    // Don't show placeholder in source window
    if (sourceLabel === win.label) return;
    if (!(await placesKnown)) {
      const place = await kwinPlace.current();
      if (!place) return;
      const at = toPage(place, screenX, screenY);
      tabManager.showForeignHover(at.x, at.y, inSource !== true);
      return;
    }

    // Cache window geometry on first event of a drag
    dragCache ??= await pagePlace();
    tabManager.showForeignHover(screenX - dragCache.posX, screenY - dragCache.posY, inSource !== true);
  };
  await listen<DragHover>('tab-drag-hover', (event) => {
    showDropPlaceholder(event.payload).catch(warnWith('tab', 'Could not show where a dragged tab would go:'));
  });

  await listen<{ sourceLabel: string }>('tab-drag-end', (event) => {
    if (event.payload.sourceLabel === win.label) return;
    dragCache = null;
    kwinPlace.end();
    tabManager.showForeignHover(0, 0, false);
  });

  // Tab-drop events from other windows. This window's session (hooks.session, made later): a dropped tab
  // makes a termpaper -w window a saved one.
  const takeDroppedTab = async ({ token, screenX, screenY, sourceLabel, kind }: Drop) => {
    // Don't adopt our own drop
    if (sourceLabel === win.label) return;
    dragCache = null;
    kwinPlace.end();

    let at: { x: number; y: number } | null;
    const pointer = await dropPointer();
    if (pointer) {
      // No window knows its place (Wayland): the pointer is over this window or not, as GTK reads it once
      // the drag's window let it go.
      const landing = dropLanding(pointer, window.innerWidth, tabBar.getBoundingClientRect());
      log.info('tab', `A tab dropped (${sourceLabel}): the pointer ${landing ? `over this window at ${Math.round(landing.x)}, ${Math.round(landing.y)}${landing.inStrip ? ', on its tab strip' : ''}` : 'not over this window'}`);
      at = landing;
    } else {
      // Hit-test: convert physical pixels to logical to match screenX/screenY
      const scaleFactor = await win.scaleFactor();
      const pos = (await win.outerPosition()).toLogical(scaleFactor);
      const size = (await win.outerSize()).toLogical(scaleFactor);
      const inside = screenX >= pos.x && screenX <= pos.x + size.width && screenY >= pos.y && screenY <= pos.y + size.height;
      const page = await pagePlace();
      // Within the window's frame but past the page's edge: its nearest point of the page.
      at = inside ? { x: Math.max(0, Math.min(window.innerWidth - 1, screenX - page.posX)), y: Math.max(0, Math.min(window.innerHeight - 1, screenY - page.posY)) } : null;
    }
    if (!at) {
      tabManager.showForeignHover(0, 0, false);
      return;
    }
    // Windows overlapping where it was dropped all try: the first to claim it takes it.
    const taken = await tabManager.takeForeignDrop(token, kind ?? 'tab', at.x, at.y, (accepted) => {
      emit(accepted ? 'tab-drop-accepted' : 'tab-drop-refused', { token }).catch(warnWith('tab', 'Could not answer a dropped tab:'));
    });
    log.info('tab', `A ${kind ?? 'tab'} dropped here (${sourceLabel}): ${taken}`);
    // A termpaper -w window holding a tab from elsewhere is an ordinary, saved window from now on.
    if (taken === 'accepted') hooks.session?.keep();
  };
  await listen<Drop>('tab-drop', (event) => {
    takeDroppedTab(event.payload).catch(warnWith('tab', 'Could not take a dropped tab:'));
  });
}
