/**
 * A window's tabs: `TabManager` makes, switches, reorders and closes them, each with its split tree of
 * panes (split-view.ts) and its element in the strip (tab-session.ts). Its collaborators each hold one
 * job: the strip's scroll (tab-strip.ts), the view on hover (tab-view.ts), tabs and panes carried
 * between windows (tab-carry.ts), saved, parked and checkpointed (tab-persistence.ts), and dragged and
 * dropped (tab-drop.ts).
 */
import { sshPaneExited } from './ssh/ssh-pane';
import { attachStripWheel } from './strip-wheel';
import { newWindowOptions, newWindowPlace } from './window-options';
import { setText } from './set-text';
import { invoke } from './invoke';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { emit } from '@tauri-apps/api/event';
import { currentMonitor, getCurrentWindow } from '@tauri-apps/api/window';
import { SplitViewTree, ViewLeaf } from './split-view';
import type { SplitViewCallbacks } from './split-view';
import { spawnSession } from './session';
import type { SpawnedSession } from './session';
import type { TabLayout } from './layout';
import { TabDragController, TearOffAnchor } from './tab-drag';
import { getSettings } from './settings';
import { listShells, onShellsChanged, shellIconUrl } from './shell-picker';
import { shellIconColor } from './shell-color';
import { TabLayoutIcon } from './tab-layout-icon';
import { tabLabel } from './titles';
import { holdOnExit, paneExited } from './process-exit';
import type { ParkedWindow } from './tear-off';
import { TabFocusMode, type NewButtonMode } from './tab-focus-mode';
import { PaneDragController, type DragPoint } from './pane-drag';
import type { DragPlace } from './drag-screen';
import type { Edge } from './edge-split';
import { centerCaps } from './text-center';
import { EMPTY_GLYPH, TabGlyph, type Glyph } from './activity-glyph';
import { chromeGlyphColors } from './chrome';
import { warnWith } from './log';
import { TabHover } from './tab-hover';
import { fitLine, TabFits } from './tab-fit';
import { TabCarrier } from './tab-carry';
import { TabDrops, type DragSource, type DropHere } from './tab-drop';
import { TabPersistence } from './tab-persistence';
import { createTabElement, glyphNode, tabShellOf, TabTooltip, type TabSession, type TabsHost } from './tab-session';
import { TabStrip } from './tab-strip';
import { TabView } from './tab-view';

export { setNewDropdownMode } from './tab-focus-mode';
export type { NewButtonMode } from './tab-focus-mode';

export class TabManager {
  private tabs = new Map<string, TabSession>();
  /** Told when the selected tab changes (Settings' This Tab shows the new tab's). */
  private readonly tabSwitched: (() => void)[] = [];
  private sessionMap = new Map<string, ViewLeaf>();
  private leafToTabId = new Map<string, string>();
  private activeTabId: string | null = null;
  /** Settings' Show tab activity, as last applied: whether the layout icons blink (`applyTabActivityVisibility`). */
  private activityShown = getSettings().showTabActivity;
  private root: HTMLElement;
  private tabBar: HTMLElement;
  private dragController: TabDragController;
  /** A pane dragged by its bar (pane-drag.ts). */
  private paneDrag: PaneDragController<{ tabId: string; leaf: ViewLeaf }>;
  /**
   * This page's place on the screen for a drag, where no window knows its place but it can be read (KDE on
   * Wayland, drag-screen.ts; main.ts sets it): the other windows are told the pointer by it. Null elsewhere.
   */
  dragPlace: DragPlace | null = null;
  private focusMode: TabFocusMode;
  private hover: TabHover;
  /** Each tab's title and shell, cut in the middle where too long (tab-fit.ts). */
  private fits = new TabFits();
  /** Opens the + or [+] list as a native menu and answers true, where the page does (main.ts); null: the HTML list. */
  openNativeNew: ((mode: NewButtonMode) => boolean) | null = null;
  /** "Save Window as Preset…" was chosen in a pane menu at (x, y). */
  onSavePresetRequested: ((x: number, y: number) => void) | null = null;
  /** "Save Tab as Template…" was chosen in a pane menu at (x, y), for the tab `layout`. */
  onSaveTemplateRequested: ((x: number, y: number, layout: TabLayout) => void) | null = null;

  /** What the collaborators below reach the tabs by. */
  private readonly host: TabsHost;
  /** The strip's scroll and marks (tab-strip.ts). */
  private readonly strip: TabStrip;
  /** The tab viewed on hover (tab-view.ts). */
  private readonly view: TabView;
  /** Tabs and panes carried between windows (tab-carry.ts). */
  private readonly carrier: TabCarrier;
  /** The tabs saved, parked and checkpointed (tab-persistence.ts). */
  private readonly persistence: TabPersistence;
  /** Tabs and panes dragged and dropped (tab-drop.ts). */
  private readonly drops: TabDrops;
  /** The tabs' tooltips (tab-session.ts). */
  private readonly tooltip = new TabTooltip(() => this.tabs);

  constructor(root: HTMLElement, tabBar: HTMLElement) {
    this.root = root;
    this.tabBar = tabBar;
    const manager = this;
    this.host = {
      get tabs() { return manager.tabs; },
      get tabBar() { return manager.tabBar; },
      get activeTabId() { return manager.activeTabId; },
      leafOf: (sessionId) => this.sessionMap.get(sessionId),
      tabIds: () => this.tabIds(),
      switchTab: (tabId) => this.switchTab(tabId),
      reorderTab: (from, to) => this.reorderTab(from, to),
      setupTab: (shellName, init, insertBeforeIndex) => this.setupTab(shellName, init, insertBeforeIndex),
      detachTab: (tabId) => this.detachTab(tabId),
    };
    this.strip = new TabStrip(tabBar, (tabId) => this.tabElementOf(tabId));
    this.view = new TabView(this.host);
    this.carrier = new TabCarrier(this.host);
    this.persistence = new TabPersistence(this.host, this.carrier);
    this.drops = new TabDrops(this.host, this.carrier, this.strip, () => this.paneDrag.isDragging, () => this.dragPlace);
    this.focusMode = new TabFocusMode({
      tabBar,
      activeTab: () => this.activeTabId,
      switchTab: (tabId) => this.switchTab(tabId),
      tabElementOf: (tabId) => this.tabElementOf(tabId),
      openNativeNew: (mode) => this.openNativeNew?.(mode) ?? false,
      activePane: () => {
        const tree = this.activeTabId ? this.tabs.get(this.activeTabId)?.viewTree : null;
        return tree ? { clearFocusHighlight: () => tree.clearFocusHighlight(), terminal: tree.focusedLeaf?.terminal ?? null } : null;
      },
    });

    // A shells file changed: each tab's icon found again (its shell's own, or a new one).
    onShellsChanged(() => { for (const tabId of this.tabs.keys()) this.showShells(tabId); });

    const sourceLabel = getCurrentWindow().label;

    this.dragController = new TabDragController(tabBar, {
      onReorder: (from, to) => this.reorderTab(from, to),
      onTearOff: (tabId, screenX, screenY, anchor) => {
        this.dragPlace?.end();
        this.drops.tearOffTab(tabId, screenX, screenY, anchor).catch(warnWith('tab', 'Could not tear off the tab:'));
      },
      canTearOff: () => true,
      onDragMove: (tabId, screenX, screenY, clientX, clientY) => {
        const tab = this.tabs.get(tabId);
        if (!tab) return;
        this.drops.tellHover({ clientX, clientY, screenX, screenY }, { tabId, shellName: tab.shellName, sourceLabel });
      },
      onDragEnd: () => {
        this.dragPlace?.end();
        this.drops.clearDropMark();
        emit('tab-drag-end', { sourceLabel }).catch(warnWith('tab', 'Could not tell the windows a drag ended:'));
      },
      overBody: (tabId, x, y) => {
        const here = this.drops.dropTargetAt(x, y, { kind: 'tab', tabId });
        this.drops.showDropMark(here);
        return here.kind === 'pane' || here.kind === 'center';
      },
      dropOnBody: (tabId, x, y) => {
        const here = this.drops.dropTargetAt(x, y, { kind: 'tab', tabId });
        this.drops.clearDropMark();
        if (here.kind === 'pane') {
          this.drops.dropTabIntoPane(tabId, here.tabId, here.leaf, here.edge).catch(warnWith('tab', 'Could not drop the tab into the pane:'));
          return true;
        }
        return here.kind === 'center';
      },
      leaveBody: () => this.drops.clearDropMark(),
    });

    this.paneDrag = new PaneDragController({
      move: (source, at) => this.drops.paneDragMoved(source, at),
      drop: (source, at) => this.drops.paneDropped(source, at),
      cancel: () => this.drops.paneDragEnded(),
    });

    this.hover = new TabHover(tabBar, {
      enabled: () => getSettings().viewTabOnHover,
      tabAt: (x, y) => {
        const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('.titlebar-tab');
        return el && tabBar.contains(el) ? el.dataset.tabId ?? null : null;
      },
      view: (tabId) => this.view.view(tabId),
      scrolled: () => this.view.armViewDwell(),
      ownScroll: () => this.dragController.isDragging || this.strip.isOwnScroll(),
    });
    // Shift+wheel and a sideways wheel scroll the strip (strip-wheel.ts).
    attachStripWheel(tabBar);
    // The strip's edges show where tabs are scrolled out of view (titlebar.css).
    tabBar.addEventListener('scroll', () => this.strip.showStripEdges(), { passive: true });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.strip.showStripEdges()).observe(tabBar);
    // A key goes to the selected tab's pane: its view comes back for it, so what is typed is seen. Not a
    // modifier alone: Shift is held to scroll the strip.
    document.addEventListener('keydown', (e) => {
      if (this.view.viewedTabId !== null && !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) this.view.view(null);
    }, true);
  }

  /** Open a tab running `shellPath` (the default shell if null), or, with `spawn`, a `termpaper -w` request. */
  async createTab(shellPath: string | null, shellName: string, opts: { spawn?: string } = {}): Promise<void> {
    const paneId = crypto.randomUUID();
    let spawned: SpawnedSession;
    try {
      spawned = await spawnSession(shellPath, { paneId, spawn: opts.spawn ?? null });
    } catch (e) {
      if (!opts.spawn) throw e;
      // A request that could not start says why in its pane (Enter: the default shell), never runs another.
      const error = e instanceof Error ? e.message : String(e);
      this.setupTab(shellName, (tree, container) => {
        tree.createLeaf(`failed-${crypto.randomUUID()}`, container, shellPath, { paneId, failed: { shell: shellPath, error } });
      });
      return;
    }
    this.setupTab(shellName, (tree, container) => {
      const leaf = tree.createLeaf(spawned.sessionId, container, shellPath, { paneId });
      // On a line of its own, in yellow: CR LF, so the shell's first prompt starts at column 1.
      if (spawned.notice) leaf.terminal.write(`\x1b[33m${spawned.notice}\x1b[0m\r\n`);
      if (spawned.hold) holdOnExit(spawned.sessionId);
    });
  }

  /**
   * Take a tab torn off from another window, offered under `token`: every
   * pane, with its session, history, content and consent. False if another
   * window took it first (or it was never offered, or has expired).
   */
  async adoptTab(token: string, insertBeforeIndex?: number): Promise<boolean> {
    const payload = await this.carrier.claimTab(token);
    if (!payload) return false;
    this.carrier.openCarriedTab(payload, insertBeforeIndex);
    return true;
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

  /** What a tab's tree tells it: panes made and gone, titles, focus, activity, bells, held output, exits. */
  private treeCallbacks(tabId: string): SplitViewCallbacks {
    return {
      onLeafCreated: (leaf) => {
        this.sessionMap.set(leaf.sessionId, leaf);
        this.leafToTabId.set(leaf.sessionId, tabId);
        // Made in a tab not shown (restoring, or a new tab before it is switched to): no context until shown.
        if (tabId !== this.activeTabId) leaf.renderer.release();
        // The tab's layout icon: its layout changed; and again whenever this pane's terminal resizes (a
        // divider moved). Its shell's icon on its bar and its color in the layout icon.
        this.tabs.get(tabId)?.layoutIcon.relayout();
        leaf.terminal.onResize?.(() => this.tabs.get(tabId)?.layoutIcon.relayout());
        if (this.tabs.has(tabId)) this.showShells(tabId);
        // Exit tab focus mode when any terminal receives focus: the pane's, or its mini split's.
        leaf.container.addEventListener('focusin', (e) => {
          const terminalInput = e.target instanceof HTMLTextAreaElement && e.target.classList.contains('xterm-helper-textarea');
          if (terminalInput && this.focusMode.isActive) this.exitTabFocusMode();
        });
      },
      onLeafRemoved: (leaf) => {
        this.tabs.get(tabId)?.layoutIcon.relayout();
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
      // Bytes a pane received: its box in the tab's layout icon blinks (tab-layout-icon.ts).
      onLeafActivity: (leaf) => this.tabs.get(tabId)?.layoutIcon.change(leaf.paneId),
      onLeafHeld: (leaf) => this.routeHeld(leaf.sessionId),
      onLeafExit: (leaf, code) => this.routeExit(leaf.sessionId, code),
      onLeafBell: () => {
        const tab = this.tabs.get(tabId);
        if (!tab) return;
        tab.bellEl.classList.remove('tab-bell-quiet');
        // Its name for assistive technology, while it rings (the icon itself is aria-hidden).
        tab.bellEl.setAttribute('role', 'img');
        tab.bellEl.setAttribute('aria-label', 'Bell');
        tab.bellEl.classList.remove('tab-bell-fade');
        // The selected tab's bell fades at once; another's stays until its tab is selected.
        if (tab.id === this.activeTabId) this.fadeBell(tab);
        else tab.bellPending = true;
      },
    };
  }

  private setupTab(shellName: string, init: (tree: SplitViewTree, container: HTMLElement) => void, insertBeforeIndex?: number): string {
    // Its own id: its panes, and their sessions, come and go.
    const tabId = `tab-${crypto.randomUUID()}`;
    // Hidden until the tab is switched to.
    const container = document.createElement('div');
    container.className = 'tab-content';
    container.style.display = 'none';
    this.root.appendChild(container);

    const viewTree = new SplitViewTree(container, this.treeCallbacks(tabId));
    // A new tab's: Maximize Focused Pane by Default (a restored or carried tab sets its own in `init`).
    viewTree.setMaximizeFocused(getSettings().maximizeFocusedPaneByDefault);
    // Its layout icon, laid out once the tab holds its panes (below).
    const layoutIcon = new TabLayoutIcon(() => glyphNode(viewTree.root), () => this.activityShown);

    viewTree.onEdgeNavigation = (direction) => {
      if (direction === 'up') this.enterTabFocusMode();
    };

    viewTree.onCloseLastPane = () => {
      this.closeTab(tabId).catch(warnWith('tab', 'Could not close the tab:'));
    };

    viewTree.onSavePreset = (x, y) => this.onSavePresetRequested?.(x, y);
    // A pane dragged by its bar: into another pane, or onto a strip (pane-drag.ts).
    viewTree.onHeaderPress = (leaf, e) => this.paneDrag.press(e, { tabId, leaf }, leaf.header?.title.textContent ?? '');
    viewTree.onSaveTemplate = (x, y) => {
      const root = viewTree.captureLayout();
      if (!root) return;
      const shellName = this.tabs.get(tabId)?.shellName ?? 'Terminal';
      this.onSaveTemplateRequested?.(x, y, { shellName, focusedPane: viewTree.focusedLeaf?.paneId ?? null, root });
    };

    init(viewTree, container);

    const { tabEl, tabLabel, activityEl, bellEl } = createTabElement(tabId, shellName, layoutIcon.el, {
      close: () => { this.closeTab(tabId).catch(warnWith('tab', 'Could not close the tab:')); },
      select: () => this.switchTab(tabId),
      hover: (tabEl) => this.tooltip.schedule(tabId, tabEl),
      unhover: () => this.tooltip.hide(),
    });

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
    // Its text's capitals centered in their lines, whatever the font's ascent and descent (text-center.ts).
    centerCaps(tabLabel);
    this.fits.watch(tabEl, [tabLabel]);
    this.dragController.attachTab(tabEl);

    const tab: TabSession = {
      id: tabId,
      shellName,
      layoutIcon,
      container,
      tabElement: tabEl,
      tabLabel,
      viewTree,
      // Over the tab's pane area: each pane's terminal by its box, or the tree's sizes while never shown. Off
      // (2027-01-02): never enabled, so it works nothing out; kept until it is removed.
      tabGlyph: new TabGlyph({
        area: container,
        panes: () => viewTree.getAllLeaves().map((l) => ({ paneId: l.paneId, terminal: l.terminal, container: l.container })),
        root: () => glyphNode(viewTree.root),
        enabled: () => false,
      }, (g) => {
        const shown = this.tabs.get(tabId);
        if (shown) this.showTabGlyph(shown, g);
      }),
      glyph: EMPTY_GLYPH,
      activityEl,
      bellEl,
      bellPending: false,
    };

    this.tabs.set(tabId, tab);
    layoutIcon.relayout();
    this.showShells(tabId);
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
    // Moved: where it was put can be seen, the moved tab whole.
    const moved = (tabEl as HTMLElement).dataset.tabId;
    if (moved) this.strip.reveal(moved);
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
    tab.tabGlyph.dispose();
    tab.layoutIcon.dispose();

    // Gone while only viewed on hover: the view ended as a selection ends it, the selected tab's view seen
    // again (left unseen under the view, it stayed so whatever the window did after).
    if (this.view.viewedTabId === tabId) this.view.endForSwitch();
    this.fits.unwatch(tab.tabElement);
    tab.container.remove();
    tab.tabElement.remove();
    this.tabs.delete(tabId);
    this.strip.showStripEdges();

    if (this.activeTabId === tabId) {
      const last = Array.from(this.tabs.keys()).pop();
      if (last !== undefined) {
        this.switchTab(last);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Tabs and panes dropped into panes, panes dragged by their bars
  // -------------------------------------------------------------------------

  // -------------------------------------------------------------------------
  // Saved, parked and checkpointed (tab-persistence.ts)
  // -------------------------------------------------------------------------

  /** Park this window before its page goes: every tab carried under `windowId` (tab-persistence.ts). False if it could not be. */
  parkWindow(windowId: string): Promise<boolean> {
    return this.persistence.parkWindow(windowId);
  }

  /** Checkpoint this window (src-tauri/src/checkpoint.rs) for a page that crashes. False if it could not be taken. */
  checkpointWindow(windowId: string): Promise<boolean> {
    return this.persistence.checkpointWindow(windowId);
  }

  /** The window parked under `windowId`, its sessions this page's now; null if none is. */
  claimParked(windowId: string): Promise<ParkedWindow | null> {
    return this.persistence.claimParked(windowId);
  }

  /** The window parked under `windowId` by this page taken back (its page was not recycled after all). */
  unpark(windowId: string): Promise<void> {
    return this.persistence.unpark(windowId);
  }

  /** A parked window's tabs opened here, and its tab shown. */
  openParked(parked: ParkedWindow): void {
    this.persistence.openParked(parked);
  }

  /** The tabs, in tab-bar order, as saved in session and preset files. */
  captureTabs(): { tabs: TabLayout[]; activeTab: number } {
    return this.persistence.captureTabs();
  }

  /** Open saved tabs, every pane's shell spawned and its history written back (tab-persistence.ts). */
  restoreTabs(tabs: TabLayout[], activeTab: number, scrollback: Record<string, string>, runCommands: boolean): Promise<void> {
    return this.persistence.restoreTabs(tabs, activeTab, scrollback, runCommands);
  }

  /** Each pane's buffer, serialized with colors, by pane id; with `changedOnly`, null unless some pane changed. */
  collectScrollback(changedOnly: boolean): Record<string, string> | null {
    return this.persistence.collectScrollback(changedOnly);
  }

  // -------------------------------------------------------------------------
  // Carried, dragged and dropped (tab-carry.ts, tab-drop.ts)
  // -------------------------------------------------------------------------

  /** How long a tear-off waits for a released session's held mark before going on without it. */
  get heldWaitMs(): number {
    return this.carrier.heldWaitMs;
  }

  set heldWaitMs(ms: number) {
    this.carrier.heldWaitMs = ms;
  }

  /** A released session's output before its hold has all arrived (`pty-held`). */
  routeHeld(sessionId: string): void {
    this.carrier.routeHeld(sessionId);
  }

  /** Where a drag at (`x`, `y`) in this page would land (tab-drop.ts). */
  dropTargetAt(x: number, y: number, source: DragSource): DropHere {
    return this.drops.dropTargetAt(x, y, source);
  }

  /** What a drag would land on, shown. */
  showDropMark(here: DropHere): void {
    this.drops.showDropMark(here);
  }

  /** A drag from another window at (`x`, `y`) in this page shown (`over` false: not over this window). */
  showForeignHover(x: number, y: number, over: boolean): void {
    this.drops.showForeignHover(x, y, over);
  }

  /** A tab or pane from another window, offered under `token`, dropped at (`x`, `y`) in this page (tab-drop.ts). */
  takeForeignDrop(token: string, kind: 'tab' | 'pane', x: number, y: number, answer: (accepted: boolean) => void): Promise<'accepted' | 'refused' | 'missed'> {
    return this.drops.takeForeignDrop(token, kind, x, y, answer);
  }

  /** Pane `leaf` of tab `tabId` let go on `here` (at `at`) (tab-drop.ts). */
  dropPane(tabId: string, leaf: ViewLeaf, here: DropHere, at: DragPoint): Promise<void> {
    return this.drops.dropPane(tabId, leaf, here, at);
  }

  /** Tab `tabId` dropped in the half of pane `target` of tab `targetTab` on its `edge` side (tab-drop.ts). */
  dropTabIntoPane(tabId: string, targetTab: string, target: ViewLeaf, edge: Edge): Promise<void> {
    return this.drops.dropTabIntoPane(tabId, targetTab, target, edge);
  }

  /** Tear tab `tabId` off this window, to the window it is dropped on or a new one (tab-drop.ts). */
  tearOffTab(tabId: string, screenX: number, screenY: number, anchor: TearOffAnchor): Promise<void> {
    return this.drops.tearOffTab(tabId, screenX, screenY, anchor);
  }

  /**
   * Open a new window whose first tab runs `shellPath`: the default size, offset from this one and kept on
   * its screen (newWindowPlace), not this window's size, which may fill the screen.
   */
  async createWindow(shellPath: string, shellName: string): Promise<void> {
    const win = getCurrentWindow();
    const scale = await win.scaleFactor();
    const pos = await win.outerPosition();
    const monitor = await currentMonitor().catch(() => null);
    const area = monitor && {
      x: monitor.workArea.position.x / scale,
      y: monitor.workArea.position.y / scale,
      width: monitor.workArea.size.width / scale,
      height: monitor.workArea.size.height / scale,
    };
    const place = newWindowPlace({ x: pos.x / scale, y: pos.y / scale }, area);
    const params = new URLSearchParams({ shell: shellPath, shellName });
    new WebviewWindow(`termpaper-${Date.now()}`, newWindowOptions({
      url: `index.html?${params}`,
      title: 'Termpaper',
      ...place,
      decorations: false,
    }));
  }

  /** Give the keyboard to the tab bar (tab-focus-mode.ts). */
  enterTabFocusMode(): void {
    this.focusMode.enter();
  }

  /** Give the keyboard back to the active tab's focused pane. */
  exitTabFocusMode(): void {
    this.focusMode.exit();
  }

  private updateTabTitle(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab?.viewTree.root) return;

    // The tab shows the focused pane's title, so any pane can title its tab.
    const leaf = tab.viewTree.focusedLeaf ?? tab.viewTree.findFirstLeaf(tab.viewTree.root);
    if (!leaf) return;

    const raw = tabLabel({ shell: tab.shellName, cwd: leaf.cwd, tabTitle: leaf.tabTitle, windowTitle: leaf.windowTitle });
    // A title too long for its line is cut in the middle, to the line's width (tab-fit.ts); the shell's
    // line, which a title does not change, is fitted as the tab's size or font changes.
    fitLine(tab.tabLabel, raw.trim());
  }

  /**
   * Tab `tabId`'s panes' shells: each pane's shell (`tabShellOf`: by its shell, else by the tab's name) shown
   * by its icon on its bar, and by that icon's color in the tab's layout icon; followed as panes are made and
   * as the shells files change. The stand-in (shell-picker.ts) while none is found.
   */
  private showShells(tabId: string): void {
    listShells().then((listed) => {
      const tab = this.tabs.get(tabId);
      if (!tab) return;
      const shells = Array.isArray(listed) ? listed : [];
      for (const leaf of tab.viewTree.getAllLeaves()) {
        const shell = tabShellOf(shells, leaf.shellPath ?? null, tab.shellName, getSettings().defaultShell);
        const url = shellIconUrl(shell);
        const icon = leaf.header?.icon;
        if (icon) {
          if (icon.getAttribute('src') !== url) icon.src = url;
          icon.dataset.shell = shell?.name ?? tab.shellName;
        }
        const paneId = leaf.paneId;
        shellIconColor(url).then((color) => this.tabs.get(tabId)?.layoutIcon.setColor(paneId, color))
          .catch(warnWith('tab', "Could not find a shell's color:"));
      }
    }).catch(warnWith('tab', "Could not show the panes' shell icons:"));
  }

  /**
   * Show tab `tabId`'s view over the selected tab's while the mouse is on its tab (Settings' View tab on
   * hover, tab-view.ts); null, or the selected tab, shows the selected tab's again.
   */
  viewTab(tabId: string | null): void {
    this.view.view(tabId);
  }

  /** The tab whose view shows over the selected tab's (`viewTab`), or null. */
  get viewedTab(): string | null {
    return this.view.viewedTabId;
  }

  switchTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    // A tab viewed on hover is selected, or another is: the view is the selected tab's alone again.
    this.view.endForSwitch();

    for (const [, t] of this.tabs) {
      t.container.style.visibility = '';
      t.container.style.display = 'none';
      t.tabElement.classList.remove('active');
      // A hidden tab's panes give their WebGL contexts back (the webview keeps about 16), and their mini
      // splits too; a pane whose view a mini split holds keeps its own, which still shows that view.
      if (t !== tab) {
        for (const leaf of t.viewTree.getAllLeaves()) {
          if (!leaf.miniSplit.holding) leaf.renderer.release();
          leaf.miniSplit.release();
        }
      }
    }

    tab.container.style.display = 'flex';
    tab.tabElement.classList.add('active');
    this.activeTabId = tabId;
    // The selected tab's title is hidden, the others' shown: each fitted to its room now.
    for (const [, t] of this.tabs) this.fits.refresh(t.tabElement);
    // In view, whole.
    this.strip.reveal(tabId);
    // Shown again: new contexts, their canvas textures uploaded again. One taken while the tab was viewed
    // on hover is kept, the pane now as recently used as any shown (`touch`).
    for (const leaf of tab.viewTree.getAllLeaves()) {
      leaf.renderer.restore();
      leaf.renderer.touch();
      leaf.miniSplit.restore();
    }
    // Pages of a tab hidden now left the screen now, and those of the tab shown reached it (RFC 3.8).
    for (const [, t] of this.tabs) for (const leaf of t.viewTree.getAllLeaves()) leaf.protocol.pages.refresh();

    // A bell that rang while the tab was hidden fades now.
    if (tab.bellPending) this.fadeBell(tab);
    for (const fn of this.tabSwitched) fn();

    if (!this.focusMode.isActive) {
      const focusTarget = tab.viewTree.focusedLeaf;
      if (focusTarget) {
        requestAnimationFrame(() => focusTarget.terminal.focus());
      }
    }
  }

  /** The tab's bell fades out from now (its animation started again: a reflow between takes the class off). */
  private fadeBell(tab: TabSession): void {
    tab.bellPending = false;
    tab.bellEl.classList.remove('tab-bell-fade');
    void tab.bellEl.offsetWidth;
    tab.bellEl.classList.add('tab-bell-fade');
  }

  async closeTab(tabId: string): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    // Disposing the tree closes its panes' sessions.
    tab.tabGlyph.dispose();
    tab.layoutIcon.dispose();
    tab.viewTree.dispose();
    // Gone while only viewed on hover: the view ended as a selection ends it, the selected tab's view seen
    // again (left unseen under the view, it stayed so whatever the window did after).
    if (this.view.viewedTabId === tabId) this.view.endForSwitch();
    this.fits.unwatch(tab.tabElement);
    if (this.tooltip.tabId === tabId) this.tooltip.hide();
    tab.container.remove();
    tab.tabElement.remove();

    this.tabs.delete(tabId);
    this.strip.showStripEdges();

    if (this.activeTabId === tabId) {
      const last = Array.from(this.tabs.keys()).pop();
      if (last !== undefined) this.switchTab(last);
      else await getCurrentWindow().close();
    }
  }

  /** The window is closing: end every pane's shell (the panes stay until the window goes). */
  endSessions(): void {
    for (const sessionId of this.sessionMap.keys()) {
      invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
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
    // An SSH host's dropped connection (experimental: ssh/ssh-pane.ts) offers Reconnect in place.
    sshPaneExited(leaf, code, () => {
      tab?.viewTree.restorePane(leaf).catch(warnWith('ssh', 'Could not reconnect:'));
    });
  }

  /**
   * Settings' Show tab activity: the tabs' bells, and their layout icons' blink (off, each pane's box back to
   * its shell's color). The activity glyph's place stays hidden: the glyph is off.
   */
  applyTabActivityVisibility(show: boolean): void {
    this.activityShown = show;
    const display = show ? '' : 'none';
    for (const [, tab] of this.tabs) {
      for (const status of tab.tabElement.querySelectorAll<HTMLElement>('.tab-status-bell')) status.style.display = display;
      tab.layoutIcon.setBlinking(show);
      this.fits.refresh(tab.tabElement);
    }
  }

  /**
   * Settings' tab sizes changed (tab-look.ts): each tab's lines centered and fitted again in their new font
   * and width.
   */
  applyTabLook(): void {
    for (const [, tab] of this.tabs) {
      centerCaps(tab.tabLabel);
    }
    this.fits.refreshAll();
    // A new width: the selected tab in view again, and the strip's edges as they are.
    if (this.activeTabId) this.strip.reveal(this.activeTabId);
    else this.strip.showStripEdges();
  }

  /** Settings' View tab on hover turned off: the selected tab's view again. */
  applyViewTabOnHover(on: boolean): void {
    if (!on) this.view.view(null);
  }

  /** A tab's glyph (activity-glyph.ts), in the chrome's colors. */
  private showTabGlyph(tab: TabSession, glyph: Glyph): void {
    tab.glyph = glyph;
    setText(tab.activityEl, String.fromCodePoint(glyph.code));
    tab.activityEl.style.color = chromeGlyphColors()[glyph.color];
  }

  /** The tabs' activity glyphs in the chrome's colors now (chrome.ts: they changed). */
  recolorActivity(): void {
    const colors = chromeGlyphColors();
    for (const [, tab] of this.tabs) {
      if (tab.glyph !== EMPTY_GLYPH) tab.activityEl.style.color = colors[tab.glyph.color];
    }
  }

  forEachTerminal(fn: (terminal: import('@xterm/xterm').Terminal, leaf: ViewLeaf) => void): void {
    for (const [, tab] of this.tabs) {
      const leaves = tab.viewTree.getAllLeaves();
      for (const leaf of leaves) fn(leaf.terminal, leaf);
    }
  }

  /** Settings' This Tab: the selected tab's Maximize Focused Pane (false with no tab). */
  get maximizeFocusedPane(): boolean {
    return (this.activeTabId !== null && this.tabs.get(this.activeTabId)?.viewTree.maximizeFocused) || false;
  }

  /** The selected tab's Maximize Focused Pane on or off (split-view.ts); saved with the tab. */
  setMaximizeFocusedPane(on: boolean): void {
    if (this.activeTabId !== null) this.tabs.get(this.activeTabId)?.viewTree.setMaximizeFocused(on);
  }

  /** Maximize Focused Pane on or off in every tab: a parked window saved when it was the window's, not each tab's. */
  setMaximizeFocusedPaneInEvery(on: boolean): void {
    for (const tab of this.tabs.values()) tab.viewTree.setMaximizeFocused(on);
  }

  /** `fn` called whenever the selected tab changes. */
  onTabSwitch(fn: () => void): void {
    this.tabSwitched.push(fn);
  }

  /** Maximize Focused Pane's sizes worked out again in every tab, after the settings changed (the panes' fonts, padding and bars are their minimums). */
  applyMaximize(): void {
    for (const tab of this.tabs.values()) tab.viewTree.applyMaximize();
  }
}
