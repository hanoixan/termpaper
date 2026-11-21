/**
 * A pane's right clicks and its menu key (the owner's decisions):
 * - A plain right click is the terminal's: xterm reports it to a program that reads the mouse, and
 *   otherwise it does nothing.
 * - Shift+right click opens the pane menu at the pointer, whether or not the program reads the mouse, and
 *   the program gets nothing of it.
 * - On macOS Ctrl+click is the right button, as the system has it: a plain Ctrl+click reaches the program
 *   as a right click (not as a left one with Ctrl), and Ctrl+Shift+click opens the menu.
 * - The keyboard's menu key opens the menu, centred in the pane.
 *
 * Which of these a click is, is decided once, at its press: its press and its release go to the program
 * together, or neither does, whatever Shift does in between (a release held back from a program that saw
 * the press would leave its right button down). The pane listens in capture, ahead of xterm, the canvas
 * pages' router and the selections. The context menu event stops at the pane too: the engine's menu is kept
 * off here, and xterm's own handler (which puts its text box under the pointer, for a menu never shown) does
 * not run. The pane's own controls (Pane Settings' fields, the content items' buttons) keep theirs.
 */
import { hidePaneMenu } from './pane-menu';

interface RightClickHost {
  /** Opens the pane menu at `at`, or centred in the pane with the keyboard in it (null: the menu key). */
  openMenu(at: { x: number; y: number } | null): void;
  /** Whether Ctrl+click is the right button (macOS). */
  mac(): boolean;
  /** Ends the listening (the pane is gone). */
  signal: AbortSignal;
}

/** How long after the menu key a context menu event is the key's. */
const MENU_KEY_MS = 1000;
/** How long a right click's decision waits after its release for its context menu event (Windows sends it then). */
const AFTER_RELEASE_MS = 300;

/** Events made here (a Mac Ctrl+click's press and release, as the right button's): passed on as they are. */
const made = new WeakSet<Event>();

/** The pane's own controls, which keep their own right click (the field menu of context-menu.ts). */
function ownControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.classList.contains('xterm-helper-textarea')) return false;
  return !!target.closest('input, textarea, select, button, [contenteditable="true"], .pane-config');
}

/** `e` again as the right button's, without Ctrl (a Mac Ctrl+click as the program should get it). */
function asRight(e: MouseEvent, type: string, buttons: number): MouseEvent {
  const copy = new MouseEvent(type, {
    bubbles: true, cancelable: true, composed: true, view: e.view, detail: e.detail,
    screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY,
    shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, ctrlKey: false, button: 2, buttons,
  });
  made.add(copy);
  return copy;
}

interface Press {
  /** The menu's (Shift held at the press), or the program's. */
  kind: 'menu' | 'program';
  /** The button pressed: 2, or 0 for a Mac Ctrl+click. */
  button: number;
  /** A Mac Ctrl+click: the program gets it as the right button. */
  translated: boolean;
  /** What listens for its release, and clears it. */
  until: AbortController;
  released: boolean;
}

export function wirePaneRightClick(container: HTMLElement, host: RightClickHost): void {
  let press: Press | null = null;
  let menuKeyAt = -Infinity;
  const { signal } = host;

  const clear = () => {
    press?.until.abort();
    press = null;
  };
  signal.addEventListener('abort', clear);

  /** The release of `p`'s button, anywhere in the window: the program's, or stopped with the press. */
  const watchRelease = (p: Press) => {
    const listen = { capture: true, signal: p.until.signal };
    const onRelease = (e: MouseEvent) => {
      if (made.has(e) || e.button !== p.button) return;
      if (p.kind === 'menu' || p.translated) {
        e.stopPropagation();
        if (e.type === 'click' || e.type === 'auxclick') e.preventDefault();
      }
      if (p.kind === 'program' && p.translated && e.type === 'mouseup') e.target?.dispatchEvent(asRight(e, 'mouseup', 0));
      if (e.type === 'mouseup') {
        p.released = true;
        // Its context menu event may still come (Windows sends it after the release): the decision waits for it.
        setTimeout(() => { if (press === p) clear(); }, AFTER_RELEASE_MS);
      }
    };
    for (const type of ['pointerup', 'mouseup', 'auxclick', 'click'] as const) window.addEventListener(type, onRelease, listen);
    window.addEventListener('blur', () => { if (press === p) clear(); }, listen);
    window.addEventListener('pointercancel', () => { if (press === p) clear(); }, listen);
  };

  const onPress = (e: MouseEvent) => {
    if (made.has(e)) return;
    const mac = host.mac();
    const translated = mac && e.button === 0 && e.ctrlKey;
    if (e.button !== 2 && !translated) return;
    if (ownControl(e.target)) return;
    menuKeyAt = -Infinity;
    // A press is decided once: at its pointerdown, or at its mousedown where none came first.
    if (!(press && !press.released && press.button === e.button && e.type === 'mousedown')) {
      clear();
      press = { kind: e.shiftKey ? 'menu' : 'program', button: e.button, translated, until: new AbortController(), released: false };
      watchRelease(press);
    }
    if (press.kind === 'menu') {
      e.stopPropagation();
      if (e.type === 'mousedown') e.preventDefault();
    } else if (press.translated && e.type === 'mousedown') {
      e.stopPropagation();
      e.preventDefault();
      e.target?.dispatchEvent(asRight(e, 'mousedown', 2));
    }
  };
  for (const type of ['pointerdown', 'mousedown'] as const) container.addEventListener(type, onPress, { capture: true, signal });

  // The menu key: the engine makes it a context menu event at the element with the keyboard. Armed at its
  // press; its release keeps it armed only while no menu event has come yet (Windows sends it at the release).
  container.addEventListener('keydown', (e) => { if (e.key === 'ContextMenu') menuKeyAt = performance.now(); }, { capture: true, signal });
  container.addEventListener('keyup', (e) => { if (e.key === 'ContextMenu' && menuKeyAt !== -Infinity) menuKeyAt = performance.now(); }, { capture: true, signal });

  container.addEventListener('contextmenu', (e) => {
    if (ownControl(e.target)) return;
    e.preventDefault();
    // Not to xterm, nor to the document (where a context menu event hides the pane menu: done here).
    e.stopPropagation();
    hidePaneMenu();
    const key = performance.now() - menuKeyAt <= MENU_KEY_MS;
    menuKeyAt = -Infinity;
    const p = press;
    if (p?.released) clear();
    if (p) {
      if (p.kind === 'menu') host.openMenu({ x: e.clientX, y: e.clientY });
    } else if (key) {
      host.openMenu(null);
    } else if (e.shiftKey) {
      // No press heard (one made by a script): its Shift decides.
      host.openMenu({ x: e.clientX, y: e.clientY });
    }
  }, { capture: true, signal });
}
