/**
 * A tab's parts (`TabSession`): its element in the strip (`createTabElement`) with its icon, title, bell
 * and activity glyph, its tooltip (`TabTooltip`), and `TabsHost`, what TabManager's collaborators
 * (tab-carry.ts, tab-persistence.ts, tab-drop.ts, tab-view.ts) reach the window's tabs by.
 */
import { SplitViewTree, ViewLeaf, type ViewNode } from './split-view';
import type { TabLayout } from './layout';
import { getSettings } from './settings';
import { defaultShellOf, findShell, listShells, type ShellInfo } from './shell-picker';
import type { TabLayoutIcon } from './tab-layout-icon';
import { tabTooltipRows } from './titles';
import { carriedOptions } from './tear-off';
import type { TearOffPayload } from './tear-off';
import type { PaneSession } from './failed-pane';
import type { Rect } from './pane-drop';
import { TabGlyph, type Glyph, type GlyphNode } from './activity-glyph';
import { warnWith } from './log';
import { BELL_ICON } from './icons';

/** How long the mouse rests on a tab before its tooltip shows. */
const TOOLTIP_DELAY_MS = 400;

/** What a tab's element does: close, switch to it, its tooltip on hover. */
interface TabElementActions {
  close(): void;
  select(): void;
  hover(tabEl: HTMLElement): void;
  unhover(): void;
}

/**
 * The listed shell a tab shows the icon of: its focused pane's (`shellPath`, as its tooltip names it), else,
 * for a pane of the default shell (no path), the one named as the tab's shell, else Settings' Default shell.
 */
export function tabShellOf(shells: ShellInfo[], shellPath: string | null, shellName: string, defaultShell: string): ShellInfo | null {
  if (shellPath) return findShell(shells, shellPath) ?? null;
  return shells.find((s) => s.name === shellName) ?? defaultShellOf(shells, defaultShell);
}

/**
 * A tab's element in the tab bar: its layout icon `layoutIcon` (the close button's size; tab-layout-icon.ts),
 * its title and its bell, then its corner: the activity glyph's place (off, never shown) and the close button
 * (titlebar.css). The selected tab shows its close button; another tab shows it while the mouse is over it.
 * Every tab, the selected one too, shows its icon and title. The icon is decorative: the title and the tab's
 * tooltip name what runs.
 */
export function createTabElement(tabId: string, shellName: string, layoutIcon: HTMLElement, actions: TabElementActions): {
  tabEl: HTMLElement;
  tabLabel: HTMLSpanElement;
  activityEl: HTMLSpanElement;
  bellEl: HTMLSpanElement;
} {
  const tabEl = document.createElement('div');
  tabEl.className = 'titlebar-tab';
  tabEl.dataset.tabId = tabId;

  const tabTextWrap = document.createElement('div');
  tabTextWrap.className = 'tab-text';

  const activityEl = document.createElement('span');
  activityEl.className = 'tab-activity';
  activityEl.textContent = ' ';

  // Its icon (BELL_ICON), hidden (tab-bell-quiet) but while it rings, until its fade ends. Made once: WebKit
  // keeps every node an innerHTML or textContent replaces (set-text.ts), so the icon is shown and hidden, not
  // made again at each ring.
  const bellEl = document.createElement('span');
  bellEl.className = 'tab-bell tab-bell-quiet';
  bellEl.innerHTML = BELL_ICON;
  bellEl.addEventListener('animationend', () => {
    bellEl.classList.remove('tab-bell-fade');
    bellEl.classList.add('tab-bell-quiet');
    bellEl.removeAttribute('role');
    bellEl.removeAttribute('aria-label');
  });

  // The glyph's place in the tab's corner, where the close button is (`tab-status-activity`): the activity
  // glyph is off (2027-01-02: the layout icon's blink shows activity), so it never shows. The bell at the
  // title's end, shown with Settings' Show tab activity.
  const glyphStatus = document.createElement('span');
  glyphStatus.className = 'tab-status tab-status-activity';
  glyphStatus.appendChild(activityEl);
  glyphStatus.style.display = 'none';
  const bellStatus = document.createElement('span');
  bellStatus.className = 'tab-status tab-status-bell';
  bellStatus.appendChild(bellEl);
  if (!getSettings().showTabActivity) bellStatus.style.display = 'none';

  const tabLabel = document.createElement('span');
  tabLabel.textContent = shellName;
  tabLabel.className = 'tab-title';

  // The layout icon left of the title, the bell at the title's end.
  tabTextWrap.append(tabLabel, bellStatus);
  tabEl.append(layoutIcon, tabTextWrap);

  const closeBtn = document.createElement('button');
  closeBtn.className = 'tab-close';
  closeBtn.textContent = '×';
  closeBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    actions.close();
  });
  // The corner: the glyph and the close button in one place, one showing at a time.
  const corner = document.createElement('span');
  corner.className = 'tab-corner';
  corner.append(glyphStatus, closeBtn);
  tabEl.appendChild(corner);

  tabEl.addEventListener('click', () => {
    actions.select();
  });

  tabEl.addEventListener('mouseenter', (e) => {
    if (e.buttons === 0) actions.hover(tabEl);
  });
  tabEl.addEventListener('mouseleave', () => actions.unhover());
  tabEl.addEventListener('mousedown', () => actions.unhover());

  return { tabEl, tabLabel, activityEl, bellEl };
}

export interface TabSession {
  id: string;
  shellName: string;
  container: HTMLElement;
  tabElement: HTMLElement;
  tabLabel: HTMLSpanElement;
  /** Its layout icon, left of its title: its panes in their shells' colors, blinking at output (tab-layout-icon.ts). */
  layoutIcon: TabLayoutIcon;
  viewTree: SplitViewTree;
  /** The tab's activity glyph, over all its panes (activity-glyph.ts, decision 21): off (never enabled) since 2027-01-02. */
  tabGlyph: TabGlyph;
  glyph: Glyph;
  activityEl: HTMLSpanElement;
  bellEl: HTMLSpanElement;
  bellPending: boolean;
}

/** A tab's tree as its glyph lays a hidden tab out. */
export function glyphNode(node: ViewNode | null): GlyphNode | null {
  if (!node) return null;
  if (node.kind === 'leaf') return { kind: 'leaf', paneId: node.paneId };
  return {
    kind: 'split', direction: node.direction, sizes: node.sizes, ...(node.shown ? { shown: node.shown } : {}),
    children: node.children.map((c) => glyphNode(c)!),
  };
}

/** `el` (position: fixed) put over `rect`. */
export function place(el: HTMLElement, rect: Rect): void {
  el.style.left = `${rect.left}px`;
  el.style.top = `${rect.top}px`;
  el.style.width = `${rect.width}px`;
  el.style.height = `${rect.height}px`;
}

/** A claimed payload's sessions by pane id, and each pane's carried options, as `buildLayout` takes them. */
export function carriedParts(payload: TearOffPayload): { sessions: Map<string, PaneSession>; carried: (paneId: string) => ReturnType<typeof carriedOptions> } {
  const bySession = Object.entries(payload.panes);
  const sessions = new Map<string, PaneSession>(bySession.map(([sessionId, pane]) => [pane.paneId, { sessionId, ...(pane.failed ? { failed: pane.failed } : {}) }]));
  const panes = new Map(bySession.map(([, pane]) => [pane.paneId, pane]));
  return { sessions, carried: (paneId) => carriedOptions(panes.get(paneId)!) };
}

/** What TabManager's collaborators reach the window's tabs by (tab-manager.ts makes it). */
export interface TabsHost {
  /** The tabs, by id. */
  readonly tabs: ReadonlyMap<string, TabSession>;
  readonly tabBar: HTMLElement;
  /** The selected tab's id, or null. */
  readonly activeTabId: string | null;
  /** The pane of session `sessionId`, in any tab. */
  leafOf(sessionId: string): ViewLeaf | undefined;
  tabIds(): string[];
  switchTab(tabId: string): void;
  reorderTab(fromIndex: number, toIndex: number): void;
  /** A new tab, its tree made by `init`, before the tab at `insertBeforeIndex` (else last); its id. */
  setupTab(shellName: string, init: (tree: SplitViewTree, container: HTMLElement) => void, insertBeforeIndex?: number): string;
  /** Tab `tabId` removed from this window, its panes' sessions kept. */
  detachTab(tabId: string): void;
}

/** `layout` as a new tab's (a pane dragged out into a tab of its own): Maximize Focused Pane by Default's. */
export function asNewTab(layout: Omit<TabLayout, 'maximizeFocusedPane'>): TabLayout {
  return getSettings().maximizeFocusedPaneByDefault ? { ...layout, maximizeFocusedPane: true } : layout;
}

/** A tab as saved, or null if it has no pane. */
export function tabLayout(tab: TabSession): TabLayout | null {
  const root = tab.viewTree.captureLayout();
  if (!root) return null;
  const maximize = tab.viewTree.maximizeFocused ? { maximizeFocusedPane: true as const } : {};
  return { shellName: tab.shellName, title: tab.tabLabel.textContent || tab.shellName, focusedPane: tab.viewTree.focusedLeaf?.paneId ?? null, root, ...maximize };
}

/** A tab's tooltip: its focused pane's shell, folder and titles (titles.ts), after the mouse rests on the tab. */
export class TabTooltip {
  private el: HTMLElement | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The tab the tooltip is for, while it shows or waits to. */
  tabId: string | null = null;

  constructor(private readonly tabs: () => ReadonlyMap<string, TabSession>) {}

  schedule(tabId: string, tabEl: HTMLElement): void {
    this.hide();
    this.tabId = tabId;
    this.timer = setTimeout(() => {
      this.rowsFor(tabId).then((rows) => {
        if (this.tabId !== tabId || !rows || !tabEl.isConnected) return;
        this.show(rows, tabEl);
      }).catch(warnWith('tab', 'Could not show the tab\'s tooltip:'));
    }, TOOLTIP_DELAY_MS);
  }

  private async rowsFor(tabId: string): Promise<[string, string][] | null> {
    const tab = this.tabs().get(tabId);
    if (!tab?.viewTree.root) return null;
    const leaf = tab.viewTree.focusedLeaf ?? tab.viewTree.findFirstLeaf(tab.viewTree.root);
    if (!leaf) return null;
    let shell = tab.shellName;
    if (leaf.shellPath) {
      const path = leaf.shellPath.toLowerCase();
      shell = (await listShells()).find((s) => s.path.toLowerCase() === path)?.name ?? leaf.shellPath;
    }
    return tabTooltipRows({ shell, cwd: leaf.cwd, tabTitle: leaf.tabTitle, windowTitle: leaf.windowTitle });
  }

  private show(rows: [string, string][], tabEl: HTMLElement): void {
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.className = 'tab-tooltip';
      document.body.appendChild(this.el);
    }
    const tip = this.el;
    tip.replaceChildren(...rows.map(([label, value]) => {
      const row = document.createElement('div');
      const name = document.createElement('span');
      name.className = 'tab-tooltip-label';
      name.textContent = label;
      row.append(name, value);
      return row;
    }));
    // Measure before placing: below the tab, kept inside the window.
    tip.style.visibility = 'hidden';
    tip.hidden = false;
    const tabRect = tabEl.getBoundingClientRect();
    const left = Math.max(4, Math.min(tabRect.left, window.innerWidth - tip.offsetWidth - 4));
    tip.style.left = `${left}px`;
    tip.style.top = `${tabRect.bottom + 4}px`;
    tip.style.visibility = '';
  }

  hide(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.tabId = null;
    if (this.el) this.el.hidden = true;
  }
}
