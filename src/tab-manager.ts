import { newWindowOptions } from './window-options';
import { invoke } from '@tauri-apps/api/core';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { SplitViewTree, ViewLeaf, paneHistory } from './split-view';
import { spawnSession } from './session';
import type { LeafOptions } from './split-view';
import { spawnPanes } from './failed-pane';
import { paneLayouts, spawnCwd } from './layout';
import type { TabLayout } from './layout';
import { TabDragController, TearOffAnchor, tearOffWindowOrigin } from './tab-drag';
import { getSettings } from './settings';
import { listShells } from './shell-picker';
import { tabLabel, tabTooltipRows } from './titles';
import { exitCode, markExited, paneExited } from './process-exit';
import { carriedOptions, carryTab, liveSessions, parseTearOff } from './tear-off';
import type { TearOffPayload } from './tear-off';
import type { PaneSession } from './failed-pane';

export type NewButtonMode = 'tab' | 'window';

/** A pane whose session still runs: not a placeholder, and its process has not exited. */
const isLive = (leaf: ViewLeaf) => !leaf.failed && exitCode(leaf.sessionId) === undefined;

/** How long a tear-off waits for xterm to parse what a pane already has. */
const PARSE_WAIT_MS = 500;
/** How long a dropped tab waits for a window under the drop to claim it. */
const DROP_ANSWER_MS = 300;
/** How long the mouse rests on a tab before its tooltip shows. */
const TOOLTIP_DELAY_MS = 400;

/**
 * Point the shared shell dropdown at the + (new tab) or [+] (new window)
 * button: it opens under that button, and its items act on `data-mode`.
 */
export function setNewDropdownMode(mode: NewButtonMode): void {
  const dropdown = document.getElementById('titlebar-new-dropdown');
  const button = document.getElementById(mode === 'tab' ? 'titlebar-new-tab' : 'titlebar-new-window');
  if (!dropdown || !button) return;
  dropdown.dataset.mode = mode;
  dropdown.style.left = `${button.offsetLeft}px`;
}

interface TabSession {
  id: string;
  shellName: string;
  container: HTMLElement;
  tabElement: HTMLElement;
  tabLabel: HTMLSpanElement;
  tabShellLabel: HTMLSpanElement;
  viewTree: SplitViewTree;
  activityXor: number;
  activityEl: HTMLSpanElement;
  lastActivityTime: number;
  bellEl: HTMLSpanElement;
  bellPending: boolean;
}

export class TabManager {
  private tabs = new Map<string, TabSession>();
  private sessionMap = new Map<string, ViewLeaf>();
  private leafToTabId = new Map<string, string>();
  private activeTabId: string | null = null;
  private root: HTMLElement;
  private tabBar: HTMLElement;
  private dragController: TabDragController;
  private externalPlaceholder: HTMLElement | null = null;
  private externalDropIndex: number | null = null;
  private _tabBarFocused = false;
  private _tabFocusHandler: ((e: KeyboardEvent) => void) | null = null;
  /** Which new-tab/new-window button has keyboard focus in tab focus mode. */
  private _newButtonFocused: NewButtonMode | null = null;
  private _dropdownOpen = false;
  private _dropdownSelectedIndex = -1;
  private newTabBtn: HTMLElement | null = null;
  private newWindowBtn: HTMLElement | null = null;
  private newTabDropdown: HTMLElement | null = null;
  private _activityAnimating = false;
  private tooltipEl: HTMLElement | null = null;
  private tooltipTimer: ReturnType<typeof setTimeout> | null = null;
  private tooltipTabId: string | null = null;
  /** Sessions being released, waiting for the mark that their output before the hold has all arrived. */
  private heldWaits = new Map<string, () => void>();
  /** How long a tear-off waits for that mark before going on without it. */
  heldWaitMs = 2000;
  /** "Save Window as Preset…" was chosen in a pane menu at (x, y). */
  onSavePresetRequested: ((x: number, y: number) => void) | null = null;
  /** "Save Tab as Template…" was chosen in a pane menu at (x, y), for the tab `layout`. */
  onSaveTemplateRequested: ((x: number, y: number, layout: TabLayout) => void) | null = null;

  constructor(root: HTMLElement, tabBar: HTMLElement) {
    this.root = root;
    this.tabBar = tabBar;
    this.newTabBtn = document.getElementById('titlebar-new-tab');
    this.newWindowBtn = document.getElementById('titlebar-new-window');
    this.newTabDropdown = document.getElementById('titlebar-new-dropdown');

    const sourceLabel = getCurrentWindow().label;

    this.dragController = new TabDragController(tabBar, {
      onReorder: (from, to) => this.reorderTab(from, to),
      onTearOff: (tabId, screenX, screenY, anchor) => this.tearOffTab(tabId, screenX, screenY, anchor),
      canTearOff: () => true,
      onDragMove: (tabId, screenX, screenY) => {
        const tab = this.tabs.get(tabId);
        if (!tab) return;
        emit('tab-drag-hover', {
          tabId,
          shellName: tab.shellName,
          screenX,
          screenY,
          sourceLabel,
        });
      },
      onDragEnd: () => {
        emit('tab-drag-end', { sourceLabel });
      },
    });
  }

  async createTab(shellPath: string | null, shellName: string): Promise<void> {
    const paneId = crypto.randomUUID();
    const { sessionId } = await spawnSession(shellPath, { paneId });
    this._setupTab(shellName, (tree, container) => {
      tree.createLeaf(sessionId, container, shellPath, { paneId });
    });
  }

  /**
   * Take a tab torn off from another window, offered under `token`: every
   * pane, with its session, history, content and consent. False if another
   * window took it first (or it was never offered, or has expired).
   */
  async adoptTab(token: string, insertBeforeIndex?: number): Promise<boolean> {
    const payload = await this.claimTab(token);
    if (!payload) return false;
    this.openCarriedTab(payload, insertBeforeIndex);
    return true;
  }

  /** Claim a torn-off tab: its sessions are this window's from now on. Null if another window has it. */
  async claimTab(token: string): Promise<TearOffPayload | null> {
    const claim = await invoke<{ payload: string; sessions: string[] } | null>('claim_tab', { token });
    if (!claim) return null;
    const payload = parseTearOff(claim.payload);
    if (!payload) {
      // Ours now, but there is nothing to show them in: they would run with no pane.
      console.warn('[TAB] A claimed tab could not be read; ending its sessions');
      for (const sessionId of claim.sessions) invoke('close_session', { sessionId }).catch(() => {});
    }
    return payload;
  }

  /** Open a claimed tab. Each live pane then takes the output its session held while the tab moved. */
  openCarriedTab(payload: TearOffPayload, insertBeforeIndex?: number): void {
    const bySession = Object.entries(payload.panes);
    const sessions = new Map<string, PaneSession>(bySession.map(([sessionId, pane]) => [pane.paneId, { sessionId, ...(pane.failed ? { failed: pane.failed } : {}) }]));
    const panes = new Map(bySession.map(([, pane]) => [pane.paneId, pane]));
    let tabId: string;
    try {
      tabId = this._setupTab(payload.tab.shellName, (tree) => {
        tree.buildLayout(payload.tab.root, sessions, {}, false, (paneId) => carriedOptions(panes.get(paneId)!));
        if (payload.tab.focusedPane) tree.focusPane(payload.tab.focusedPane);
      }, insertBeforeIndex);
    } catch (e) {
      // The tab could not be built: its shells would run with no pane.
      console.warn('[TAB] Could not open a torn-off tab:', e);
      for (const sessionId of liveSessions(payload)) invoke('close_session', { sessionId }).catch(() => {});
      return;
    }
    const tab = this.tabs.get(tabId)!;
    for (const leaf of tab.viewTree.getAllLeaves()) {
      const pane = payload.panes[leaf.sessionId];
      if (!pane) continue;
      if (pane.content.length > 0) {
        try {
          leaf.lineFeed.restoreState(pane.content);
        } catch (e) {
          console.warn('[TAB] Failed to restore iframe state:', e);
        }
      }
      // Torn off between its process exiting 0 and its pane closing: it closes here, as it would have there.
      if (pane.exited?.code === 0) tab.viewTree.closePane(leaf);
    }
  }

  /** A tab as saved, or null if it has no pane. */
  private tabLayout(tab: TabSession): TabLayout | null {
    const root = tab.viewTree.captureLayout();
    if (!root) return null;
    return { shellName: tab.shellName, title: tab.tabLabel.textContent || tab.shellName, focusedPane: tab.viewTree.focusedLeaf?.paneId ?? null, root };
  }

  /** The tabs, in tab-bar order, as saved in session and preset files. */
  captureTabs(): { tabs: TabLayout[]; activeTab: number } {
    const tabs: TabLayout[] = [];
    let activeTab = 0;
    for (const el of this.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab')) {
      const tab = this.tabs.get(el.dataset.tabId ?? '');
      const layout = tab && this.tabLayout(tab);
      if (!tab || !layout) continue;
      if (tab.id === this.activeTabId) activeTab = tabs.length;
      tabs.push(layout);
    }
    return { tabs, activeTab };
  }

  /**
   * Open saved tabs: spawn every pane's shell in its folder, rebuild the
   * splits, and write each pane's saved history above its new prompt.
   * `runCommands` types each pane's initial command once its shell is up.
   */
  async restoreTabs(tabs: TabLayout[], activeTab: number, scrollback: Record<string, string>, runCommands: boolean): Promise<void> {
    const ids: string[] = [];
    for (const tab of tabs) {
      const panes = paneLayouts(tab.root);
      // A pane whose shell fails to start is a placeholder that says so; the rest restore.
      const sessions = await spawnPanes(panes, (pane) =>
        spawnSession(pane.shell, { paneId: pane.id, cwd: spawnCwd(pane), startCwd: pane.startCwd, command: pane.command }));
      let tabId: string;
      try {
        tabId = this._setupTab(tab.shellName, (tree) => {
          tree.buildLayout(tab.root, sessions, scrollback, runCommands);
          if (tab.focusedPane) tree.focusPane(tab.focusedPane);
        });
      } catch (e) {
        // The tab could not be built: its shells would run with no pane.
        console.warn('[TAB] Could not restore a tab:', e);
        for (const s of sessions.values()) {
          if (!s.failed) invoke('close_session', { sessionId: s.sessionId }).catch(() => {});
        }
        continue;
      }
      ids.push(tabId);
    }
    if (ids[activeTab]) this.switchTab(ids[activeTab]);
  }

  /** Each pane's buffer as last collected, by pane id (see `collectScrollback`). */
  private collected = new Map<string, string | null>();
  /** Panes whose serialization failed, so that is logged once. */
  private unserializable = new Set<string>();

  /**
   * Each pane's buffer, serialized with colours, by pane id. Only the panes
   * with output since the last collection (or not collected yet) are
   * serialized again: the rest are as collected then. With `changedOnly`,
   * null unless some pane is.
   */
  collectScrollback(changedOnly: boolean): Record<string, string> | null {
    const leaves = Array.from(this.tabs.values()).flatMap((tab) => tab.viewTree.getAllLeaves());
    const live = new Set(leaves.map((leaf) => leaf.paneId));
    for (const paneId of this.collected.keys()) if (!live.has(paneId)) this.collected.delete(paneId);
    const changed = leaves.filter((leaf) => leaf.outputSinceSnapshot || !this.collected.has(leaf.paneId));
    if (changedOnly && changed.length === 0) return null;
    for (const leaf of changed) {
      try {
        this.collected.set(leaf.paneId, paneHistory(leaf));
      } catch (e) {
        // Kept as last collected (none if never): it is not tried again until it has new output.
        if (!this.collected.has(leaf.paneId)) this.collected.set(leaf.paneId, null);
        if (!this.unserializable.has(leaf.paneId)) {
          this.unserializable.add(leaf.paneId);
          console.warn('[TAB] Could not serialize pane:', e);
        }
      }
      leaf.outputSinceSnapshot = false;
    }
    const scrollback: Record<string, string> = {};
    for (const leaf of leaves) {
      const history = this.collected.get(leaf.paneId);
      if (history != null) scrollback[leaf.paneId] = history;
    }
    return scrollback;
  }

  get tabCount(): number {
    return this.tabs.size;
  }

  /** The tabs' ids, in tab-bar order (the self-test reads them). */
  tabIds(): string[] {
    return Array.from(this.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab'))
      .map((el) => el.dataset.tabId ?? '')
      .filter((id) => this.tabs.has(id));
  }

  get activeTab(): string | null {
    return this.activeTabId;
  }

  /** A tab's split tree (the self-test drives it), or null. */
  treeOf(tabId: string): SplitViewTree | null {
    return this.tabs.get(tabId)?.viewTree ?? null;
  }

  /** A tab's tab-bar element, or null. */
  tabElementOf(tabId: string): HTMLElement | null {
    return this.tabs.get(tabId)?.tabElement ?? null;
  }

  private _setupTab(shellName: string, init: (tree: SplitViewTree, container: HTMLElement) => void, insertBeforeIndex?: number): string {
    // Its own id: its panes, and their sessions, come and go.
    const tabId = `tab-${crypto.randomUUID()}`;
    // Create container div (hidden initially)
    const container = document.createElement('div');
    container.style.display = 'none';
    container.style.width = '100%';
    container.style.height = '100%';
    this.root.appendChild(container);

    // Create view tree with callbacks to maintain sessionMap
    const viewTree = new SplitViewTree(container, {
      onLeafCreated: (leaf) => {
        this.sessionMap.set(leaf.sessionId, leaf);
        this.leafToTabId.set(leaf.sessionId, tabId);
        // Made in a tab not shown (restoring, or a new tab before it is switched to): no context until shown.
        if (tabId !== this.activeTabId) leaf.renderer.release();
        // Exit tab focus mode when any terminal receives focus
        const textarea = leaf.terminal.textarea;
        if (textarea) {
          textarea.addEventListener('focus', () => {
            if (this._tabBarFocused) this.exitTabFocusMode();
          });
        }
      },
      onLeafRemoved: (leaf) => {
        this.sessionMap.delete(leaf.sessionId);
        this.leafToTabId.delete(leaf.sessionId);
        this.updateTabTitle(tabId);
      },
      onLeafTitleChanged: () => {
        this.updateTabTitle(tabId);
      },
      onFocusedLeafChanged: () => {
        this.updateTabTitle(tabId);
      },
      onLeafActivity: (_leaf, data) => {
        const tab = this.tabs.get(tabId);
        if (!tab) return;
        for (let i = 0; i < data.length; i++) {
          tab.activityXor ^= data[i];
        }
        tab.activityEl.textContent = String.fromCharCode(0x2800 + tab.activityXor);
        tab.lastActivityTime = performance.now();
        tab.activityEl.style.color = 'rgb(255,255,127)';
        this.startActivityColorLoop();
      },
      onLeafHeld: (leaf) => this.routeHeld(leaf.sessionId),
      onLeafExit: (leaf, code) => this.routeExit(leaf.sessionId, code),
      onLeafBell: (_leaf) => {
        const tab = this.tabs.get(tabId);
        if (!tab) return;
        tab.bellEl.textContent = '\u{1F514}';
        tab.bellEl.classList.remove('tab-bell-fade');
        if (tab.id === this.activeTabId) {
          // Active tab: start fade immediately
          void tab.bellEl.offsetWidth; // force reflow
          tab.bellEl.classList.add('tab-bell-fade');
          tab.bellPending = false;
        } else {
          // Background tab: keep visible until switched to
          tab.bellPending = true;
        }
      },
    });

    viewTree.onEdgeNavigation = (direction) => {
      if (direction === 'up') this.enterTabFocusMode();
    };

    viewTree.onCloseLastPane = () => {
      this.closeTab(tabId);
    };

    viewTree.onSavePreset = (x, y) => this.onSavePresetRequested?.(x, y);
    viewTree.onSaveTemplate = (x, y) => {
      const root = viewTree.captureLayout();
      if (!root) return;
      const shellName = this.tabs.get(tabId)?.shellName ?? 'Terminal';
      this.onSaveTemplateRequested?.(x, y, { shellName, focusedPane: viewTree.focusedLeaf?.paneId ?? null, root });
    };

    init(viewTree, container);

    // Build tab DOM element
    const tabEl = document.createElement('div');
    tabEl.className = 'titlebar-tab';
    tabEl.dataset.tabId = tabId;

    const tabTextWrap = document.createElement('div');
    tabTextWrap.style.cssText = 'flex: 1; overflow: hidden; display: flex; flex-direction: column; justify-content: center; line-height: 1.2;';

    const tabShellLabel = document.createElement('span');
    tabShellLabel.textContent = shellName;
    tabShellLabel.style.cssText = 'flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 0.9em; opacity: 0.5;';

    const activityEl = document.createElement('span');
    activityEl.className = 'tab-activity';
    activityEl.textContent = ' ';

    const bellEl = document.createElement('span');
    bellEl.className = 'tab-bell';
    bellEl.textContent = ' ';
    bellEl.addEventListener('animationend', () => {
      bellEl.classList.remove('tab-bell-fade');
      bellEl.textContent = ' ';
    });

    const statusContainer = document.createElement('span');
    statusContainer.className = 'tab-status';
    statusContainer.appendChild(bellEl);
    statusContainer.appendChild(activityEl);
    if (!getSettings().showTabActivity) statusContainer.style.display = 'none';

    const shellRow = document.createElement('div');
    shellRow.style.cssText = 'display: flex; overflow: hidden;';
    shellRow.appendChild(tabShellLabel);
    shellRow.appendChild(statusContainer);

    const tabLabel = document.createElement('span');
    tabLabel.textContent = shellName;
    tabLabel.style.cssText = 'overflow: hidden; text-overflow: ellipsis; white-space: nowrap;';

    tabTextWrap.appendChild(shellRow);
    tabTextWrap.appendChild(tabLabel);
    tabEl.appendChild(tabTextWrap);

    const closeBtn = document.createElement('button');
    closeBtn.className = 'tab-close';
    closeBtn.textContent = '\u00d7';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.closeTab(tabId);
    });
    tabEl.appendChild(closeBtn);

    tabEl.addEventListener('click', () => {
      this.switchTab(tabId);
    });

    tabEl.addEventListener('mouseenter', (e) => {
      if (e.buttons === 0) this.scheduleTabTooltip(tabId, tabEl);
    });
    tabEl.addEventListener('mouseleave', () => this.hideTabTooltip());
    tabEl.addEventListener('mousedown', () => this.hideTabTooltip());

    if (insertBeforeIndex !== undefined) {
      const existingTabs = this.tabBar.querySelectorAll('.titlebar-tab');
      const refNode = existingTabs[insertBeforeIndex];
      if (refNode) {
        this.tabBar.insertBefore(tabEl, refNode);
      } else {
        this.tabBar.appendChild(tabEl);
      }
    } else {
      this.tabBar.appendChild(tabEl);
    }
    this.dragController.attachTab(tabEl);

    const tab: TabSession = {
      id: tabId,
      shellName,
      tabShellLabel,
      container,
      tabElement: tabEl,
      tabLabel,
      viewTree,
      activityXor: 0,
      activityEl,
      lastActivityTime: 0,
      bellEl,
      bellPending: false,
    };

    this.tabs.set(tabId, tab);
    this.switchTab(tabId);
    return tabId;
  }

  reorderTab(fromIndex: number, toIndex: number): void {
    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab'));
    const tabEl = tabs[fromIndex];
    if (!tabEl) return;

    const targetEl = tabs[toIndex];
    if (targetEl) {
      this.tabBar.insertBefore(tabEl, targetEl);
    } else {
      this.tabBar.appendChild(tabEl);
    }
  }

  showExternalDropPlaceholder(localX: number): void {
    if (!this.externalPlaceholder) {
      this.externalPlaceholder = document.createElement('div');
      this.externalPlaceholder.className = 'tab-drag-placeholder';
    }

    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    let insertBefore: HTMLElement | null = null;
    let insertIndex = tabs.length;

    for (let i = 0; i < tabs.length; i++) {
      const rect = tabs[i].getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (localX < midX) {
        insertBefore = tabs[i];
        insertIndex = i;
        break;
      }
    }

    if (insertBefore) {
      this.tabBar.insertBefore(this.externalPlaceholder, insertBefore);
    } else {
      const lastTab = tabs[tabs.length - 1];
      if (lastTab) {
        lastTab.after(this.externalPlaceholder);
      } else {
        this.tabBar.appendChild(this.externalPlaceholder);
      }
    }

    this.externalDropIndex = insertIndex;
  }

  hideExternalDropPlaceholder(): void {
    if (this.externalPlaceholder) {
      this.externalPlaceholder.remove();
      this.externalPlaceholder = null;
    }
    this.externalDropIndex = null;
  }

  getExternalDropIndex(): number | null {
    return this.externalDropIndex;
  }

  /** Remove tab `tabId` from this window, keeping every pane's session (they go with the tab). */
  private detachTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    for (const leaf of tab.viewTree.getAllLeaves()) {
      this.sessionMap.delete(leaf.sessionId);
      this.leafToTabId.delete(leaf.sessionId);
    }
    tab.viewTree.detach();

    tab.container.remove();
    tab.tabElement.remove();
    this.tabs.delete(tabId);

    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.tabs.keys());
      if (remaining.length > 0) {
        this.switchTab(remaining[remaining.length - 1]);
      }
    }
  }

  /**
   * Tear tab `tabId` off this window, every pane and shell with it: to the
   * window it is dropped on, or to a new one at (`screenX`, `screenY`). Its
   * sessions' output waits in Rust until the window that takes it is ready.
   */
  async tearOffTab(tabId: string, screenX: number, screenY: number, anchor: TearOffAnchor): Promise<void> {
    const first = this.tabs.get(tabId);
    if (!first) return;
    const released = first.viewTree.getAllLeaves().filter(isLive).map((leaf) => leaf.sessionId);
    await this.releaseAndDrain(tabId, released);
    // An exit that came before the hold has been applied: a pane exited 0 has closed (maybe the tab
    // with it), one exited otherwise goes as exited.
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const wasLastTab = this.tabs.size === 1;
    const token = await this.offerTab(tab, released);
    if (!token) return;
    this.detachTab(tabId);

    if (!(await this.announceDrop(token, tab.shellName, screenX, screenY))) {
      await this.openWindowFor(token, tearOffWindowOrigin(screenX, screenY, anchor));
    }
    if (wasLastTab) {
      getCurrentWindow().close();
    }
  }

  /**
   * Offer tab `tab` for a window to claim; its token. Null if it cannot be:
   * it stays, the `released` sessions this window's again, and what they held comes here.
   */
  private async offerTab(tab: TabSession, released: string[]): Promise<string | null> {
    const layout = this.tabLayout(tab);
    if (!layout) {
      this.takeBack(released);
      return null;
    }
    const leaves = tab.viewTree.getAllLeaves();
    const live = leaves.filter(isLive).map((leaf) => leaf.sessionId);
    try {
      return await invoke<string>('offer_tab', { payload: JSON.stringify(carryTab(layout, leaves)), sessionIds: live });
    } catch (e) {
      console.warn('[TAB] Could not tear off the tab:', e);
      this.takeBack(released);
      return null;
    }
  }

  /** Sessions released for a tear-off that did not happen: this window's again, with what they held. */
  private takeBack(sessions: string[]): void {
    for (const sessionId of sessions) {
      // Its pane takes the output again through a new channel, starting with what was held.
      invoke('adopt_session', { sessionId })
        .then(() => this.sessionMap.get(sessionId)?.startOutput())
        .catch(() => {});
    }
  }

  /**
   * Tell the windows where the tab was dropped; true if one under that point
   * claimed it within DROP_ANSWER_MS. Listening starts first, so a quick answer is not missed.
   */
  private async announceDrop(token: string, shellName: string, screenX: number, screenY: number): Promise<boolean> {
    let answer: (accepted: boolean) => void = () => {};
    const answered = new Promise<boolean>((resolve) => { answer = resolve; });
    const unlisten = await listen<{ token: string }>('tab-drop-accepted', (event) => {
      if (event.payload.token === token) answer(true);
    });
    const timeout = setTimeout(() => answer(false), DROP_ANSWER_MS);
    await emit('tab-drop', { token, shellName, screenX, screenY, sourceLabel: getCurrentWindow().label });
    const accepted = await answered;
    clearTimeout(timeout);
    unlisten();
    return accepted;
  }

  /**
   * Open a window at `origin` to claim the tab offered under `token`. Its
   * sessions wait for that window (its closing or reloading first ends them);
   * none opens if a window the tab was dropped on claimed it meanwhile (busy, it answered late).
   */
  private async openWindowFor(token: string, origin: { x: number; y: number }): Promise<void> {
    const label = `termpaper-${Date.now()}`;
    const unclaimed = await invoke<boolean>('retarget_tab', { token, target: label }).catch(() => false);
    if (!unclaimed) return;
    new WebviewWindow(label, newWindowOptions({
      url: `index.html?claim=${encodeURIComponent(token)}`,
      title: 'Termpaper',
      width: 800,
      height: 600,
      x: origin.x,
      y: origin.y,
      decorations: false,
    }));
  }

  /**
   * Release `sessions` (on their way to another window: this one closing or
   * reloading leaves them running, and their output is held for the window
   * that takes them), then wait until the output each sent before its hold
   * has arrived (its `pty-held` mark, see `routeHeld`) and has been parsed.
   */
  private async releaseAndDrain(tabId: string, sessions: string[]): Promise<void> {
    const marks = sessions.map((sessionId) => this.untilHeld(sessionId));
    await Promise.all(sessions.map((sessionId) => invoke('release_session', { sessionId }).catch(() => {
      // Gone: its child exited just before (its exit, on its way here, may still bring the code).
      // No mark will come, and it goes as exited.
      if (exitCode(sessionId) === undefined) markExited(sessionId);
      this.routeHeld(sessionId);
    })));
    await Promise.all(marks);
    // Bounded: a pane closing as it exits 0 disposes its terminal, which then never answers.
    const parsed = (leaf: ViewLeaf) => new Promise<void>((resolve) => {
      setTimeout(resolve, PARSE_WAIT_MS);
      leaf.terminal.write('', resolve);
    });
    await Promise.all((this.tabs.get(tabId)?.viewTree.getAllLeaves() ?? []).map(parsed));
  }

  private untilHeld(sessionId: string): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.heldWaits.delete(sessionId);
        console.warn(`[TAB] No held mark from session ${sessionId} within ${this.heldWaitMs} ms; carrying its buffer as it is`);
        resolve();
      }, this.heldWaitMs);
      this.heldWaits.set(sessionId, () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }

  /** A released session's output before its hold has all arrived (`pty-held`). */
  routeHeld(sessionId: string): void {
    const done = this.heldWaits.get(sessionId);
    this.heldWaits.delete(sessionId);
    done?.();
  }

  /** Open a new window, offset from this one, whose first tab runs `shellPath`. */
  async createWindow(shellPath: string, shellName: string): Promise<void> {
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    const pos = await win.outerPosition();
    const size = await win.outerSize();
    const params = new URLSearchParams({ shell: shellPath, shellName });
    new WebviewWindow(`termpaper-${Date.now()}`, newWindowOptions({
      url: `index.html?${params}`,
      title: 'Termpaper',
      width: size.width / scale,
      height: size.height / scale,
      x: pos.x / scale + 32,
      y: pos.y / scale + 32,
      decorations: false,
    }));
  }

  enterTabFocusMode(): void {
    if (this._tabBarFocused) return;
    this._tabBarFocused = true;

    // Clear pane/iframe focus highlight
    if (this.activeTabId) {
      const tab = this.tabs.get(this.activeTabId);
      if (tab) tab.viewTree.clearFocusHighlight();
    }

    // Blur the active terminal so keystrokes don't go to the shell
    this.blurActiveTerminal();

    // Add visual indicator to active tab
    if (this.activeTabId) {
      const tab = this.tabs.get(this.activeTabId);
      if (tab) tab.tabElement.classList.add('tab-focused');
    }

    this._tabFocusHandler = (e: KeyboardEvent) => {
      if (e.type !== 'keydown') return;

      // Dropdown navigation mode (no Alt needed)
      if (this._dropdownOpen) {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          e.stopPropagation();
          this.navigateDropdown(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          this.selectDropdownItem();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          this.closeDropdown();
        }
        return;
      }

      // Enter on + or [+] button (no Alt needed)
      if (e.key === 'Enter' && this._newButtonFocused) {
        e.preventDefault();
        e.stopPropagation();
        this.openDropdown(this._newButtonFocused);
        return;
      }

      // Tab/plus-button navigation (requires Alt)
      if (!e.altKey) return;

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        e.stopPropagation();
        if (this._newButtonFocused === 'window') {
          // ArrowLeft from [+] → +; ArrowRight is a no-op
          if (e.key === 'ArrowLeft') this.focusNewButton('tab');
        } else if (this._newButtonFocused === 'tab') {
          if (e.key === 'ArrowRight') {
            this.focusNewButton('window');
          } else {
            // Move from + button back to last tab
            this.focusNewButton(null);
            const tabEls = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
            const lastTab = tabEls[tabEls.length - 1];
            if (lastTab) {
              const lastId = lastTab.dataset.tabId;
              if (lastId) {
                this.switchTab(lastId);
                const tab = this.tabs.get(lastId);
                if (tab) tab.tabElement.classList.add('tab-focused');
              }
            }
          }
        } else if (e.key === 'ArrowRight') {
          // Check if on last tab → move to + button
          const tabEls = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
          const currentIdx = tabEls.findIndex((el) => el.dataset.tabId === this.activeTabId);
          if (currentIdx === tabEls.length - 1) {
            // Focus + button
            this.tabBar.querySelectorAll('.tab-focused').forEach((el) => el.classList.remove('tab-focused'));
            this.focusNewButton('tab');
          } else {
            this.switchToAdjacentTab(1);
          }
        } else {
          this.switchToAdjacentTab(-1);
        }
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        this.exitTabFocusMode();
      }
    };
    document.addEventListener('keydown', this._tabFocusHandler, true);
  }

  exitTabFocusMode(): void {
    if (!this._tabBarFocused) return;
    this._tabBarFocused = false;

    // Remove visual indicator
    this.tabBar.querySelectorAll('.tab-focused').forEach((el) => el.classList.remove('tab-focused'));

    // Clean up new-tab/new-window button and dropdown state
    this.focusNewButton(null);
    this.closeDropdown();

    if (this._tabFocusHandler) {
      document.removeEventListener('keydown', this._tabFocusHandler, true);
      this._tabFocusHandler = null;
    }

    // Refocus active terminal
    if (this.activeTabId) {
      const tab = this.tabs.get(this.activeTabId);
      if (tab) {
        const leaf = tab.viewTree.focusedLeaf;
        if (leaf) requestAnimationFrame(() => leaf.terminal.focus());
      }
    }
  }

  private switchToAdjacentTab(delta: number): void {
    const tabEls = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    const currentIdx = tabEls.findIndex((el) => el.dataset.tabId === this.activeTabId);
    const newIdx = currentIdx + delta;
    if (newIdx < 0 || newIdx >= tabEls.length) return;

    const newTabId = tabEls[newIdx].dataset.tabId;
    if (!newTabId) return;

    // Remove focus class from old tab, switch, add to new
    this.tabBar.querySelectorAll('.tab-focused').forEach((el) => el.classList.remove('tab-focused'));
    this.switchTab(newTabId);
    const newTab = this.tabs.get(newTabId);
    if (newTab) newTab.tabElement.classList.add('tab-focused');
  }

  private blurActiveTerminal(): void {
    if (this.activeTabId) {
      const tab = this.tabs.get(this.activeTabId);
      if (tab) {
        const leaf = tab.viewTree.focusedLeaf;
        if (leaf) leaf.terminal.textarea?.blur();
      }
    }
  }

  private focusNewButton(which: NewButtonMode | null): void {
    this._newButtonFocused = which;
    this.newTabBtn?.classList.toggle('tab-focused', which === 'tab');
    this.newWindowBtn?.classList.toggle('tab-focused', which === 'window');
  }

  private openDropdown(mode: NewButtonMode): void {
    if (!this.newTabDropdown) return;
    setNewDropdownMode(mode);
    this.newTabDropdown.classList.add('open');
    this._dropdownOpen = true;
    this._dropdownSelectedIndex = 0;
    this.updateDropdownHighlight();
  }

  private closeDropdown(): void {
    if (!this.newTabDropdown) return;
    this.newTabDropdown.classList.remove('open');
    this._dropdownOpen = false;
    this._dropdownSelectedIndex = -1;
    this.newTabDropdown.querySelectorAll('.dropdown-item-focused').forEach((el) => el.classList.remove('dropdown-item-focused'));
  }

  /** Dropdown items shown for the current mode (presets show only for a new window). */
  private visibleDropdownItems(): HTMLElement[] {
    if (!this.newTabDropdown) return [];
    return Array.from(this.newTabDropdown.querySelectorAll<HTMLElement>('.dropdown-item'))
      .filter((el) => el.getClientRects().length > 0);
  }

  private navigateDropdown(delta: number): void {
    if (!this.newTabDropdown) return;
    const items = this.visibleDropdownItems();
    if (items.length === 0) return;
    this._dropdownSelectedIndex += delta;
    if (this._dropdownSelectedIndex < 0) this._dropdownSelectedIndex = items.length - 1;
    if (this._dropdownSelectedIndex >= items.length) this._dropdownSelectedIndex = 0;
    this.updateDropdownHighlight();
  }

  private updateDropdownHighlight(): void {
    if (!this.newTabDropdown) return;
    const items = this.visibleDropdownItems();
    this.newTabDropdown.querySelectorAll('.dropdown-item-focused').forEach((el) => el.classList.remove('dropdown-item-focused'));
    items.forEach((el, i) => {
      el.classList.toggle('dropdown-item-focused', i === this._dropdownSelectedIndex);
    });
  }

  private selectDropdownItem(): void {
    if (!this.newTabDropdown) return;
    const items = this.visibleDropdownItems();
    const selected = items[this._dropdownSelectedIndex];
    if (selected) {
      selected.click();
    }
    this.closeDropdown();
    this.exitTabFocusMode();
  }

  private truncateTabTitle(title: string): string {
    const MAX = 20;
    title = title.trim();
    if (title.length <= MAX) return title;

    const nonAlnum = title.search(/[^a-zA-Z0-9]/);
    const spaceIdx = title.indexOf(' ');
    const breakpoints = [nonAlnum, spaceIdx].filter(i => i > 0);
    const breakAt = breakpoints.length > 0 ? Math.min(...breakpoints) : title.length;
    const prefix = title.slice(0, Math.min(breakAt, 5));
    const remainder = title.slice(breakAt);
    const tailLen = MAX - prefix.length - 1; // 1 for ellipsis
    const tail = remainder.length > 0
      ? remainder.slice(-tailLen)
      : title.slice(-tailLen);
    return prefix + '\u2026' + tail;
  }

  private scheduleTabTooltip(tabId: string, tabEl: HTMLElement): void {
    this.hideTabTooltip();
    this.tooltipTabId = tabId;
    this.tooltipTimer = setTimeout(async () => {
      const rows = await this.tooltipRowsFor(tabId);
      if (this.tooltipTabId !== tabId || !rows || !tabEl.isConnected) return;
      this.showTabTooltip(rows, tabEl);
    }, TOOLTIP_DELAY_MS);
  }

  private async tooltipRowsFor(tabId: string): Promise<[string, string][] | null> {
    const tab = this.tabs.get(tabId);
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

  private showTabTooltip(rows: [string, string][], tabEl: HTMLElement): void {
    if (!this.tooltipEl) {
      this.tooltipEl = document.createElement('div');
      this.tooltipEl.className = 'tab-tooltip';
      document.body.appendChild(this.tooltipEl);
    }
    const tip = this.tooltipEl;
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

  private hideTabTooltip(): void {
    if (this.tooltipTimer) clearTimeout(this.tooltipTimer);
    this.tooltipTimer = null;
    this.tooltipTabId = null;
    if (this.tooltipEl) this.tooltipEl.hidden = true;
  }

  private updateTabTitle(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab?.viewTree.root) return;

    // The tab shows the focused pane's title, so any pane can title its tab.
    const leaf = tab.viewTree.focusedLeaf ?? tab.viewTree.findFirstLeaf(tab.viewTree.root);
    if (!leaf) return;

    const raw = tabLabel({ shell: tab.shellName, cwd: leaf.cwd, tabTitle: leaf.tabTitle, windowTitle: leaf.windowTitle });
    tab.tabLabel.textContent = this.truncateTabTitle(raw);
    tab.tabShellLabel.textContent = tab.shellName;
  }

  switchTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    for (const [, t] of this.tabs) {
      t.container.style.display = 'none';
      t.tabElement.classList.remove('active');
      // A hidden tab's panes give their WebGL contexts back (the webview keeps about 16).
      if (t !== tab) for (const leaf of t.viewTree.getAllLeaves()) leaf.renderer.release();
    }

    tab.container.style.display = 'flex';
    tab.tabElement.classList.add('active');
    this.activeTabId = tabId;
    // Shown again: new contexts, their canvas textures uploaded again.
    for (const leaf of tab.viewTree.getAllLeaves()) leaf.renderer.restore();
    // Pages of a tab hidden now left the screen now, and those of the tab shown reached it (RFC 3.8).
    for (const [, t] of this.tabs) for (const leaf of t.viewTree.getAllLeaves()) leaf.protocol.pages.refresh();

    // If switching to a tab with a pending bell, start the fade
    if (tab.bellPending) {
      tab.bellPending = false;
      tab.bellEl.classList.remove('tab-bell-fade');
      void tab.bellEl.offsetWidth; // force reflow
      tab.bellEl.classList.add('tab-bell-fade');
    }

    if (!this._tabBarFocused) {
      const focusTarget = tab.viewTree.focusedLeaf;
      if (focusTarget) {
        requestAnimationFrame(() => focusTarget.terminal.focus());
      }
    }
  }

  async closeTab(tabId: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    // Dispose the entire view tree (closes all PTY sessions)
    tab.viewTree.dispose();

    // Remove DOM
    tab.container.remove();
    tab.tabElement.remove();

    this.tabs.delete(tabId);

    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.tabs.keys());
      if (remaining.length > 0) {
        this.switchTab(remaining[remaining.length - 1]);
      } else {
        const { getCurrentWindow } = await import('@tauri-apps/api/window');
        getCurrentWindow().close();
      }
    }
  }

  /** The window is closing: end every pane's shell (the panes stay until the window goes). */
  endSessions(): void {
    for (const sessionId of this.sessionMap.keys()) {
      invoke('close_session', { sessionId }).catch(() => {});
    }
  }

  /** A session's process exited with `code` (null if unknown): see `paneExited`. */
  routeExit(sessionId: string, code: number | null | undefined): void {
    const leaf = this.sessionMap.get(sessionId);
    if (!leaf) return;
    const tab = this.tabs.get(this.leafToTabId.get(sessionId) ?? '');
    // Closed already if the user closed it while its last output was parsed.
    paneExited(leaf, code, () => {
      if (this.sessionMap.get(sessionId) === leaf) tab?.viewTree.closePane(leaf);
    });
  }

  applyTabActivityVisibility(show: boolean): void {
    const display = show ? '' : 'none';
    for (const [, tab] of this.tabs) {
      const status = tab.tabElement.querySelector('.tab-status') as HTMLElement | null;
      if (status) status.style.display = display;
    }
  }

  private startActivityColorLoop(): void {
    if (this._activityAnimating) return;
    this._activityAnimating = true;
    const tick = () => {
      const now = performance.now();
      let anyActive = false;
      for (const [, tab] of this.tabs) {
        if (tab.lastActivityTime === 0) continue;
        const elapsed = now - tab.lastActivityTime;
        const t = Math.min(elapsed / 30000, 1);
        const r = Math.round(255 - 128 * t);
        const g = Math.round(255 - 128 * t);
        const b = Math.round(127 + 23 * t);
        tab.activityEl.style.color = `rgb(${r},${g},${b})`;
        if (t < 1) anyActive = true;
      }
      if (anyActive) {
        requestAnimationFrame(tick);
      } else {
        this._activityAnimating = false;
      }
    };
    requestAnimationFrame(tick);
  }

  forEachTerminal(fn: (terminal: import('@xterm/xterm').Terminal, leaf: ViewLeaf) => void): void {
    for (const [, tab] of this.tabs) {
      const leaves = tab.viewTree.getAllLeaves();
      for (const leaf of leaves) fn(leaf.terminal, leaf);
    }
  }

  /** Re-apply the focused pane's minimum size in every tab, after the settings changed. */
  applyFocusSizes(): void {
    for (const tab of this.tabs.values()) tab.viewTree.applyFocusSizes();
  }
}
