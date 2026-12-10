import { keyPlatform } from './keys/clipboard-keys';
import { attachStripWheel } from './strip-wheel';
import { newWindowOptions } from './window-options';
import { setText } from './set-text';
import { invoke } from './invoke';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { SplitViewTree, ViewLeaf, capturePane, paneHistory, type ViewNode } from './split-view';
import type { SplitViewCallbacks } from './split-view';
import { spawnSession } from './session';
import type { SpawnedSession } from './session';
import { spawnPanes } from './failed-pane';
import { paneLayouts, spawnCwd } from './layout';
import type { TabLayout } from './layout';
import { TabDragController, TearOffAnchor, tearOffWindowOrigin } from './tab-drag';
import { getSettings } from './settings';
import { defaultShellOf, findShell, listShells, onShellsChanged, shellIcon, shellIconUrl, type ShellInfo } from './shell-picker';
import { tabLabel, tabTooltipRows } from './titles';
import { exitCode, markExited, paneExited } from './process-exit';
import { carriedOptions, carryPane, carryTab, liveSessions, parkedSessions, parseParked, parseTearOff } from './tear-off';
import type { CarriedPane, ParkedWindow, TearOffPayload } from './tear-off';
import type { OutputPlace } from './output-flow';
import type { PaneSession } from './failed-pane';
import { TabFocusMode, type NewButtonMode } from './tab-focus-mode';
import { PaneDragController, type DragPoint } from './pane-drag';
import { dropAt, landing, stripIndex, type Rect } from './pane-drop';
import { toScreen, type DragPlace } from './drag-screen';
import type { Edge } from './edge-split';
import { centerCaps } from './text-center';
import { EMPTY_GLYPH, TabGlyph, type Glyph, type GlyphNode } from './activity-glyph';
import { chromeGlyphColors } from './chrome';
import { log, errorKind, warnWith } from './log';
import { BELL_ICON } from './icons';
import { windowSize } from './window-options';
import { TabHover } from './tab-hover';
import { fitLine, TabFits } from './tab-fit';

export { setNewDropdownMode } from './tab-focus-mode';
export type { NewButtonMode } from './tab-focus-mode';

/** A pane whose session still runs: not a placeholder, and its process has not exited. */
const isLive = (leaf: ViewLeaf) => !leaf.failed && exitCode(leaf.sessionId) === undefined;

/** How long a tear-off waits for xterm to parse what a pane already has. */
const PARSE_WAIT_MS = 500;
/** How long a dropped tab waits for a window under the drop to claim it. */
const DROP_ANSWER_MS = 300;
/**
 * How long a dragged pane rests on a tab of the strip before that tab is shown, so the pane can be dropped
 * on one of its panes.
 * @internal Exported for its tests.
 */
export const SPRING_MS = 600;

/** What is dragged: a tab, or a pane of a tab (this window's); null, something from another window. */
type DragSource = { kind: 'tab'; tabId: string } | { kind: 'pane'; tabId: string; leaf: ViewLeaf } | null;

/**
 * Where a drag over this window would land (pane-drop.ts `dropAt`, with this window's parts): `strip`, in the
 * tab strip at `index`; `pane`, in the half of pane `leaf` of the shown tab on its `edge` side; `center`, in a
 * pane's middle, where a drop does nothing; `self`, over what is dragged; `window`, over none of those;
 * `outside`, not over this window's page.
 */
type DropHere =
  | { kind: 'outside' }
  | { kind: 'window' }
  | { kind: 'self' }
  | { kind: 'center' }
  | { kind: 'strip'; index: number }
  | { kind: 'pane'; tabId: string; leaf: ViewLeaf; edge: Edge };

/** What a window under a drop said: took it, refused it (a pane's middle), or nothing in time. */
type DropAnswer = 'accepted' | 'refused' | 'none';
/**
 * How long a tab is viewed on hover before its panes may take WebGL contexts, from those free (`viewTab`).
 * @internal Exported for its tests.
 */
export const VIEW_WEBGL_DWELL_MS = 150;
/**
 * The strip's fade at an edge where tabs are out of view (titlebar.css `--tp-strip-fade`): a revealed tab is
 * kept clear of it.
 * @internal Exported for its tests.
 */
export const STRIP_FADE_PX = 24;
/**
 * The longest a viewed tab is kept unseen while its panes draw (`revealWhenDrawn`); two frames are usual.
 * @internal Exported for its tests.
 */
export const VIEW_REVEAL_MAX_MS = 100;
/**
 * Whether a tab viewed on hover takes its WebGL contexts as the view begins, rather than after
 * VIEW_WEBGL_DWELL_MS (`viewTab`): on the Mac, where a change of renderer while shown shows.
 * @internal Exported for its tests.
 */
export function hoverWebglAtOnce(): boolean {
  return keyPlatform() === 'mac';
}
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
function tabShellOf(shells: ShellInfo[], shellPath: string | null, shellName: string, defaultShell: string): ShellInfo | null {
  if (shellPath) return findShell(shells, shellPath) ?? null;
  return shells.find((s) => s.name === shellName) ?? defaultShellOf(shells, defaultShell);
}

/**
 * A tab's element in the tab bar: its shell's icon (the close button's size), its title and its bell, then
 * its corner: the activity glyph, or in its place the close button (titlebar.css). The selected tab shows its
 * close button and no glyph; another tab shows its glyph, and its close button while the mouse is over it.
 * Every tab, the selected one too, shows its icon and title. The shell's name is the icon's text (what a
 * screen reader says) and the tab's tooltip's.
 */
function createTabElement(tabId: string, shellName: string, actions: TabElementActions): {
  tabEl: HTMLElement;
  tabLabel: HTMLSpanElement;
  shellIconEl: HTMLImageElement;
  activityEl: HTMLSpanElement;
  bellEl: HTMLSpanElement;
} {
  const tabEl = document.createElement('div');
  tabEl.className = 'titlebar-tab';
  tabEl.dataset.tabId = tabId;

  const tabTextWrap = document.createElement('div');
  tabTextWrap.className = 'tab-text';

  // Its shell's icon, found once the shells are listed (TabManager.showShellIcon).
  const shellIconEl = shellIcon(null, 'tab-shell-icon');
  shellIconEl.alt = shellName;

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

  // The status, shown with Settings' Show tab activity: the glyph in the tab's corner, where the close
  // button is (`tab-status-activity`); the bell at the title's end.
  const glyphStatus = document.createElement('span');
  glyphStatus.className = 'tab-status tab-status-activity';
  glyphStatus.appendChild(activityEl);
  const bellStatus = document.createElement('span');
  bellStatus.className = 'tab-status tab-status-bell';
  bellStatus.appendChild(bellEl);
  if (!getSettings().showTabActivity) {
    glyphStatus.style.display = 'none';
    bellStatus.style.display = 'none';
  }

  const tabLabel = document.createElement('span');
  tabLabel.textContent = shellName;
  tabLabel.className = 'tab-title';

  // The shell's icon left of the title, the bell at the title's end.
  tabTextWrap.append(tabLabel, bellStatus);
  tabEl.append(shellIconEl, tabTextWrap);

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

  return { tabEl, tabLabel, shellIconEl, activityEl, bellEl };
}

interface TabSession {
  id: string;
  shellName: string;
  container: HTMLElement;
  tabElement: HTMLElement;
  tabLabel: HTMLSpanElement;
  /** Its shell's icon, left of its title. */
  shellIconEl: HTMLImageElement;
  viewTree: SplitViewTree;
  /** The tab's activity glyph, over all its panes (activity-glyph.ts, decision 21). */
  tabGlyph: TabGlyph;
  glyph: Glyph;
  activityEl: HTMLSpanElement;
  bellEl: HTMLSpanElement;
  bellPending: boolean;
}

/** A tab's tree as its glyph lays a hidden tab out. */
function glyphNode(node: ViewNode | null): GlyphNode | null {
  if (!node) return null;
  if (node.kind === 'leaf') return { kind: 'leaf', paneId: node.paneId };
  return {
    kind: 'split', direction: node.direction, sizes: node.sizes, ...(node.shown ? { shown: node.shown } : {}),
    children: node.children.map((c) => glyphNode(c)!),
  };
}

/** `el` (position: fixed) put over `rect`. */
function place(el: HTMLElement, rect: Rect): void {
  el.style.left = `${rect.left}px`;
  el.style.top = `${rect.top}px`;
  el.style.width = `${rect.width}px`;
  el.style.height = `${rect.height}px`;
}

/** A claimed payload's sessions by pane id, and each pane's carried options, as `buildLayout` takes them. */
function carriedParts(payload: TearOffPayload): { sessions: Map<string, PaneSession>; carried: (paneId: string) => ReturnType<typeof carriedOptions> } {
  const bySession = Object.entries(payload.panes);
  const sessions = new Map<string, PaneSession>(bySession.map(([sessionId, pane]) => [pane.paneId, { sessionId, ...(pane.failed ? { failed: pane.failed } : {}) }]));
  const panes = new Map(bySession.map(([, pane]) => [pane.paneId, pane]));
  return { sessions, carried: (paneId) => carriedOptions(panes.get(paneId)!) };
}

export class TabManager {
  private tabs = new Map<string, TabSession>();
  private sessionMap = new Map<string, ViewLeaf>();
  private leafToTabId = new Map<string, string>();
  private activeTabId: string | null = null;
  private root: HTMLElement;
  private tabBar: HTMLElement;
  private dragController: TabDragController;
  /** A pane dragged by its bar (pane-drag.ts). */
  private paneDrag: PaneDragController<{ tabId: string; leaf: ViewLeaf }>;
  /** The half of a pane a drag would take, and the splitter it would make (`showDropMark`). */
  private dropMark: { half: HTMLElement; splitter: HTMLElement } | null = null;
  /** The tab a dragged pane rests on, and its wait to be shown (`springTo`). */
  private spring: { tabId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  /** When a dragged pane's place was last told to the other windows. */
  private paneHoverSent = 0;
  /**
   * This page's place on the screen for a drag, where no window knows its place but it can be read (KDE on
   * Wayland, drag-screen.ts; main.ts sets it): the other windows are told the pointer by it. Null elsewhere.
   */
  dragPlace: DragPlace | null = null;
  private externalPlaceholder: HTMLElement | null = null;
  private externalDropIndex: number | null = null;
  private focusMode: TabFocusMode;
  private tooltipEl: HTMLElement | null = null;
  private tooltipTimer: ReturnType<typeof setTimeout> | null = null;
  private tooltipTabId: string | null = null;
  /** The tab whose view shows in place of the selected tab's while the mouse is on it (tab-hover.ts), or null. */
  private viewedTabId: string | null = null;
  private hover: TabHover;
  /** The strip's scroll the app set last (`revealTab`), and until when its scroll event is the app's. */
  private ownScrollTo: number | null = null;
  private ownScrollUntil = 0;
  /** A viewed tab's view waiting to be shown until its panes have drawn (`revealWhenDrawn`). */
  private revealing: { frame: number; cap: ReturnType<typeof setTimeout>; subs: ({ dispose(): void } | undefined)[] } | null = null;
  /** The wait before a viewed tab's panes may take WebGL contexts (`viewTab`). */
  private viewDwell: ReturnType<typeof setTimeout> | null = null;
  /** Each tab's title and shell, cut in the middle where too long (tab-fit.ts). */
  private fits = new TabFits();
  /** Sessions being released, waiting for the mark that their output before the hold has all arrived. */
  private heldWaits = new Map<string, () => void>();
  /** How long a tear-off waits for that mark before going on without it. */
  heldWaitMs = 2000;
  /** Opens the + or [+] list as a native menu and answers true, where the page does (main.ts); null: the HTML list. */
  openNativeNew: ((mode: NewButtonMode) => boolean) | null = null;
  /** "Save Window as Preset…" was chosen in a pane menu at (x, y). */
  onSavePresetRequested: ((x: number, y: number) => void) | null = null;
  /** "Save Tab as Template…" was chosen in a pane menu at (x, y), for the tab `layout`. */
  onSaveTemplateRequested: ((x: number, y: number, layout: TabLayout) => void) | null = null;

  constructor(root: HTMLElement, tabBar: HTMLElement) {
    this.root = root;
    this.tabBar = tabBar;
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
    onShellsChanged(() => { for (const tabId of this.tabs.keys()) this.showShellIcon(tabId); });

    const sourceLabel = getCurrentWindow().label;

    this.dragController = new TabDragController(tabBar, {
      onReorder: (from, to) => this.reorderTab(from, to),
      onTearOff: (tabId, screenX, screenY, anchor) => {
        this.dragPlace?.end();
        this.tearOffTab(tabId, screenX, screenY, anchor).catch(warnWith('tab', 'Could not tear off the tab:'));
      },
      canTearOff: () => true,
      onDragMove: (tabId, screenX, screenY, clientX, clientY) => {
        const tab = this.tabs.get(tabId);
        if (!tab) return;
        this.tellHover({ clientX, clientY, screenX, screenY }, { tabId, shellName: tab.shellName, sourceLabel });
      },
      onDragEnd: () => {
        this.dragPlace?.end();
        this.clearDropMark();
        emit('tab-drag-end', { sourceLabel }).catch(warnWith('tab', 'Could not tell the windows a drag ended:'));
      },
      overBody: (tabId, x, y) => {
        const here = this.dropTargetAt(x, y, { kind: 'tab', tabId });
        this.showDropMark(here);
        return here.kind === 'pane' || here.kind === 'center';
      },
      dropOnBody: (tabId, x, y) => {
        const here = this.dropTargetAt(x, y, { kind: 'tab', tabId });
        this.clearDropMark();
        if (here.kind === 'pane') {
          this.dropTabIntoPane(tabId, here.tabId, here.leaf, here.edge).catch(warnWith('tab', 'Could not drop the tab into the pane:'));
          return true;
        }
        return here.kind === 'center';
      },
      leaveBody: () => this.clearDropMark(),
    });

    this.paneDrag = new PaneDragController({
      move: (source, at) => this.paneDragMoved(source, at),
      drop: (source, at) => this.paneDropped(source, at),
      cancel: () => this.paneDragEnded(),
    });

    this.hover = new TabHover(tabBar, {
      enabled: () => getSettings().viewTabOnHover,
      tabAt: (x, y) => {
        const el = document.elementFromPoint(x, y)?.closest<HTMLElement>('.titlebar-tab');
        return el && tabBar.contains(el) ? el.dataset.tabId ?? null : null;
      },
      view: (tabId) => this.viewTab(tabId),
      scrolled: () => this.armViewDwell(),
      ownScroll: () => this.dragController.isDragging
        || (this.ownScrollTo !== null && Math.abs(tabBar.scrollLeft - this.ownScrollTo) < 1 && performance.now() < this.ownScrollUntil),
    });
    // Shift+wheel and a sideways wheel scroll the strip (strip-wheel.ts).
    attachStripWheel(tabBar);
    // The strip's edges show where tabs are scrolled out of view (titlebar.css).
    tabBar.addEventListener('scroll', () => this.showStripEdges(), { passive: true });
    if (typeof ResizeObserver !== 'undefined') new ResizeObserver(() => this.showStripEdges()).observe(tabBar);
    // A key goes to the selected tab's pane: its view comes back for it, so what is typed is seen. Not a
    // modifier alone: Shift is held to scroll the strip.
    document.addEventListener('keydown', (e) => {
      if (this.viewedTabId !== null && !['Shift', 'Control', 'Alt', 'Meta'].includes(e.key)) this.viewTab(null);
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
      log.warn('tab', 'A claimed tab could not be read; ending its sessions');
      for (const sessionId of claim.sessions) invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
    }
    return payload;
  }

  /** Open a claimed tab. Each live pane then takes the output its session held while the tab moved. */
  openCarriedTab(payload: TearOffPayload, insertBeforeIndex?: number): void {
    const { sessions, carried } = carriedParts(payload);
    let tabId: string;
    try {
      tabId = this.setupTab(payload.tab.shellName, (tree) => {
        tree.buildLayout(payload.tab.root, sessions, {}, false, carried);
        if (payload.tab.focusedPane) tree.focusPane(payload.tab.focusedPane);
      }, insertBeforeIndex);
    } catch (e) {
      // The tab could not be built: its shells would run with no pane.
      log.warn('tab', 'Could not open a torn-off tab:', e);
      for (const sessionId of liveSessions(payload)) invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
      return;
    }
    const tab = this.tabs.get(tabId)!;
    this.settleCarried(tab, tab.viewTree.getAllLeaves(), payload);
  }

  /**
   * A claimed tab's or pane's layout put in the half of pane `target` of tab `tabId` on its `edge` side, its
   * own splits kept within it (`insertLayoutAt`), and that tab shown. In a tab of its own instead where the
   * pane went meanwhile: nothing carried is lost.
   */
  insertCarried(tabId: string, target: ViewLeaf, edge: Edge, payload: TearOffPayload): void {
    const tab = this.tabs.get(tabId);
    if (!tab || !tab.viewTree.getAllLeaves().includes(target)) {
      this.openCarriedTab(payload);
      return;
    }
    const { sessions, carried } = carriedParts(payload);
    let leaves: ViewLeaf[];
    try {
      leaves = tab.viewTree.insertLayoutAt(target, edge, payload.tab.root, sessions, carried, payload.tab.focusedPane);
    } catch (e) {
      log.warn('tab', 'Could not open a dropped tab in a pane:', e);
      for (const sessionId of liveSessions(payload)) invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
      return;
    }
    if (this.activeTabId !== tabId) this.switchTab(tabId);
    this.settleCarried(tab, leaves, payload);
  }

  /**
   * Park this window before its page goes (a recycle; an app restart): every tab's live sessions released, the
   * output each sent before its hold parsed, and every tab carried as a torn-off tab is, under the window's
   * id `windowId`, for the page that comes back to claim (`claimParked`). False if it could not be parked:
   * its sessions this window's again, with what they held.
   */
  async parkWindow(windowId: string): Promise<boolean> {
    const order = this.tabIds();
    const released: string[] = [];
    for (const tabId of order) {
      const live = this.tabs.get(tabId)?.viewTree.getAllLeaves().filter(isLive).map((leaf) => leaf.sessionId) ?? [];
      released.push(...live);
      await this.releaseAndDrain(tabId, live);
    }
    const tabs: ParkedWindow['tabs'] = [];
    let activeTab = 0;
    for (const tabId of order) {
      const tab = this.tabs.get(tabId);
      const layout = tab && this.tabLayout(tab);
      if (!tab || !layout) continue;
      if (tabId === this.activeTabId) activeTab = tabs.length;
      tabs.push(carryTab(layout, tab.viewTree.getAllLeaves()));
    }
    const parked: ParkedWindow = { version: 1, tabs, activeTab };
    try {
      await invoke('park_window', { windowId, payload: JSON.stringify(parked), sessionIds: parkedSessions(parked) });
      return true;
    } catch (e) {
      log.warn('tab', 'Could not park the window:', e);
      this.takeBack(released);
      return false;
    }
  }

  /** Each pane's carry as last checkpointed, by leaf: only panes with output since are carried again. */
  private checkpointed = new WeakMap<ViewLeaf, { carry: CarriedPane; place: OutputPlace }>();

  /**
   * Checkpoint this window (src-tauri/src/checkpoint.rs): every tab as a park would carry it, nothing
   * released, with each live pane's place in its session's output at the moment its buffer was
   * serialized; kept by the app for the page coming back should this one crash. A pane with no output
   * since the last checkpoint goes as it went then. False if it could not be taken.
   */
  async checkpointWindow(windowId: string): Promise<boolean> {
    const tabs: ParkedWindow['tabs'] = [];
    const places: { sessionId: string; epoch: number; parsed: number }[] = [];
    let activeTab = 0;
    for (const tabId of this.tabIds()) {
      const tab = this.tabs.get(tabId);
      const layout = tab && this.tabLayout(tab);
      if (!tab || !layout) continue;
      if (tabId === this.activeTabId) activeTab = tabs.length;
      const panes: TearOffPayload['panes'] = {};
      for (const leaf of tab.viewTree.getAllLeaves()) {
        let kept = this.checkpointed.get(leaf);
        if (!kept || leaf.outputSinceCheckpoint) {
          const place = isLive(leaf) ? leaf.outputPlace() : { epoch: 0, parsed: 0 };
          // Its place cannot be told now (a retired channel still delivering): as last time, if ever.
          if (place) {
            kept = { carry: carryPane(leaf), place };
            this.checkpointed.set(leaf, kept);
            leaf.outputSinceCheckpoint = false;
          }
        }
        if (!kept) continue;
        panes[leaf.sessionId] = kept.carry;
        if (isLive(leaf)) places.push({ sessionId: leaf.sessionId, ...kept.place });
      }
      // A tab with a pane that cannot be told is left out of this checkpoint (its layout would not match).
      if (Object.keys(panes).length !== tab.viewTree.getAllLeaves().length) continue;
      tabs.push({ version: 1, tab: layout, panes });
    }
    const parked: ParkedWindow = { version: 1, tabs, activeTab: Math.min(activeTab, Math.max(0, tabs.length - 1)) };
    try {
      await invoke('checkpoint_window', { windowId, payload: JSON.stringify(parked), places });
      return true;
    } catch (e) {
      log.warn('tab', 'Could not checkpoint the window:', e);
      return false;
    }
  }

  /**
   * The window parked under `windowId` (`parkWindow`, by the page before this one), its sessions this
   * page's now; null if none is (or it cannot be read: its sessions then end, having no pane).
   */
  async claimParked(windowId: string): Promise<ParkedWindow | null> {
    const claim = await invoke<{ payload: string; sessions: string[] } | null>('claim_parked', { windowId }).catch((e) => {
      log.warn('tab', 'claim_parked failed:', e);
      return null;
    });
    if (!claim) return null;
    const parked = parseParked(claim.payload);
    if (!parked) {
      log.warn('tab', 'A parked window could not be read; ending its sessions');
      for (const sessionId of claim.sessions) invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
    }
    return parked;
  }

  /**
   * The window parked under `windowId` by this page taken back (its page was not recycled after all): its
   * sessions this page's again, each pane taking what was held since the park. Nothing if none is parked.
   */
  async unpark(windowId: string): Promise<void> {
    const claim = await invoke<{ payload: string; sessions: string[] } | null>('claim_parked', { windowId }).catch((e) => {
      log.warn('tab', 'Could not take back a parked window:', e);
      return null;
    });
    for (const sessionId of claim?.sessions ?? []) this.sessionMap.get(sessionId)?.startOutput();
  }

  /** A parked window's tabs opened here, its shells running on where they were, and its tab shown. */
  openParked(parked: ParkedWindow): void {
    const before = this.tabIds().length;
    for (const tab of parked.tabs) this.openCarriedTab(tab);
    const shown = this.tabIds()[before + parked.activeTab];
    if (shown) this.switchTab(shown);
  }

  /** Carried panes made (`leaves`, of tab `tab`): their content back, and any that exited 0 meanwhile closed. */
  private settleCarried(tab: TabSession, leaves: ViewLeaf[], payload: TearOffPayload): void {
    for (const leaf of leaves) {
      const pane = payload.panes[leaf.sessionId];
      if (!pane) continue;
      if (pane.content.length > 0) {
        try {
          leaf.lineFeed.restoreState(pane.content);
        } catch (e) {
          log.warn('tab', 'Could not restore a pane\'s content:', errorKind(e));
        }
      }
      // Torn off between its process exiting 0 and its pane closing: it closes here, as it would have there,
      // after the output it held behind its consent bar.
      if (pane.exited?.code === 0 && pane.held) leaf.protocol.afterFeed(() => tab.viewTree.closePane(leaf));
      else if (pane.exited?.code === 0) tab.viewTree.closePane(leaf);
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
        tabId = this.setupTab(tab.shellName, (tree) => {
          tree.buildLayout(tab.root, sessions, scrollback, runCommands);
          if (tab.focusedPane) tree.focusPane(tab.focusedPane);
        });
      } catch (e) {
        // The tab could not be built: its shells would run with no pane.
        log.warn('tab', 'Could not restore a tab:', e);
        for (const s of sessions.values()) {
          if (!s.failed) invoke('close_session', { sessionId: s.sessionId }).catch(warnWith('session', 'close_session failed:'));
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
   * Each pane's buffer, serialized with colors, by pane id. Only the panes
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
          log.warn('tab', 'Could not serialize a pane:', errorKind(e));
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

  /** What a tab's tree tells it: panes made and gone, titles, focus, activity, bells, held output, exits. */
  private treeCallbacks(tabId: string): SplitViewCallbacks {
    return {
      onLeafCreated: (leaf) => {
        this.sessionMap.set(leaf.sessionId, leaf);
        this.leafToTabId.set(leaf.sessionId, tabId);
        // Made in a tab not shown (restoring, or a new tab before it is switched to): no context until shown.
        if (tabId !== this.activeTabId) leaf.renderer.release();
        // The tab's glyph: its layout changed; and again whenever this pane's terminal resizes.
        this.tabs.get(tabId)?.tabGlyph.relayout();
        leaf.terminal.onResize?.(() => this.tabs.get(tabId)?.tabGlyph.relayout());
        // Exit tab focus mode when any terminal receives focus: the pane's, or its mini split's.
        leaf.container.addEventListener('focusin', (e) => {
          const terminalInput = e.target instanceof HTMLTextAreaElement && e.target.classList.contains('xterm-helper-textarea');
          if (terminalInput && this.focusMode.isActive) this.exitTabFocusMode();
        });
      },
      onLeafRemoved: (leaf) => {
        this.tabs.get(tabId)?.tabGlyph.relayout();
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
      // Bytes any pane received: the tab's glyph's next frame is a changed one.
      onLeafActivity: () => this.tabs.get(tabId)?.tabGlyph.output(),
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

    const { tabEl, tabLabel, shellIconEl, activityEl, bellEl } = createTabElement(tabId, shellName, {
      close: () => { this.closeTab(tabId).catch(warnWith('tab', 'Could not close the tab:')); },
      select: () => this.switchTab(tabId),
      hover: (tabEl) => this.scheduleTabTooltip(tabId, tabEl),
      unhover: () => this.hideTabTooltip(),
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
      shellIconEl,
      container,
      tabElement: tabEl,
      tabLabel,
      viewTree,
      // Over the tab's pane area: each pane's terminal by its box, or the tree's sizes while never shown.
      tabGlyph: new TabGlyph({
        area: container,
        panes: () => viewTree.getAllLeaves().map((l) => ({ paneId: l.paneId, terminal: l.terminal, container: l.container })),
        root: () => glyphNode(viewTree.root),
        enabled: () => getSettings().showTabActivity,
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
    this.showShellIcon(tabId);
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
    if (moved) this.revealTab(moved);
  }

  /**
   * Scroll the strip, and nothing else, so tab `tabId` shows whole: tabs keep Settings' width, so a dozen
   * overflow the strip, and the selected tab is always in view (switched to by a click, a key or the menu,
   * made, moved, restored or brought back from another window). Its scroll is the app's, no browse through
   * the strip for View tab on hover (`ownScroll`).
   */
  revealTab(tabId: string): void {
    const el = this.tabs.get(tabId)?.tabElement;
    const strip = this.tabBar;
    if (!el || !el.isConnected) return;
    const s = strip.getBoundingClientRect();
    const t = el.getBoundingClientRect();
    const pad = parseFloat(getComputedStyle(strip).paddingLeft) || 0;
    // Clear of the fade on a side with more tabs beyond it (titlebar.css): its close button and glyph never
    // faded.
    const all = [...strip.querySelectorAll('.titlebar-tab')];
    const before = all.indexOf(el) > 0 ? STRIP_FADE_PX : pad;
    const after = all.indexOf(el) < all.length - 1 ? STRIP_FADE_PX : 0;
    let to = strip.scrollLeft;
    if (t.left < s.left + before) to -= s.left + before - t.left;
    else if (t.right > s.right - after) to += t.right - (s.right - after);
    to = Math.max(0, Math.min(to, strip.scrollWidth - strip.clientWidth));
    if (Math.abs(to - strip.scrollLeft) >= 0.5) {
      this.ownScrollTo = to;
      this.ownScrollUntil = performance.now() + 200;
      strip.scrollLeft = to;
    }
    this.showStripEdges();
  }

  /** Whether the strip has tabs out of view at its left and its right: `tp-more-left`, `tp-more-right`. */
  private showStripEdges(): void {
    const strip = this.tabBar;
    strip.classList.toggle('tp-more-left', strip.scrollLeft > 0.5);
    strip.classList.toggle('tp-more-right', strip.scrollLeft + strip.clientWidth < strip.scrollWidth - 0.5);
  }

  showExternalDropPlaceholder(localX: number): void {
    if (!this.externalPlaceholder) {
      this.externalPlaceholder = document.createElement('div');
      this.externalPlaceholder.className = 'tab-drag-placeholder';
    }

    const tabs = Array.from(this.tabBar.querySelectorAll('.titlebar-tab')) as HTMLElement[];
    let insertBefore: HTMLElement | null = null;
    let insertIndex = tabs.length;

    for (const [i, tab] of tabs.entries()) {
      const rect = tab.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (localX < midX) {
        insertBefore = tab;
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
    tab.tabGlyph.dispose();

    if (this.viewedTabId === tabId) this.viewedTabId = null;
    this.fits.unwatch(tab.tabElement);
    tab.container.remove();
    tab.tabElement.remove();
    this.tabs.delete(tabId);
    this.showStripEdges();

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

  /**
   * Where a drag at (`x`, `y`) in this page would land (`DropHere`): its strip, a pane of the shown tab (what
   * is dragged, `source`, being `self`: the dragged pane, or every pane of the dragged tab), or neither.
   */
  dropTargetAt(x: number, y: number, source: DragSource): DropHere {
    const shown = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
    const leaves = shown?.viewTree.getAllLeaves() ?? [];
    const panes = leaves.map((leaf) => ({
      id: leaf.paneId,
      box: leaf.container.getBoundingClientRect(),
      self: (source?.kind === 'tab' && source.tabId === shown?.id) || (source?.kind === 'pane' && source.leaf === leaf),
    }));
    const at = dropAt(x, y, { width: window.innerWidth, height: window.innerHeight }, this.tabBar.getBoundingClientRect(), panes);
    switch (at.kind) {
      case 'strip': {
        const dragged = source?.kind === 'tab' ? this.tabs.get(source.tabId)?.tabElement : undefined;
        const tabs = [...this.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab')].filter((el) => el !== dragged).map((el) => el.getBoundingClientRect());
        return { kind: 'strip', index: stripIndex(x, tabs) };
      }
      case 'pane': {
        const leaf = leaves.find((l) => l.paneId === at.id);
        return leaf && shown ? { kind: 'pane', tabId: shown.id, leaf, edge: at.edge } : { kind: 'window' };
      }
      case 'center': return { kind: 'center' };
      case 'self': return { kind: 'self' };
      default: return at;
    }
  }

  /** What a drag would land on, shown: a pane's half and the splitter it would make; nothing for the rest. */
  showDropMark(here: DropHere): void {
    if (here.kind !== 'pane') {
      this.clearDropMark();
      return;
    }
    if (!this.dropMark) {
      const half = document.createElement('div');
      half.className = 'pane-drop-half';
      const splitter = document.createElement('div');
      splitter.className = 'pane-drop-splitter';
      document.body.append(half, splitter);
      this.dropMark = { half, splitter };
    }
    const { half, splitter } = landing(here.leaf.container.getBoundingClientRect(), here.edge);
    place(this.dropMark.half, half);
    place(this.dropMark.splitter, splitter);
    this.dropMark.half.dataset.edge = here.edge;
  }

  clearDropMark(): void {
    this.dropMark?.half.remove();
    this.dropMark?.splitter.remove();
    this.dropMark = null;
  }

  /**
   * A drag from another window at (`x`, `y`) in this page (`over` false: the pointer is over the dragging
   * window, or none of this one): the strip's marker where it would go, or the pane's half it would take.
   */
  showForeignHover(x: number, y: number, over: boolean): void {
    const here = over ? this.dropTargetAt(x, y, null) : { kind: 'outside' as const };
    this.showDropMark(here);
    if (here.kind === 'strip') this.showExternalDropPlaceholder(x);
    else this.hideExternalDropPlaceholder();
  }

  /**
   * A tab or pane (`kind`) from another window, offered under `token`, dropped at (`x`, `y`) in this page:
   * on the strip it opens as a tab there; on a pane's edge slice, in that half of the pane; a tab elsewhere in
   * the window opens as the last tab (as before panes took drops). In a pane's middle, or a pane anywhere but a
   * slice or the strip, it is refused: it stays where it was. `answer` hears whether this window took it, as
   * soon as that is known. What happened: `accepted`, `refused`, or `missed` (not over this window, or another
   * window claimed it).
   */
  async takeForeignDrop(token: string, kind: 'tab' | 'pane', x: number, y: number, answer: (accepted: boolean) => void): Promise<'accepted' | 'refused' | 'missed'> {
    const here = this.dropTargetAt(x, y, null);
    this.clearDropMark();
    this.hideExternalDropPlaceholder();
    if (here.kind === 'outside') return 'missed';
    if (here.kind === 'center' || (kind === 'pane' && here.kind !== 'strip' && here.kind !== 'pane')) {
      answer(false);
      return 'refused';
    }
    const payload = await this.claimTab(token).catch((e) => {
      log.warn('tab', 'Could not claim the dropped tab:', e);
      return null;
    });
    if (!payload) return 'missed';
    answer(true);
    if (here.kind === 'pane') this.insertCarried(here.tabId, here.leaf, here.edge, payload);
    else this.openCarriedTab(payload, here.kind === 'strip' ? here.index : undefined);
    return 'accepted';
  }

  /** A dragged pane moved: where it would land shown, here or (off this page) in the window under it. */
  private paneDragMoved(source: { tabId: string; leaf: ViewLeaf }, at: DragPoint): void {
    const here = this.dropTargetAt(at.clientX, at.clientY, { kind: 'pane', ...source });
    this.showDropMark(here);
    if (here.kind === 'strip') this.showExternalDropPlaceholder(at.clientX);
    else this.hideExternalDropPlaceholder();
    this.springTo(here.kind === 'strip' ? this.tabAtX(at.clientX) : null);
    const now = Date.now();
    if (now - this.paneHoverSent >= 50) {
      this.paneHoverSent = now;
      this.tellHover(at, {
        tabId: source.tabId, shellName: this.tabs.get(source.tabId)?.shellName ?? '',
        sourceLabel: getCurrentWindow().label, kind: 'pane', inSource: here.kind !== 'outside',
      });
    }
  }

  /**
   * The other windows told where a dragged tab or pane is (`tab-drag-hover`, with `about` it): at the mouse
   * event's screen point; where no window knows its place (`dragPlace`), at this page's place plus the point
   * in it (the event's screen point is this window's own surface's there), once that place is read.
   */
  private tellHover(at: DragPoint, about: Record<string, unknown>): void {
    const tell = (screenX: number, screenY: number) => {
      emit('tab-drag-hover', { ...about, screenX, screenY }).catch(warnWith('tab', 'Could not tell the windows about a drag:'));
    };
    if (!this.dragPlace) {
      tell(at.screenX, at.screenY);
      return;
    }
    this.dragPlace.current().then((place) => {
      if (!place) return;
      const screen = toScreen(place, at.clientX, at.clientY);
      tell(screen.x, screen.y);
    }).catch(warnWith('tab', 'Could not tell the windows about a drag:'));
  }

  /** A dragged pane let go: into a pane, onto a strip, into another window or a new one, or nowhere. */
  private paneDropped(source: { tabId: string; leaf: ViewLeaf }, at: DragPoint): void {
    const here = this.dropTargetAt(at.clientX, at.clientY, { kind: 'pane', ...source });
    this.paneDragEnded(here.kind !== 'outside');
    this.dropPane(source.tabId, source.leaf, here, at).catch(warnWith('tab', 'Could not move the pane:'));
  }

  /**
   * A dragged pane's marks cleared. With `tell`, the other windows clear theirs; not for a drop off this page,
   * where the window under it clears its own as it takes the drop.
   */
  private paneDragEnded(tell = true): void {
    this.dragPlace?.end();
    this.clearDropMark();
    this.hideExternalDropPlaceholder();
    this.springTo(null);
    if (tell) emit('tab-drag-end', { sourceLabel: getCurrentWindow().label }).catch(warnWith('tab', 'Could not tell the windows a drag ended:'));
  }

  /** The tab of the strip at `x`, if any (its id). */
  private tabAtX(x: number): string | null {
    for (const el of this.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab')) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x < r.right) return el.dataset.tabId ?? null;
    }
    return null;
  }

  /**
   * A dragged pane resting on tab `tabId` of the strip: after SPRING_MS that tab is shown, so the pane can be
   * dropped on one of its panes. Null, or another tab, starts again.
   */
  private springTo(tabId: string | null): void {
    if (this.spring?.tabId === tabId) return;
    if (this.spring) clearTimeout(this.spring.timer);
    this.spring = null;
    if (tabId === null || tabId === this.activeTabId || !this.tabs.has(tabId)) return;
    this.spring = {
      tabId,
      timer: setTimeout(() => {
        this.spring = null;
        if (this.paneDrag.isDragging && this.tabs.has(tabId)) this.switchTab(tabId);
      }, SPRING_MS),
    };
  }

  /**
   * Pane `leaf` of tab `tabId` let go on `here` (at `at`): in the half of another pane of its tab, moved as it
   * is; of another tab, carried there; on the strip, a tab of its own at that place (the tab moved, where it was
   * the tab's only pane); off this page, to the window under it, or a new window; anywhere else, nothing. A
   * tab it leaves empty closes, and a window left with no tab.
   */
  async dropPane(tabId: string, leaf: ViewLeaf, here: DropHere, at: DragPoint): Promise<void> {
    const tab = this.tabs.get(tabId);
    if (!tab || !tab.viewTree.getAllLeaves().includes(leaf)) return;
    if (here.kind === 'pane') {
      if (here.tabId === tabId) {
        tab.viewTree.moveLeaf(leaf, here.leaf, here.edge);
        return;
      }
      const payload = await this.carryPaneHere(tabId, leaf);
      if (payload) this.insertCarried(here.tabId, here.leaf, here.edge, payload);
      return;
    }
    if (here.kind === 'strip') {
      if (tab.viewTree.getAllLeaves().length === 1) {
        const from = this.tabIds().indexOf(tabId);
        if (here.index !== from && here.index !== from + 1) this.reorderTab(from, here.index);
        this.switchTab(tabId);
        return;
      }
      const payload = await this.carryPaneHere(tabId, leaf);
      if (payload) this.openCarriedTab(payload, here.index);
      return;
    }
    if (here.kind === 'outside') await this.carryPaneOut(tabId, leaf, at);
  }

  /**
   * Tab `tabId` dropped in the half of pane `target` of tab `targetTab` (this window's) on its `edge` side: its
   * panes carried there, its splits kept in proportion within that half, its sessions with them; the tab, empty
   * now, closes.
   */
  async dropTabIntoPane(tabId: string, targetTab: string, target: ViewLeaf, edge: Edge): Promise<void> {
    if (tabId === targetTab) return;
    const first = this.tabs.get(tabId);
    if (!first) return;
    const released = first.viewTree.getAllLeaves().filter(isLive).map((leaf) => leaf.sessionId);
    await this.releaseAndDrain(tabId, released);
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    const token = await this.offerTab(tab, released);
    if (!token) return;
    const payload = await this.claimTab(token);
    if (!payload) return;
    this.detachTab(tabId);
    this.insertCarried(targetTab, target, edge, payload);
  }

  /**
   * Pane `leaf` of tab `tabId` offered, as a tab of one pane, for a window to claim: its session released and
   * its output here all parsed first. Its token and the sessions released; null if it cannot be (it stays, its
   * session this window's again) or it went meanwhile (exited 0).
   */
  private async offerPane(tabId: string, leaf: ViewLeaf): Promise<{ token: string; released: string[] } | null> {
    const released = isLive(leaf) ? [leaf.sessionId] : [];
    await this.releaseAndDrain(tabId, released);
    const tab = this.tabs.get(tabId);
    if (!tab || !tab.viewTree.getAllLeaves().includes(leaf)) return null;
    const layout: TabLayout = { shellName: tab.shellName, title: leaf.header?.title.textContent || tab.shellName, focusedPane: leaf.paneId, root: capturePane(leaf) };
    const live = isLive(leaf) ? [leaf.sessionId] : [];
    try {
      const token = await invoke<string>('offer_tab', { payload: JSON.stringify(carryTab(layout, [leaf])), sessionIds: live });
      return { token, released };
    } catch (e) {
      log.warn('tab', 'Could not move the pane:', e);
      this.takeBack(released);
      return null;
    }
  }

  /** Pane `leaf` of tab `tabId` carried for this window itself to put elsewhere: its payload, the pane gone from its tab. */
  private async carryPaneHere(tabId: string, leaf: ViewLeaf): Promise<TearOffPayload | null> {
    const offered = await this.offerPane(tabId, leaf);
    if (!offered) return null;
    const payload = await this.claimTab(offered.token);
    if (!payload) return null;
    this.removeCarriedLeaf(tabId, leaf);
    return payload;
  }

  /**
   * Pane `leaf` of tab `tabId` dropped off this page, at `at`: to the window under that point, or (none there)
   * a window of its own; it stays where a window under it refused it (a pane's middle there).
   */
  private async carryPaneOut(tabId: string, leaf: ViewLeaf, at: DragPoint): Promise<void> {
    const offered = await this.offerPane(tabId, leaf);
    if (!offered) return;
    const shellName = this.tabs.get(tabId)?.shellName ?? 'Terminal';
    const answer = await this.announceDrop(offered.token, shellName, at.screenX, at.screenY, 'pane');
    if (answer === 'refused' && await this.withdraw(offered.token, offered.released)) return;
    if (answer === 'none') await this.openWindowAt(offered.token, at.screenX, at.screenY, this.firstSlotAnchor());
    this.removeCarriedLeaf(tabId, leaf);
  }

  /** Where a new window's only tab is grabbed: the first tab slot's left part, the strip's middle. */
  private firstSlotAnchor(): TearOffAnchor {
    const strip = this.tabBar.getBoundingClientRect();
    const firstTab = this.tabBar.querySelector<HTMLElement>('.titlebar-tab')?.getBoundingClientRect();
    return { x: (firstTab ? firstTab.left + this.tabBar.scrollLeft : strip.left) + 20, y: strip.top + strip.height / 2 };
  }

  /**
   * Pane `leaf`, gone to another tab or window with its session: out of tab `tabId`, the gap closed; the tab
   * closed if it is left empty, and the window if that was its last tab.
   */
  private removeCarriedLeaf(tabId: string, leaf: ViewLeaf): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;
    tab.viewTree.takeOutLeaf(leaf);
    if (tab.viewTree.root !== null) return;
    const wasLastTab = this.tabs.size === 1;
    this.detachTab(tabId);
    if (wasLastTab) getCurrentWindow().close().catch(warnWith('tab', 'Could not close the window:'));
  }

  /**
   * Tear tab `tabId` off this window, every pane and shell with it: to the
   * window it is dropped on, or to a new one at (`screenX`, `screenY`). Its
   * sessions' output waits in Rust until the window that takes it is ready.
   * Dropped on another window's pane where a drop does nothing (its middle), it
   * stays here, its sessions taken back.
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
    const token = await this.offerTab(tab, released);
    if (!token) return;

    const answer = await this.announceDrop(token, tab.shellName, screenX, screenY, 'tab');
    if (answer === 'refused' && await this.withdraw(token, released)) return;
    if (answer === 'none') await this.openWindowAt(token, screenX, screenY, anchor);
    const wasLastTab = this.tabs.size === 1 && this.tabs.has(tabId);
    this.detachTab(tabId);
    if (wasLastTab) {
      getCurrentWindow().close().catch(warnWith('tab', 'Could not close the window:'));
    }
  }

  /**
   * A window of its own for what was offered under `token` and dropped on no window, at (`screenX`, `screenY`)
   * less the grab point `anchor`. KDE on Wayland: a mouse event's screen point is this window's own (every
   * window reads 0, 0), and no window can place itself; KWin says where the pointer is, and the new window asks
   * KWin to put itself there (kwinAt). Null elsewhere.
   */
  private async openWindowAt(token: string, screenX: number, screenY: number, anchor: TearOffAnchor): Promise<void> {
    const cursor = await invoke<{ x: number; y: number } | null>('kwin_cursor').catch(() => null);
    const kwinAt = cursor ? tearOffWindowOrigin(cursor.x, cursor.y, anchor) : null;
    await this.openWindowFor(token, kwinAt ?? tearOffWindowOrigin(screenX, screenY, anchor), kwinAt);
  }

  /**
   * What was offered under `token` taken back by this window (a window it was dropped on refused it): its
   * `released` sessions this window's again, each pane taking its output through a channel of its own, what
   * was held first. False if a window claimed it meanwhile: it has gone there.
   */
  private async withdraw(token: string, released: string[]): Promise<boolean> {
    const claim = await invoke<{ payload: string; sessions: string[] } | null>('claim_tab', { token }).catch((e) => {
      log.warn('tab', 'Could not take back a dropped tab:', e);
      return null;
    });
    if (!claim) return false;
    for (const sessionId of released) this.sessionMap.get(sessionId)?.startOutput();
    return true;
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
      log.warn('tab', 'Could not tear off the tab:', e);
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
        .catch(warnWith('tab', 'Could not take back a session:'));
    }
  }

  /**
   * Tell the windows where the tab (`kind` tab) or pane (`kind` pane) was dropped: `accepted` if one under that
   * point claimed it within DROP_ANSWER_MS, `refused` if one said a drop there does nothing (a pane's middle),
   * `none` if none answered. Listening starts first, so a quick answer is not missed.
   */
  private async announceDrop(token: string, shellName: string, screenX: number, screenY: number, kind: 'tab' | 'pane'): Promise<DropAnswer> {
    let answer: (said: DropAnswer) => void = () => {};
    const answered = new Promise<DropAnswer>((resolve) => { answer = resolve; });
    const unlisten = await listen<{ token: string }>('tab-drop-accepted', (event) => {
      if (event.payload.token === token) answer('accepted');
    });
    const unlistenRefused = await listen<{ token: string }>('tab-drop-refused', (event) => {
      if (event.payload.token === token) answer('refused');
    });
    const timeout = setTimeout(() => answer('none'), DROP_ANSWER_MS);
    try {
      await emit('tab-drop', { token, shellName, screenX, screenY, sourceLabel: getCurrentWindow().label, kind });
      return await answered;
    } finally {
      // Also when the emit fails: no listener outlives the drop.
      clearTimeout(timeout);
      unlisten();
      unlistenRefused();
    }
  }

  /**
   * Open a window at `origin` to claim the tab offered under `token`. Its
   * sessions wait for that window (its closing or reloading first ends them);
   * none opens if a window the tab was dropped on claimed it meanwhile (busy, it answered late).
   */
  private async openWindowFor(token: string, origin: { x: number; y: number }, kwinAt: { x: number; y: number } | null = null): Promise<void> {
    const label = `termpaper-${Date.now()}`;
    const unclaimed = await invoke<boolean>('retarget_tab', { token, target: label }).catch((e) => {
      log.warn('tab', 'retarget_tab failed:', e);
      return false;
    });
    if (!unclaimed) return;
    new WebviewWindow(label, newWindowOptions({
      url: `index.html?claim=${encodeURIComponent(token)}${kwinAt ? `&kwinAt=${Math.round(kwinAt.x)},${Math.round(kwinAt.y)}` : ''}`,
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
        log.warn('tab', `No held mark from session ${sessionId} within ${this.heldWaitMs} ms; carrying its buffer as it is`);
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
    const size = await windowSize(win);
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

  /** Give the keyboard to the tab bar (tab-focus-mode.ts). */
  enterTabFocusMode(): void {
    this.focusMode.enter();
  }

  /** Give the keyboard back to the active tab's focused pane. */
  exitTabFocusMode(): void {
    this.focusMode.exit();
  }

  private scheduleTabTooltip(tabId: string, tabEl: HTMLElement): void {
    this.hideTabTooltip();
    this.tooltipTabId = tabId;
    this.tooltipTimer = setTimeout(() => {
      this.tooltipRowsFor(tabId).then((rows) => {
        if (this.tooltipTabId !== tabId || !rows || !tabEl.isConnected) return;
        this.showTabTooltip(rows, tabEl);
      }).catch(warnWith('tab', 'Could not show the tab\'s tooltip:'));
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
    // A title too long for its line is cut in the middle, to the line's width (tab-fit.ts); the shell's
    // line, which a title does not change, is fitted as the tab's size or font changes.
    fitLine(tab.tabLabel, raw.trim());
    this.showShellIcon(tabId);
  }

  /**
   * Tab `tabId`'s icon: its shell's (`tabShellOf`), followed as its focused pane changes and as the shells
   * files change; the stand-in (shell-picker.ts) while none is found.
   */
  private showShellIcon(tabId: string): void {
    listShells().then((listed) => {
      const tab = this.tabs.get(tabId);
      if (!tab) return;
      const shells = Array.isArray(listed) ? listed : [];
      const leaf = tab.viewTree.root ? tab.viewTree.focusedLeaf ?? tab.viewTree.findFirstLeaf(tab.viewTree.root) : null;
      const shell = tabShellOf(shells, leaf?.shellPath ?? null, tab.shellName, getSettings().defaultShell);
      const url = shellIconUrl(shell);
      if (tab.shellIconEl.getAttribute('src') !== url) tab.shellIconEl.src = url;
      const name = shell?.name ?? tab.shellName;
      if (tab.shellIconEl.alt !== name) tab.shellIconEl.alt = name;
    }).catch(warnWith('tab', "Could not show the tab's shell icon:"));
  }

  /**
   * Show tab `tabId`'s view over the selected tab's, while the mouse is on its tab (Settings' View tab on
   * hover, tab-hover.ts); null, or the selected tab, shows the selected tab's again. Nothing else changes:
   * the selected tab stays selected, its pane keeps the keyboard, and its view stays under the one shown
   * (laid over it, the same size: neither is resized), so what it has keeps going as it was.
   */
  viewTab(tabId: string | null): void {
    const next = tabId !== null && tabId !== this.activeTabId && this.tabs.has(tabId) ? tabId : null;
    if (next === this.viewedTabId) return;
    const was = this.viewedTabId !== null ? this.tabs.get(this.viewedTabId) : undefined;
    this.viewedTabId = next;
    this.endReveal();
    // The selected tab's view shown again the moment a view on hover ends (`revealWhenDrawn` hid it).
    this.showUnderView();
    if (was) {
      was.tabElement.classList.remove('viewed');
      was.container.classList.remove('tab-content-viewed');
      was.container.style.display = 'none';
      was.container.style.visibility = '';
      for (const leaf of was.viewTree.getAllLeaves()) {
        if (!leaf.miniSplit.holding) leaf.renderer.release();
        leaf.miniSplit.release();
      }
    }
    if (this.viewDwell !== null) clearTimeout(this.viewDwell);
    this.viewDwell = null;
    const tab = next !== null ? this.tabs.get(next) : undefined;
    if (tab) {
      tab.tabElement.classList.add('viewed');
      tab.container.classList.add('tab-content-viewed');
      // Laid out, but not seen until its panes have drawn with their cells measured (`revealWhenDrawn`):
      // the first frame of a pane shown again was drawn with its cell metrics from before, its letters
      // spaced out, then redrawn.
      tab.container.style.visibility = 'hidden';
      tab.container.style.display = 'flex';
      if (hoverWebglAtOnce()) {
        // The Mac: WebKit's DOM text and the WebGL atlas's glyphs differ in weight and smoothing, so a change
        // of renderer while the view shows is seen as its font changing. One look a hover: WebGL at once from
        // the contexts free, the view kept unseen until it has drawn; a pane with none stays on DOM throughout.
        for (const leaf of tab.viewTree.getAllLeaves()) leaf.renderer.restoreForHover();
        this.revealWhenDrawn(tab);
      } else {
        this.revealWhenDrawn(tab);
        // Drawn at once by xterm's DOM renderer (its panes' WebGL released while hidden); WebGL only once the
        // mouse has stayed VIEW_WEBGL_DWELL_MS, and only from contexts free: a glance along the strip makes no
        // context, and the selected tab's panes never lose theirs to a tab only viewed. Mini splits stay on DOM.
        this.armViewDwell();
      }
    }
    // Pages of the tab no longer shown left the screen, those of the one shown reached it (RFC 3.8).
    for (const t of [was, tab]) for (const leaf of t?.viewTree.getAllLeaves() ?? []) leaf.protocol.pages.refresh();
  }

  /**
   * Show the viewed tab's view once each of its panes has drawn since it was laid out, and two frames have
   * passed (its cells measured and its rows drawn with them), or VIEW_REVEAL_MAX_MS at most.
   */
  private revealWhenDrawn(tab: TabSession): void {
    const waiting = new Set(tab.viewTree.getAllLeaves().map((l) => l.terminal));
    let frames = 0;
    const subs = [...waiting].map((t) => t.onRender?.(() => {
      waiting.delete(t);
      check();
    }));
    // Drawn now it is laid out (xterm draws a terminal shown again only where it was asked to while hidden).
    for (const t of waiting) t.refresh?.(0, t.rows - 1);
    const done = () => {
      if (this.revealing !== reveal) return;
      this.endReveal();
      if (this.viewedTabId !== tab.id) return;
      tab.container.style.visibility = '';
      // The selected tab's view unseen under it: a pane over a webpage background (or one less than opaque)
      // is transparent, and the selected tab's text would show through the view. Its opacity alone, so it
      // keeps its size, renderers and the keyboard.
      const active = this.activeTabId !== null ? this.tabs.get(this.activeTabId) : undefined;
      if (active && active !== tab) active.container.classList.add('tab-content-under-view');
    };
    const check = () => { if (frames >= 2 && waiting.size === 0) done(); };
    const frame = () => {
      frames++;
      check();
      if (frames < 2 && this.revealing === reveal) reveal.frame = requestAnimationFrame(frame);
    };
    const reveal = {
      frame: requestAnimationFrame(frame),
      cap: setTimeout(done, VIEW_REVEAL_MAX_MS),
      subs,
    };
    this.revealing = reveal;
  }

  /** Every tab's view seen again that a view on hover hid (`revealWhenDrawn`). */
  private showUnderView(): void {
    for (const [, t] of this.tabs) t.container.classList.remove('tab-content-under-view');
  }

  /** A reveal under way (`revealWhenDrawn`) stopped. */
  private endReveal(): void {
    const r = this.revealing;
    if (!r) return;
    this.revealing = null;
    cancelAnimationFrame(r.frame);
    clearTimeout(r.cap);
    for (const s of r.subs) s?.dispose();
  }

  /**
   * The viewed tab's panes take WebGL contexts once VIEW_WEBGL_DWELL_MS pass from now (`viewTab`): armed
   * again at each scroll of the strip, as the mouse is passing tabs then, not resting on one.
   */
  private armViewDwell(): void {
    if (this.viewDwell !== null) clearTimeout(this.viewDwell);
    this.viewDwell = null;
    // The Mac's hover took its renderers as it began, for its whole length (`viewTab`).
    if (hoverWebglAtOnce()) return;
    const tab = this.viewedTabId !== null ? this.tabs.get(this.viewedTabId) : undefined;
    if (!tab) return;
    this.viewDwell = setTimeout(() => {
      this.viewDwell = null;
      if (this.viewedTabId !== tab.id) return;
      for (const leaf of tab.viewTree.getAllLeaves()) leaf.renderer.restoreForHover();
    }, VIEW_WEBGL_DWELL_MS);
  }

  /** The tab whose view shows over the selected tab's (`viewTab`), or null. */
  get viewedTab(): string | null {
    return this.viewedTabId;
  }

  switchTab(tabId: string): void {
    const tab = this.tabs.get(tabId);
    if (!tab) return;

    // A tab viewed on hover is selected, or another is: the view is the selected tab's alone again.
    if (this.viewedTabId !== null) {
      const viewed = this.tabs.get(this.viewedTabId);
      viewed?.tabElement.classList.remove('viewed');
      viewed?.container.classList.remove('tab-content-viewed');
      this.viewedTabId = null;
    }
    this.showUnderView();
    if (this.viewDwell !== null) clearTimeout(this.viewDwell);
    this.viewDwell = null;
    this.endReveal();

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
    this.revealTab(tabId);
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
    tab.viewTree.dispose();
    if (this.viewedTabId === tabId) this.viewedTabId = null;
    this.fits.unwatch(tab.tabElement);
    if (this.tooltipTabId === tabId) this.hideTabTooltip();
    tab.container.remove();
    tab.tabElement.remove();

    this.tabs.delete(tabId);
    this.showStripEdges();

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
  }

  applyTabActivityVisibility(show: boolean): void {
    const display = show ? '' : 'none';
    for (const [, tab] of this.tabs) {
      for (const status of tab.tabElement.querySelectorAll<HTMLElement>('.tab-status')) status.style.display = display;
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
    if (this.activeTabId) this.revealTab(this.activeTabId);
    else this.showStripEdges();
  }

  /** Settings' View tab on hover turned off: the selected tab's view again. */
  applyViewTabOnHover(on: boolean): void {
    if (!on) this.viewTab(null);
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

  /** Re-apply the focused pane's minimum size in every tab, after the settings changed. */
  applyFocusSizes(): void {
    for (const tab of this.tabs.values()) tab.viewTree.applyFocusSizes();
  }
}
