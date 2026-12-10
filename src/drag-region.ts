/**
 * Whether `e` is the left button's second press (or its release) on a title bar
 * drag region (`data-tauri-drag-region`, not "false"): the double-click that
 * maximizes the window. Tauri's drag script would toggle that with the window's
 * own calls, which on macOS take the keyboard from the page; window/actions.ts toggles it
 * through Termpaper's commands instead (window_set_maximized in lib.rs).
 */
export function isDoubleClickOnDragRegion(e: MouseEvent): boolean {
  if (e.button !== 0 || e.detail !== 2) return false;
  const target = e.target;
  if (!(target instanceof Element)) return false;
  const attr = target.getAttribute('data-tauri-drag-region');
  return attr !== null && attr !== 'false';
}
