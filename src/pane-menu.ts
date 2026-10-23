/**
 * The pane menu (a right click in a pane): one element for the window,
 * filled with the items of the pane clicked, shown at the click and kept
 * inside the window. A click, another right click or Escape anywhere hides
 * it; the document is listened to only while it shows.
 */

/** The menu keeps this far inside the window. */
const MENU_MARGIN_PX = 4;

let menuEl: HTMLElement | null = null;
/** While the menu shows: what hides it. */
let dismissal: AbortController | null = null;

function menuElement(): HTMLElement {
  if (menuEl) return menuEl;
  menuEl = document.createElement('div');
  menuEl.className = 'split-context-menu';
  document.body.appendChild(menuEl);
  return menuEl;
}

export function hidePaneMenu(): void {
  if (menuEl) menuEl.style.display = 'none';
  dismissal?.abort();
  dismissal = null;
}

function hideOnInput(): void {
  if (dismissal) return;
  dismissal = new AbortController();
  const { signal } = dismissal;
  document.addEventListener('click', hidePaneMenu, { signal });
  document.addEventListener('contextmenu', () => hidePaneMenu(), { signal });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') hidePaneMenu();
  }, { signal });
}

export interface PaneMenu {
  /** The menu's element, for a section that adds its own items. */
  readonly element: HTMLElement;
  /** An item: chosen, the menu hides and `action` runs. */
  item(label: string, action: () => void): void;
  divider(): void;
}

/** Shows the menu at (x, y), with the items `fill` adds. */
export function showPaneMenu(x: number, y: number, fill: (menu: PaneMenu) => void): void {
  const menu = menuElement();
  menu.innerHTML = '';
  fill({
    element: menu,
    item: (label, action) => {
      const item = document.createElement('div');
      item.className = 'split-menu-item';
      item.textContent = label;
      item.addEventListener('click', (e) => {
        e.stopPropagation();
        hidePaneMenu();
        action();
      });
      menu.appendChild(item);
    },
    divider: () => {
      const hr = document.createElement('div');
      hr.className = 'split-menu-divider';
      menu.appendChild(hr);
    },
  });

  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  menu.style.display = 'block';
  hideOnInput();

  // Clamp to viewport
  requestAnimationFrame(() => {
    const rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth) {
      menu.style.left = `${window.innerWidth - rect.width - MENU_MARGIN_PX}px`;
    }
    if (rect.bottom > window.innerHeight) {
      menu.style.top = `${window.innerHeight - rect.height - MENU_MARGIN_PX}px`;
    }
  });
}
