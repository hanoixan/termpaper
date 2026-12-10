/**
 * The pane menu (Shift+right click in a pane, the menu key, or Shift+F10):
 * one element for the window, filled with the items of the pane, shown at the
 * click (a key's centered in the pane) and kept inside the window. A click,
 * another right click or Escape anywhere hides it; the document is listened to
 * only while it shows. A plain right click in a pane never opens it: that is
 * the terminal's (its program's, when it reads the mouse). Opened from the
 * keyboard, it takes the keys while it shows: Up, Down, Home and End move
 * along its items, Enter or Space chooses one (a dropdown's opens or closes
 * it), Escape closes it, and no other key reaches the program. The focus stays where it was (the terminal), so a
 * program that asked for focus reports hears no change.
 */

/** The menu keeps this far inside the window. */
const MENU_MARGIN_PX = 4;

let menuEl: HTMLElement | null = null;
/** While the menu shows: what hides it. */
let dismissal: AbortController | null = null;
/** Whether the menu takes the keys (opened from the keyboard). */
let takesKeys = false;
/** The item the keyboard is on. */
const FOCUSED = 'split-menu-item-focused';

function menuElement(): HTMLElement {
  if (menuEl) return menuEl;
  menuEl = document.createElement('div');
  menuEl.className = 'split-context-menu';
  document.body.appendChild(menuEl);
  return menuEl;
}

/** Whether the pane menu shows. */
export function paneMenuShown(): boolean {
  return !!menuEl && menuEl.style.display !== 'none';
}

export function hidePaneMenu(): void {
  if (menuEl) menuEl.style.display = 'none';
  dismissal?.abort();
  dismissal = null;
  takesKeys = false;
}

/** The items the keyboard moves along: the ones that can be chosen, a closed dropdown's left out. */
function choosable(menu: HTMLElement): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>('.split-menu-item')]
    .filter((i) => i.getAttribute('aria-disabled') !== 'true' && !i.closest('[hidden]'));
}

/** A key while the menu takes the keys. */
function menuKey(menu: HTMLElement, e: KeyboardEvent): void {
  const items = choosable(menu);
  const at = items.findIndex((i) => i.classList.contains(FOCUSED));
  const go = (i: number) => {
    items.forEach((item, j) => item.classList.toggle(FOCUSED, j === i));
    items[i]?.scrollIntoView?.({ block: 'nearest' });
  };
  switch (e.key) {
    case 'ArrowDown': go((at + 1) % items.length); break;
    case 'ArrowUp': go((at - 1 + items.length) % items.length); break;
    case 'Home': go(0); break;
    case 'End': go(items.length - 1); break;
    case 'Enter':
    case ' ':
      items[at]?.click();
      break;
    default:
  }
}

function hideOnInput(): void {
  if (dismissal) return;
  dismissal = new AbortController();
  const { signal } = dismissal;
  document.addEventListener('click', hidePaneMenu, { signal });
  document.addEventListener('contextmenu', () => hidePaneMenu(), { signal });
  // In capture, before the terminal, which takes Escape for its program (xterm stops it there): the Escape
  // that closes the menu is the menu's, and goes no further.
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      hidePaneMenu();
      return;
    }
    // Opened from the keyboard: every key is the menu's while it shows (none reaches the program).
    if (takesKeys && menuEl) {
      e.preventDefault();
      e.stopPropagation();
      menuKey(menuEl, e);
    }
  }, { signal, capture: true });
}

interface PaneMenu {
  /** The menu's element, for a section that adds its own items. */
  readonly element: HTMLElement;
  /** An item: chosen, the menu hides and `action` runs. */
  item(label: string, action: () => void): void;
  /**
   * A dropdown: an item that shows `items` under it, or hides them, the menu staying open (`none`, grayed,
   * when there are none); one of them chosen, the menu hides and its action runs.
   */
  dropdown(label: string, items: [string, () => void][], none: string): void;
  divider(): void;
}

/** Where the menu goes: its top left kept `margin` inside a window of `view`'s size, as far as it fits. */
const within = (at: number, size: number, view: number) => Math.max(MENU_MARGIN_PX, Math.min(at, view - size - MENU_MARGIN_PX));

type Size = { width: number; height: number };
type Area = { left: number; top: number; width: number; height: number };
/** Where the menu shows: its top left at a point (a click's), or centered in an area (a pane's box). */
export type MenuPlace = { at: { x: number; y: number } } | { centerIn: Area };

/**
 * The menu's top left, `size` big, for `place`, kept inside a window `view` big.
 * @internal Exported for its tests.
 */
export function placeMenu(place: MenuPlace, size: Size, view: Size): { x: number; y: number } {
  const x = 'at' in place ? place.at.x : place.centerIn.left + (place.centerIn.width - size.width) / 2;
  const y = 'at' in place ? place.at.y : place.centerIn.top + (place.centerIn.height - size.height) / 2;
  return { x: Math.round(within(x, size.width, view.width)), y: Math.round(within(y, size.height, view.height)) };
}

/** The menu moved back inside the window after it grew (a dropdown opened), its top left kept where it fits. */
function keepInside(menu: HTMLElement): void {
  const r = menu.getBoundingClientRect();
  const at = placeMenu({ at: { x: r.left, y: r.top } }, { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight });
  menu.style.left = `${at.x}px`;
  menu.style.top = `${at.y}px`;
}

/**
 * Shows the menu, with the items `fill` adds, at `place`, kept inside the window; taking the keys, on its
 * first item, when `keyboard` (opened by a key). Its top left.
 */
export function showPaneMenu(place: MenuPlace, fill: (menu: PaneMenu) => void, keyboard = false): { x: number; y: number } {
  hidePaneMenu();
  const menu = menuElement();
  menu.innerHTML = '';
  const item = (label: string, action: () => void, parent: HTMLElement = menu): HTMLElement => {
    const el = document.createElement('div');
    el.className = 'split-menu-item';
    el.setAttribute('role', 'menuitem');
    el.textContent = label;
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      hidePaneMenu();
      action();
    });
    parent.appendChild(el);
    return el;
  };
  fill({
    element: menu,
    item: (label, action) => { item(label, action); },
    dropdown: (label, items, none) => {
      const head = document.createElement('div');
      head.className = 'split-menu-item split-menu-dropdown';
      head.setAttribute('role', 'menuitem');
      head.setAttribute('aria-haspopup', 'true');
      head.setAttribute('aria-expanded', 'false');
      head.textContent = label;
      const list = document.createElement('div');
      list.className = 'split-menu-dropdown-items';
      list.setAttribute('role', 'group');
      list.hidden = true;
      for (const [text, action] of items) item(text, action, list).classList.add('split-menu-command');
      if (items.length === 0) {
        const empty = item(none, () => {}, list);
        empty.setAttribute('aria-disabled', 'true');
      }
      head.addEventListener('click', (e) => {
        // The menu stays open: its dropdown opens or closes, and the menu is kept inside the window.
        e.stopPropagation();
        list.hidden = !list.hidden;
        head.setAttribute('aria-expanded', String(!list.hidden));
        keepInside(menu);
      });
      menu.append(head, list);
    },
    divider: () => {
      const hr = document.createElement('div');
      hr.className = 'split-menu-divider';
      menu.appendChild(hr);
    },
  });

  // Shown out of sight first, to be measured, then placed.
  menu.style.left = '0px';
  menu.style.top = '0px';
  menu.style.visibility = 'hidden';
  menu.style.display = 'block';
  const r = menu.getBoundingClientRect();
  const at = placeMenu(place, { width: r.width, height: r.height }, { width: window.innerWidth, height: window.innerHeight });
  menu.style.left = `${at.x}px`;
  menu.style.top = `${at.y}px`;
  menu.style.visibility = '';
  menu.setAttribute('role', 'menu');
  hideOnInput();
  if (keyboard) {
    takesKeys = true;
    choosable(menu)[0]?.classList.add(FOCUSED);
  }
  return at;
}
