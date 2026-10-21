import { withBrowserArgs } from './audio/policy';
import { invoke } from '@tauri-apps/api/core';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { SplitViewTree, ViewLeaf, disposeLeafParts, spawnSession } from './split-view';
import { SCROLLBACK_LINES } from './scrollback';
import type { LeafOptions } from './split-view';
import { spawnPanes } from './failed-pane';
import { paneLayouts, spawnCwd } from './layout';
import type { TabLayout } from './layout';
import { TabDragController, TearOffAnchor, tearOffWindowOrigin } from './tab-drag';
import { getSettings } from './settings';
import { listShells } from './shell-picker';
import { tabLabel, tabTooltipRows } from './titles';
import { saveContent } from './protocol/handlers/line-feed';
import type { SavedContent } from './protocol/handlers/line-feed';
import { carriedContentKey, takeCarriedContent } from './carried';
import { carryConsent, takeCarriedConsent } from './consent-prompt';
import { paneExited } from './process-exit';

export type NewButtonMode = 'tab' | 'window';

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

/**
 * The session a torn-off tab takes to its new window: the one the tab is
 * keyed by, or, once that pane is gone (a split's first pane closed, a
 * restored placeholder replaced by the default shell), its first pane's.
 * Its other panes close. Null for a tab with no pane.
 */
export function tearOffSession(tabId: string, leafSessionIds: string[]): string | null {
  return leafSessionIds.includes(tabId) ? tabId : leafSessionIds[0] ?? null;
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
      onTearOff: (sessionId, screenX, screenY, anchor) => this.tearOffTab(sessionId, screenX, screenY, anchor),
      canTearOff: () => true,
      onDragMove: (sessionId, screenX, screenY) => {
        const tab = this.tabs.get(sessionId);
        if (!tab) return;
        emit('tab-drag-hover', {
          sessionId,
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
    this._setupTab(sessionId, shellName, (tree, container) => {
      tree.createLeaf(sessionId, container, shellPath, { paneId });
    });
  }

  /** Take over a running session from another window, keeping its pane id and configuration. */
  async adoptSession(sessionId: string, shellName: string, insertBeforeIndex?: number): Promise<void> {
    // What the tab carried is taken first, so a failed adopt leaves nothing behind.
    let content: SavedContent[] | null = null;
    let consent: 'y' | 'n' | null = null;
    try {
      content = takeCarriedContent(localStorage, sessionId);
      consent = takeCarriedConsent(localStorage, sessionId);
    } catch {
      // No storage: the content is lost, and the pane asks again, as a new one does.
    }
    // Its output comes here from now on, and it ends with this window (fails if it has ended).
    await invoke('adopt_session', { sessionId });
    let shellPath: string | null = null;
    const opts: LeafOptions = {};
    try {
      const meta = JSON.parse((await invoke<string | null>('get_session_meta', { sessionId })) ?? 'null');
      if (meta && typeof meta === 'object') {
        shellPath = typeof meta.shell === 'string' ? meta.shell : null;
        if (typeof meta.paneId === 'string') opts.paneId = meta.paneId;
        opts.startCwd = typeof meta.startCwd === 'string' ? meta.startCwd : null;
        opts.command = typeof meta.command === 'string' ? meta.command : null;
      }
    } catch (e) {
      console.warn('[TAB] No pane details for adopted session:', e);
    }
    opts.consent = consent;
    this._setupTab(sessionId, shellName, (tree, container) => {
      tree.createLeaf(sessionId, container, shellPath, opts);
    }, insertBeforeIndex);
    if (content) {
      try {
        this.sessionMap.get(sessionId)?.lineFeed.restoreState(content);
      } catch (e) {
        console.warn('[TAB] Failed to restore iframe state:', e);
      }
    }
  }

  /** The tabs, in tab-bar order, as saved in session and preset files. */
  captureTabs(): { tabs: TabLayout[]; activeTab: number } {
    const tabs: TabLayout[] = [];
    let activeTab = 0;
    for (const el of this.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab')) {
      const tab = this.tabs.get(el.dataset.sessionId ?? '');
      const root = tab?.viewTree.captureLayout();
      if (!tab || !root) continue;
      if (tab.id === this.activeTabId) activeTab = tabs.length;
      tabs.push({ shellName: tab.shellName, title: tab.tabLabel.textContent || tab.shellName, focusedPane: tab.viewTree.focusedLeaf?.paneId ?? null, root });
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
      // A tab is keyed by its first pane's session, as for a new tab.
      const { sessionId } = sessions.get(panes[0].id)!;
      try {
        this._setupTab(sessionId, tab.shellName, (tree) => {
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
      ids.push(sessionId);
    }
    if (ids[activeTab]) this.switchTab(ids[activeTab]);
  }

  /**
   * Each pane's buffer, serialized with colours, by pane id. With
   * `changedOnly`, null unless some pane had output since the last collection.
   */
  collectScrollback(changedOnly: boolean): Record<string, string> | null {
    const leaves = Array.from(this.tabs.values()).flatMap((tab) => tab.viewTree.getAllLeaves());
    if (changedOnly && !leaves.some((leaf) => leaf.outputSinceSnapshot)) return null;
    const scrollback: Record<string, string> = {};
    for (const leaf of leaves) {
      try {
        scrollback[leaf.paneId] = leaf.serializer.serialize({ scrollback: SCROLLBACK_LINES, excludeModes: true, excludeAltBuffer: true });
        leaf.outputSinceSnapshot = false;
      } catch (e) {
        console.warn('[TAB] Could not serialize pane:', e);
      }
    }
    return scrollback;
  }

  get tabCount(): number {
    return this.tabs.size;
  }

  private _setupTab(sessionId: string, shellName: string, init: (tree: SplitViewTree, container: HTMLElement) => void, insertBeforeIndex?: number): void {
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
        this.leafToTabId.set(leaf.sessionId, sessionId);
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
        this.updateTabTitle(sessionId);
      },
      onLeafTitleChanged: () => {
        this.updateTabTitle(sessionId);
      },
      onFocusedLeafChanged: () => {
        this.updateTabTitle(sessionId);
      },
      onLeafActivity: (_leaf, data) => {
        const tab = this.tabs.get(sessionId);
        if (!tab) return;
        for (let i = 0; i < data.length; i++) {
          tab.activityXor ^= data[i];
        }
        tab.activityEl.textContent = String.fromCharCode(0x2800 + tab.activityXor);
        tab.lastActivityTime = performance.now();
        tab.activityEl.style.color = 'rgb(255,255,127)';
        this.startActivityColorLoop();
      },
      onLeafBell: (_leaf) => {
        const tab = this.tabs.get(sessionId);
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
      this.closeTab(sessionId);
    };

    viewTree.onSavePreset = (x, y) => this.onSavePresetRequested?.(x, y);
    viewTree.onSaveTemplate = (x, y) => {
      const root = viewTree.captureLayout();
      if (!root) return;
      const shellName = this.tabs.get(sessionId)?.shellName ?? 'Terminal';
      this.onSaveTemplateRequested?.(x, y, { shellName, focusedPane: viewTree.focusedLeaf?.paneId ?? null, root });
    };

    init(viewTree, container);

    // Build tab DOM element
    const tabEl = document.createElement('div');
    tabEl.className = 'titlebar-tab';
    tabEl.dataset.sessionId = sessionId;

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
      this.closeTab(sessionId);
    });
    tabEl.appendChild(closeBtn);

    tabEl.addEventListener('click', () => {
      this.switchTab(sessionId);
    });

    tabEl.addEventListener('mouseenter', (e) => {
      if (e.buttons === 0) this.scheduleTabTooltip(sessionId, tabEl);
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
      id: sessionId,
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

    this.tabs.set(sessionId, tab);
    this.switchTab(sessionId);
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

  /** Remove tab `tabId` from this window, keeping the PTY of its pane `sessionId` (see `tearOffSession`). */
  private detachTab(tabId: string, sessionId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    // For detach, export iframe state from the primary leaf
    const primaryLeaf = this.sessionMap.get(sessionId);
    if (primaryLeaf) {
      const iframeState = primaryLeaf.lineFeed.exportState();
      if (iframeState.length > 0) saveContent(localStorage, carriedContentKey(sessionId), iframeState);
      // The user's Allow or Deny goes with the pane: the adopting window does not ask again.
      carryConsent(localStorage, sessionId, primaryLeaf.protocol.userConsent());
    }

    // Close all split sessions except the primary one
    this.closeNonPrimaryLeaves(tab, sessionId);

    // Now dispose the primary leaf's frontend resources (but NOT the PTY)
    if (primaryLeaf) {
      disposeLeafParts(primaryLeaf);
      this.sessionMap.delete(sessionId);
      this.leafToTabId.delete(sessionId);
    }

    // Remove DOM
    tab.container.remove();
    tab.tabElement.remove();

    this.tabs.delete(tabId);

    // Switch to another tab or close window
    if (this.activeTabId === tabId) {
      const remaining = Array.from(this.tabs.keys());
      if (remaining.length > 0) {
        this.switchTab(remaining[remaining.length - 1]);
      }
    }
  }

  private closeNonPrimaryLeaves(tab: TabSession, primarySessionId: string): void {
    // Collect all session IDs in this tab's view tree, close non-primary ones
    const leaves = this.collectLeaves(tab.viewTree.root);
    for (const leaf of leaves) {
      if (leaf.sessionId !== primarySessionId) {
        invoke('close_session', { sessionId: leaf.sessionId }).catch(() => {});
        disposeLeafParts(leaf);
        this.sessionMap.delete(leaf.sessionId);
        this.leafToTabId.delete(leaf.sessionId);
      }
    }
  }

  private collectLeaves(node: import('./split-view').ViewNode | null): ViewLeaf[] {
    if (!node) return [];
    if (node.kind === 'leaf') return [node];
    const leaves: ViewLeaf[] = [];
    for (const child of node.children) {
      leaves.push(...this.collectLeaves(child));
    }
    return leaves;
  }

  async tearOffTab(tabId: string, screenX: number, screenY: number, anchor: TearOffAnchor): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const sessionId = tearOffSession(tabId, this.collectLeaves(tab.viewTree.root).map((leaf) => leaf.sessionId));
    if (!sessionId) return;

    const shellName = tab.shellName;
    const wasLastTab = this.tabs.size === 1;

    // On its way to another window: this one closing or reloading leaves it running.
    await invoke('release_session', { sessionId }).catch(() => {});
    this.detachTab(tabId, sessionId);

    const sourceLabel = getCurrentWindow().label;
    await emit('tab-drop', { sessionId, shellName, screenX, screenY, sourceLabel });

    const accepted = await new Promise<boolean>((resolve) => {
      let settled = false;
      const timeout = setTimeout(() => {
        if (!settled) {
          settled = true;
          unlisten();
          resolve(false);
        }
      }, 300);

      let unlisten = () => {};
      listen<{ sessionId: string }>('tab-drop-accepted', (event) => {
        if (event.payload.sessionId === sessionId && !settled) {
          settled = true;
          clearTimeout(timeout);
          unlisten();
          resolve(true);
        }
      }).then((fn) => {
        unlisten = fn;
        if (settled) fn();
      });
    });

    if (!accepted) {
      const label = `termpaper-${Date.now()}`;
      // That window closing or reloading before it adopts the session ends it.
      await invoke('release_session', { sessionId, target: label }).catch(() => {});
      const adoptParams = `?adopt=${encodeURIComponent(sessionId)}&shellName=${encodeURIComponent(shellName)}`;
      const origin = tearOffWindowOrigin(screenX, screenY, anchor);

      new WebviewWindow(label, withBrowserArgs({
        url: `index.html${adoptParams}`,
        title: 'Termpaper',
        width: 800,
        height: 600,
        x: origin.x,
        y: origin.y,
        decorations: false,
      }));
    }

    if (wasLastTab) {
      getCurrentWindow().close();
    }
  }

  /** Open a new window, offset from this one, whose first tab runs `shellPath`. */
  async createWindow(shellPath: string, shellName: string): Promise<void> {
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    const pos = await win.outerPosition();
    const size = await win.outerSize();
    const params = new URLSearchParams({ shell: shellPath, shellName });
    new WebviewWindow(`termpaper-${Date.now()}`, withBrowserArgs({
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
              const sid = lastTab.dataset.sessionId;
              if (sid) {
                this.switchTab(sid);
                const tab = this.tabs.get(sid);
                if (tab) tab.tabElement.classList.add('tab-focused');
              }
            }
          }
        } else if (e.key === 'ArrowRight') {
          // Check if on last tab → move to + button
          const tabEls = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
          const currentIdx = tabEls.findIndex((el) => el.dataset.sessionId === this.activeTabId);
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
    const currentIdx = tabEls.findIndex((el) => el.dataset.sessionId === this.activeTabId);
    const newIdx = currentIdx + delta;
    if (newIdx < 0 || newIdx >= tabEls.length) return;

    const newSessionId = tabEls[newIdx].dataset.sessionId;
    if (!newSessionId) return;

    // Remove focus class from old tab, switch, add to new
    this.tabBar.querySelectorAll('.tab-focused').forEach((el) => el.classList.remove('tab-focused'));
    this.switchTab(newSessionId);
    const newTab = this.tabs.get(newSessionId);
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
    }, 400);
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

  switchTab(sessionId: string): void {
    const tab = this.tabs.get(sessionId);
    if (!tab) return;

    for (const [, t] of this.tabs) {
      t.container.style.display = 'none';
      t.tabElement.classList.remove('active');
    }

    tab.container.style.display = 'flex';
    tab.tabElement.classList.add('active');
    this.activeTabId = sessionId;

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

  async closeTab(sessionId: string): Promise<void> {
    const tab = this.tabs.get(sessionId);
    if (!tab) return;

    // Dispose the entire view tree (closes all PTY sessions)
    tab.viewTree.dispose();

    // Remove DOM
    tab.container.remove();
    tab.tabElement.remove();

    this.tabs.delete(sessionId);

    if (this.activeTabId === sessionId) {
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

  routeOutput(sessionId: string, data: number[]): void {
    const leaf = this.sessionMap.get(sessionId);
    if (leaf) {
      leaf.processOutput(new Uint8Array(data));
    }
  }

  routeForeground(sessionId: string, pgid: number): void {
    this.sessionMap.get(sessionId)?.protocol.foregroundChanged(pgid);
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
