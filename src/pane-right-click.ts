/**
 * A pane's right clicks and its menu keys (the owner's decisions):
 * - A plain right click is the terminal's: xterm reports it to a program that reads the mouse (a page that
 *   takes buttons gets it over its cells), and otherwise it does nothing.
 * - Shift+right click opens the pane menu at the pointer, whether or not the program reads the mouse, and
 *   neither the program nor a page gets anything of it. With Settings' "Shift+right-click goes to the program"
 *   (`shiftToProgram`), a Shift+right click on the pane's text is the program's instead, as a plain one is (a
 *   program that reads the mouse gets it with Shift); on the pane's bar it still opens the menu.
 * - On macOS Ctrl+click is the right button, as the system has it, everywhere: a plain Ctrl+click is a right
 *   press, its moves a right drag and its release a right release, for the program and the pages alike (not
 *   a left one with Ctrl); Ctrl+Shift+click opens the menu.
 * - The keyboard's menu key, and Shift+F10 on Windows and Linux, open the menu centered in the pane, taking
 *   the keys (split-view-keys.ts, ahead of the keyboard modes' encoder: neither key reaches the program).
 *
 * Which of these a click is, is decided once, at its press: its press and its release go to the program
 * together, or neither does, whatever Shift does in between (a release held back from a program that saw
 * the press would leave its right button down). The pane listens in capture, ahead of xterm, the canvas
 * pages' router, the content shields and the selections. The context menu event stops at the pane too: the
 * engine's menu is kept off here, and xterm's own handler (which puts its text box under the pointer, for a
 * menu never shown) does not run. The pane's own controls (Pane Settings' fields, the content items'
 * buttons) keep theirs.
 */
import { hidePaneMenu, paneMenuShown } from './pane-menu';
import { relayFromUser } from './trusted';

interface RightClickHost {
  /** Opens the pane menu at `at`, or centered in the pane taking the keys (null: a menu key). */
  openMenu(at: { x: number; y: number } | null): void;
  /** Whether Ctrl+click is the right button (macOS). */
  mac(): boolean;
  /** Whether a Shift+right click on the pane's text is the program's (Settings), not the menu's. */
  shiftToProgram?(): boolean;
  /** Ends the listening (the pane is gone). */
  signal: AbortSignal;
}

/**
 * Whether `e` is a key that opens the pane menu: the menu key, or Shift+F10 except on macOS (`mac`), where
 * it stays the program's. Its press opens the menu (split-view-keys.ts); its release is the menu's too.
 */
export function isPaneMenuKey(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'ctrlKey' | 'altKey' | 'metaKey'>, mac: boolean): boolean {
  if (e.ctrlKey || e.altKey || e.metaKey) return false;
  return e.key === 'ContextMenu' || (!mac && e.shiftKey && e.key === 'F10');
}

/** How long after a menu key a context menu event is the key's (the engine makes one of it). */
const MENU_KEY_MS = 1000;
/** How long a right click's decision waits after its release for its context menu event (Windows sends it then). */
const AFTER_RELEASE_MS = 300;

/** Events made here (a Mac Ctrl+click's, as the right button's): passed on as they are. */
const made = new WeakSet<Event>();

/** The pane's own controls, which keep their own right click (the field menu of context-menu.ts). */
function ownControl(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.classList.contains('xterm-helper-textarea')) return false;
  return !!target.closest('input, textarea, select, button, [contenteditable="true"], .pane-config');
}

/** The pane's bar (its title, time and gear), where a Shift+right click always opens the menu. */
function onBar(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('.pane-header');
}

/** A command block's mark (command-block-view.ts), where a right click opens the menu, for that block. */
function onBlockMark(target: EventTarget | null): boolean {
  return target instanceof Element && !!target.closest('.command-block-mark');
}

/**
 * `e` again as the right button's, without Ctrl (a Mac Ctrl+click as the program and the pages should get
 * it), with `buttons` held. A press made of the user's own is the user's own still (RFC 11.3).
 */
function asRight(e: MouseEvent, buttons: number): MouseEvent {
  const init: PointerEventInit = {
    bubbles: true, cancelable: true, composed: true, view: e.view, detail: e.detail,
    screenX: e.screenX, screenY: e.screenY, clientX: e.clientX, clientY: e.clientY,
    shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey, ctrlKey: false, button: e.type === 'pointermove' ? -1 : e.type === 'mousemove' ? 0 : 2, buttons,
  };
  const pointer = e.type.startsWith('pointer') && typeof PointerEvent === 'function';
  const copy = pointer
    ? new PointerEvent(e.type, { ...init, pointerId: (e as PointerEvent).pointerId, pointerType: (e as PointerEvent).pointerType, isPrimary: (e as PointerEvent).isPrimary })
    : new MouseEvent(e.type, init);
  made.add(copy);
  return relayFromUser(e, copy) as MouseEvent;
}

interface Press {
  /** The menu's (Shift held at the press, or on a command block's mark), or the program's. */
  kind: 'menu' | 'program';
  /** The button pressed: 2, or 0 for a Mac Ctrl+click. */
  button: number;
  /** A Mac Ctrl+click: its events go on as the right button's. */
  translated: boolean;
  /** What listens for its moves and release, and clears it. */
  until: AbortController;
  released: boolean;
}

export function wirePaneRightClick(container: HTMLElement, host: RightClickHost): void {
  let press: Press | null = null;
  let menuKeyAt = -Infinity;
  const { signal } = host;
  /** Whether a right click with Shift held, at `target`, opens the menu. */
  const shiftOpensMenu = (target: EventTarget | null) => !host.shiftToProgram?.() || onBar(target);

  const clear = () => {
    press?.until.abort();
    press = null;
  };
  signal.addEventListener('abort', clear);

  /** Instead of `e`, its copy as the right button's, at the same target. */
  const translate = (e: MouseEvent, buttons: number) => {
    e.stopPropagation();
    // Not a pointer event's default: that would cancel the mouse events which follow it, xterm's.
    if (e.type.startsWith('mouse') && e.type !== 'mousemove') e.preventDefault();
    e.target?.dispatchEvent(asRight(e, buttons));
  };

  /** The moves and release of `p`'s button, anywhere in the window: the program's, or stopped with the press. */
  const watch = (p: Press) => {
    const listen = { capture: true, signal: p.until.signal };
    const onRelease = (e: MouseEvent) => {
      if (made.has(e) || e.button !== p.button) return;
      if (p.kind === 'menu') {
        e.stopPropagation();
        if (e.type === 'click' || e.type === 'auxclick') e.preventDefault();
      } else if (p.translated) {
        if (e.type === 'click') {
          e.stopPropagation();
          e.preventDefault();
        } else {
          translate(e, 0);
        }
      }
      if (e.type === 'mouseup') {
        p.released = true;
        // Its context menu event may still come (Windows sends it after the release): the decision waits for it.
        setTimeout(() => { if (press === p) clear(); }, AFTER_RELEASE_MS);
      }
    };
    for (const type of ['pointerup', 'mouseup', 'auxclick', 'click'] as const) window.addEventListener(type, onRelease, listen);
    // A Mac Ctrl+drag: its moves hold the right button, as its press did.
    if (p.translated && p.kind === 'program') {
      const onMove = (e: MouseEvent) => {
        if (made.has(e) || p.released || (e.buttons & 1) === 0) return;
        translate(e, (e.buttons & ~1) | 2);
      };
      for (const type of ['pointermove', 'mousemove'] as const) window.addEventListener(type, onMove, listen);
    }
    window.addEventListener('blur', () => { if (press === p) clear(); }, listen);
    window.addEventListener('pointercancel', () => { if (press === p) clear(); }, listen);
  };

  const onPress = (e: MouseEvent) => {
    if (made.has(e)) return;
    const translated = e.button === 0 && e.ctrlKey && host.mac();
    if (e.button !== 2 && !translated) return;
    if (ownControl(e.target)) return;
    menuKeyAt = -Infinity;
    // A press is decided once: at its pointerdown, or at its mousedown where none came first.
    if (!(press && !press.released && press.button === e.button && e.type === 'mousedown')) {
      clear();
      const menu = (e.shiftKey && shiftOpensMenu(e.target)) || (!translated && onBlockMark(e.target));
      press = { kind: menu ? 'menu' : 'program', button: e.button, translated, until: new AbortController(), released: false };
      watch(press);
    }
    if (press.kind === 'menu') {
      e.stopPropagation();
      if (e.type === 'mousedown') e.preventDefault();
    } else if (press.translated) {
      translate(e, 2);
    }
  };
  for (const type of ['pointerdown', 'mousedown'] as const) container.addEventListener(type, onPress, { capture: true, signal });

  // The menu keys: the engine makes them a context menu event at the element with the keyboard, which is
  // theirs, not a right click's. Armed at the press; the release keeps it armed only while no menu event has
  // come yet (Windows sends the menu key's at the release).
  container.addEventListener('keydown', (e) => { if (isPaneMenuKey(e, host.mac())) menuKeyAt = performance.now(); }, { capture: true, signal });
  container.addEventListener('keyup', (e) => {
    if (isPaneMenuKey(e, host.mac()) && menuKeyAt !== -Infinity) menuKeyAt = performance.now();
  }, { capture: true, signal });

  container.addEventListener('contextmenu', (e) => {
    if (ownControl(e.target)) return;
    e.preventDefault();
    // Not to xterm, nor to the document (where a context menu event hides the pane menu).
    e.stopPropagation();
    if (performance.now() - menuKeyAt <= MENU_KEY_MS) {
      // A menu key's: the key opened the menu itself (split-view-keys.ts), unless it was pressed where its handler
      // does not hear it.
      menuKeyAt = -Infinity;
      if (!paneMenuShown()) host.openMenu(null);
      return;
    }
    hidePaneMenu();
    const p = press;
    if (p?.released) clear();
    if (p) {
      if (p.kind === 'menu') host.openMenu({ x: e.clientX, y: e.clientY });
    } else if ((e.shiftKey && shiftOpensMenu(e.target)) || onBlockMark(e.target)) {
      // No press heard (one made by a script): its Shift decides.
      host.openMenu({ x: e.clientX, y: e.clientY });
    }
  }, { capture: true, signal });
}
