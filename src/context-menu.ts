/**
 * WebView2's own context menu (Back, Reload, Save as, Print, Inspect) has no
 * place in the app's window: Reload would end every shell of the window, and
 * the menu, a window of its own, activates Termpaper's window. A right click
 * anywhere in the app's document shows the app's menu (a pane's) or nothing;
 * only a text field keeps the browser's (cut, copy, paste). A middle press
 * starts no autoscroll. Content frames are documents of their own and keep
 * their behaviour.
 */

function editable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLInputElement) return true;
  // xterm's helper textarea is the terminal, not a text field.
  return target instanceof HTMLTextAreaElement && !target.classList.contains('xterm-helper-textarea');
}

/** Keeps the browser's menu and autoscroll off `doc`; the returned function stops it. */
export function suppressBrowserMenus(doc: Document): () => void {
  const onMenu = (e: MouseEvent) => {
    if (!editable(e.target)) e.preventDefault();
  };
  const onMiddle = (e: MouseEvent) => {
    if (e.button === 1) e.preventDefault();
  };
  doc.addEventListener('contextmenu', onMenu);
  doc.addEventListener('mousedown', onMiddle);
  return () => {
    doc.removeEventListener('contextmenu', onMenu);
    doc.removeEventListener('mousedown', onMiddle);
  };
}
