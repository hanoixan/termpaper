/**
 * macOS: Termpaper's own menus in the system's menu bar (src-tauri/src/edit_menu.rs). This window's page tells
 * the app what its bar holds (its tabs and the one selected, the shells, templates and presets of its + and
 * [+] lists, the window sets and the one it is in, its bound keys), as that changes and as the window takes
 * the focus; the app makes the menus again from the focused window's. An item chosen comes back here by its
 * id, and does what the bar's own control (or its bound key) does.
 *
 * Elsewhere there is no menu bar: nothing is sent.
 */
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { invoke } from './invoke';
import { bindings } from './key-bindings';
import type { ActionId } from './keys/bindings';
import { warnWith } from './log';

/** The event an item chosen comes on, with its id (edit_menu.rs APP_MENU_EVENT). */
const APP_MENU_EVENT = 'app-menu';

/** How long after a change the model is sent (a burst of changes sends one). */
const SEND_MS = 150;

/** The actions the menus have items for, whose bound keys they show. */
export const MENU_ACTIONS: readonly ActionId[] = ['openSettings', 'newTab', 'newWindow', 'openWindowSets', 'closeTab', 'nextTab', 'previousTab'];

/** What this window's bar holds (edit_menu.rs `Model`). */
interface AppMenuModel {
  keys: Partial<Record<ActionId, string[]>>;
  shells: string[];
  templates: string[];
  presets: string[];
  sets: string[];
  currentSet: string | null;
  tabs: { id: string; title: string }[];
  activeTab: string | null;
}

/** Where the model's lists come from (window/menus.ts). */
interface AppMenuSources {
  shells(): string[];
  templates(): string[];
  presets(): string[];
  sets(): string[];
  currentSet(): string | null;
  activeTab(): string | null;
}

/** What an item chosen does (window/menus.ts): each as the bar's control for it does. */
export interface AppMenuHandlers {
  action(action: ActionId): void;
  closeWindow(): void;
  newTab(shell: string): void;
  newWindow(shell: string): void;
  templateTab(name: string): void;
  templateWindow(name: string): void;
  preset(name: string): void;
  loadSet(name: string): void;
  selectTab(id: string): void;
  /** About Termpaper (the app menu's and Help's): Settings' About section. */
  about(): void;
}

/** The tabs as the bar shows them: each one's id and its whole title (tab-fit.ts keeps it in data-full). */
export function barTabs(tabBar: ParentNode): { id: string; title: string }[] {
  return Array.from(tabBar.querySelectorAll<HTMLElement>('.titlebar-tab'))
    .filter((el) => !!el.dataset.tabId)
    .map((el) => {
      const title = el.querySelector<HTMLElement>('.tab-title');
      return { id: el.dataset.tabId ?? '', title: (title?.dataset.full ?? title?.textContent ?? '').trim() };
    });
}

/** Does what item `id` asks (the ids edit_menu.rs gives): false for one it does not know. @internal Exported for its tests. */
export function chooseItem(id: string, handlers: AppMenuHandlers): boolean {
  const routes: [string, (rest: string) => void][] = [
    ['tp.action.', (a) => handlers.action(a as ActionId)],
    ['tp.newTab.shell.', handlers.newTab],
    ['tp.newTab.template.', handlers.templateTab],
    ['tp.newWindow.shell.', handlers.newWindow],
    ['tp.newWindow.template.', handlers.templateWindow],
    ['tp.newWindow.preset.', handlers.preset],
    ['tp.set.', handlers.loadSet],
    ['tp.tab.', handlers.selectTab],
  ];
  if (id === 'tp.about' || id === 'tp.about.help') {
    handlers.about();
    return true;
  }
  if (id === 'tp.closeWindow') {
    handlers.closeWindow();
    return true;
  }
  const route = routes.find(([prefix]) => id.startsWith(prefix));
  if (!route) return false;
  route[1](id.slice(route[0].length));
  return true;
}

export class AppMenu {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private sent = '';

  constructor(private readonly tabBar: HTMLElement, private readonly sources: AppMenuSources, handlers: AppMenuHandlers) {
    // A tab added, closed, moved, selected or retitled.
    new MutationObserver(() => this.changed()).observe(tabBar, {
      childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['class', 'data-full'],
    });
    const win = getCurrentWebviewWindow();
    win.listen<string>(APP_MENU_EVENT, (e) => {
      chooseItem(e.payload, handlers);
    }).catch(warnWith('window', 'Could not hear the menu bar:'));
    // The menus follow the focused window: this one's, as it takes the focus.
    win.onFocusChanged(({ payload: focused }) => {
      if (focused) this.send(true);
    }).catch(warnWith('window', 'Could not watch the window focus:'));
    this.send(true);
  }

  /** What the bar holds now. */
  model(): AppMenuModel {
    const keys = bindings();
    return {
      keys: Object.fromEntries(MENU_ACTIONS.map((id) => [id, keys.chords(id)])),
      shells: this.sources.shells(),
      templates: this.sources.templates(),
      presets: this.sources.presets(),
      sets: this.sources.sets(),
      currentSet: this.sources.currentSet(),
      tabs: barTabs(this.tabBar),
      activeTab: this.sources.activeTab(),
    };
  }

  /** Something the menus show changed: sent shortly. */
  changed(): void {
    if (this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.send(false);
    }, SEND_MS);
  }

  /** Sends the model, if it changed (or `always`: the app may show another window's). */
  private send(always: boolean): void {
    const model = this.model();
    const json = JSON.stringify(model);
    if (!always && json === this.sent) return;
    this.sent = json;
    invoke('app_menu_model', { model }).catch(warnWith('window', 'app_menu_model failed:'));
  }
}
