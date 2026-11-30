/**
 * `ui.appMenu`: the Mac's menu bar as the app made it (src-tauri/src/edit_menu.rs, `app_menu_items`) against
 * what this window's own bar shows: its + and [+] lists (shells, templates, presets), its tabs and the one
 * selected, its window sets button and the sets saved, its gear. Each difference is a line of `diffs`;
 * `listing` is the menus, a line an item ("File > New Tab [Cmd+T]"), for the summary.
 */
import { invoke } from '../invoke';
import { barTabs, MENU_ACTIONS } from '../app-menu';
import { bindings } from '../key-bindings';
import { listWindowSets } from '../window-sets';

interface MenuNode {
  kind: 'submenu' | 'item' | 'check' | 'system';
  id?: string;
  text: string;
  enabled?: boolean;
  checked?: boolean;
  key?: string | null;
  items?: MenuNode[];
}

/** What the menu's items are, under `path`, a line each. */
function list(nodes: MenuNode[], path: string, out: string[]): void {
  for (const node of nodes) {
    if (node.kind === 'system' && node.text === '') continue;
    const at = path ? `${path} > ${node.text}` : node.text;
    const marks = [node.key ? `[${node.key}]` : '', node.checked ? '(ticked)' : '', node.enabled === false ? '(off)' : ''].filter(Boolean).join(' ');
    out.push(marks ? `${at} ${marks}` : at);
    if (node.items) list(node.items, at, out);
  }
}

function sub(nodes: MenuNode[] | undefined, text: string): MenuNode | undefined {
  return nodes?.find((n) => n.kind === 'submenu' && n.text === text);
}

function itemOf(nodes: MenuNode[] | undefined, text: string): MenuNode | undefined {
  return nodes?.find((n) => n.kind !== 'submenu' && n.text === text);
}

/** The items one may choose (not the separators or headings). */
function choices(menu: MenuNode | undefined): MenuNode[] {
  return (menu?.items ?? []).filter((n) => (n.kind === 'item' || n.kind === 'check') && n.id?.startsWith('tp.') && !n.id.startsWith('tp.heading.'));
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export async function appMenuCheck(doc: Document): Promise<unknown> {
  const made = await invoke<{ owner: string | null; menus: MenuNode[] | null }>('app_menu_items');
  if (!made.menus) return { menus: null };
  const menus = made.menus;
  const diffs: string[] = [];
  const expect = (what: string, ok: boolean, detail = '') => {
    if (!ok) diffs.push(detail ? `${what}: ${detail}` : what);
  };

  // The bar's own.
  const dropdown = doc.getElementById('titlebar-new-dropdown');
  const shells = Array.from(dropdown?.querySelectorAll<HTMLElement>('.dropdown-item:not(.preset-item)') ?? []).map((el) => el.textContent ?? '');
  const saved = (cls: string) => Array.from(dropdown?.querySelectorAll<HTMLElement>(`.dropdown-item.${cls} > span:first-child`) ?? []).map((el) => el.textContent ?? '');
  const templates = saved('saved-template');
  const presets = saved('saved-preset');
  const tabs = barTabs(doc);
  const active = doc.querySelector<HTMLElement>('.titlebar-tab.active')?.dataset.tabId ?? null;
  const sets = (await listWindowSets()).map((s) => s.name);

  const app = menus[0];
  const file = sub(menus, 'File');
  const window = sub(menus, 'Window');
  const texts = (nodes: MenuNode[]) => nodes.map((n) => n.text);
  const keys = bindings();
  const keyOf = (action: string) => keys.chords(action as (typeof MENU_ACTIONS)[number]).find((c) => c.split('+').includes('Cmd')) ?? null;

  // The gear: Settings in the app menu.
  const settings = itemOf(app?.items, 'Settings…');
  expect('the gear: Settings… in the app menu', !!doc.getElementById('titlebar-settings') === !!settings);
  expect('Settings… key', (settings?.key ?? null) === keyOf('openSettings'), `${settings?.key} against ${keyOf('openSettings')}`);
  // + and [+]: New Tab, New Window, and their lists.
  const newTab = itemOf(file?.items, 'New Tab');
  const newWindow = itemOf(file?.items, 'New Window');
  expect('+: New Tab', !!newTab);
  expect('[+]: New Window', !!newWindow);
  expect('New Tab key', (newTab?.key ?? null) === keyOf('newTab'), `${newTab?.key} against ${keyOf('newTab')}`);
  expect('New Window key', (newWindow?.key ?? null) === keyOf('newWindow'), `${newWindow?.key} against ${keyOf('newWindow')}`);
  const tabList = texts(choices(sub(file?.items, 'New Tab With')));
  const windowList = texts(choices(sub(file?.items, 'New Window With')));
  expect("+'s list", same(tabList, [...shells, ...templates]), `${JSON.stringify(tabList)} against ${JSON.stringify([...shells, ...templates])}`);
  expect("[+]'s list", same(windowList, [...shells, ...templates, ...presets]), `${JSON.stringify(windowList)} against ${JSON.stringify([...shells, ...templates, ...presets])}`);
  // The window sets button: Window Sets…, and the sets to load.
  expect('the window sets button: Window Sets…', !!doc.getElementById('titlebar-window-sets') === !!itemOf(file?.items, 'Window Sets…'));
  const setItems = choices(sub(file?.items, 'Load Window Set'));
  expect('the window sets', same(texts(setItems), sets), `${JSON.stringify(texts(setItems))} against ${JSON.stringify(sets)}`);
  expect('at most one set ticked', setItems.filter((n) => n.checked).length <= 1);
  // The tabs: each, in order, the selected one ticked; Close Tab, Next and Previous Tab as they can be used.
  const tabItems = choices(window).filter((n) => n.id?.startsWith('tp.tab.'));
  const titles = tabs.map((t) => t.title || 'Tab');
  expect('the tabs', same(texts(tabItems), titles), `${JSON.stringify(texts(tabItems))} against ${JSON.stringify(titles)}`);
  expect('the tabs\' ids', same(tabItems.map((n) => n.id ?? ''), tabs.map((t) => `tp.tab.${t.id}`)));
  const ticked = tabItems.filter((n) => n.checked).map((n) => n.id);
  expect('the selected tab ticked', same(ticked.map(String), active ? [`tp.tab.${active}`] : []), `${JSON.stringify(ticked)} against ${active}`);
  expect('Close Tab on with a tab', itemOf(file?.items, 'Close Tab')?.enabled === tabs.length > 0);
  expect('Next Tab on with two tabs', itemOf(window?.items, 'Next Tab')?.enabled === tabs.length > 1);
  expect('Previous Tab on with two tabs', itemOf(window?.items, 'Previous Tab')?.enabled === tabs.length > 1);
  // macOS's own, kept: Select All of the app's, and the Edit menu's clipboard items.
  expect('Edit > Select All', !!itemOf(sub(menus, 'Edit')?.items, 'Select All'));

  const listing: string[] = [];
  list(menus, '', listing);
  return { same: diffs.length === 0, diffs, owner: made.owner, tabs: tabs.length, listing };
}
