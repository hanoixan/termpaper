/**
 * Tabs and panes on their way between windows: offered under a token with their sessions released
 * (`offerTab`, the window's output drained first), claimed and opened by the window that takes them
 * (`claimTab`, `openCarriedTab`, `insertCarried`), told where they were dropped (`announceDrop`), given a
 * window of their own (`openWindowAt`), or taken back (`withdraw`, `takeBack`).
 */
import { newWindowOptions } from './window-options';
import { invoke } from './invoke';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ViewLeaf } from './split-view';
import { TearOffAnchor, tearOffWindowOrigin } from './tab-drag';
import { exitCode, markExited } from './process-exit';
import { carryTab, liveSessions, parseTearOff } from './tear-off';
import type { TearOffPayload } from './tear-off';
import type { Edge } from './edge-split';
import { log, errorKind, warnWith } from './log';
import { carriedParts, tabLayout, type TabSession, type TabsHost } from './tab-session';

/** How long a tear-off waits for xterm to parse what a pane already has. */
const PARSE_WAIT_MS = 500;
/** How long a dropped tab waits for a window under the drop to claim it. */
const DROP_ANSWER_MS = 300;

/** A pane whose session still runs: not a placeholder, and its process has not exited. */
export const isLive = (leaf: ViewLeaf) => !leaf.failed && exitCode(leaf.sessionId) === undefined;

/** What a window under a drop said: took it, refused it (a pane's middle), or nothing in time. */
type DropAnswer = 'accepted' | 'refused' | 'none';

/** The window's tabs and panes carried to and from other windows (tab-manager.ts). */
export class TabCarrier {
  /** Sessions being released, waiting for the mark that their output before the hold has all arrived. */
  private heldWaits = new Map<string, () => void>();
  /** How long a tear-off waits for that mark before going on without it. */
  heldWaitMs = 2000;

  constructor(private readonly host: TabsHost) {}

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
      tabId = this.host.setupTab(payload.tab.shellName, (tree) => {
        // The tab's own, carried with it from its window.
        tree.setMaximizeFocused(payload.tab.maximizeFocusedPane === true);
        tree.buildLayout(payload.tab.root, sessions, {}, false, carried);
        if (payload.tab.focusedPane) tree.focusPane(payload.tab.focusedPane);
      }, insertBeforeIndex);
    } catch (e) {
      // The tab could not be built: its shells would run with no pane.
      log.warn('tab', 'Could not open a torn-off tab:', e);
      for (const sessionId of liveSessions(payload)) invoke('close_session', { sessionId }).catch(warnWith('session', 'close_session failed:'));
      return;
    }
    const tab = this.host.tabs.get(tabId)!;
    this.settleCarried(tab, tab.viewTree.getAllLeaves(), payload);
  }

  /**
   * A claimed tab's or pane's layout put in the half of pane `target` of tab `tabId` on its `edge` side, its
   * own splits kept within it (`insertLayoutAt`), and that tab shown. In a tab of its own instead where the
   * pane went meanwhile: nothing carried is lost.
   */
  insertCarried(tabId: string, target: ViewLeaf, edge: Edge, payload: TearOffPayload): void {
    const tab = this.host.tabs.get(tabId);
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
    if (this.host.activeTabId !== tabId) this.host.switchTab(tabId);
    this.settleCarried(tab, leaves, payload);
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

  /**
   * Offer tab `tab` for a window to claim; its token. Null if it cannot be:
   * it stays, the `released` sessions this window's again, and what they held comes here.
   */
  async offerTab(tab: TabSession, released: string[]): Promise<string | null> {
    const layout = tabLayout(tab);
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
  takeBack(sessions: string[]): void {
    for (const sessionId of sessions) {
      // Its pane takes the output again through a new channel, starting with what was held.
      invoke('adopt_session', { sessionId })
        .then(() => this.host.leafOf(sessionId)?.startOutput())
        .catch(warnWith('tab', 'Could not take back a session:'));
    }
  }

  /**
   * What was offered under `token` taken back by this window (a window it was dropped on refused it): its
   * `released` sessions this window's again, each pane taking its output through a channel of its own, what
   * was held first. False if a window claimed it meanwhile: it has gone there.
   */
  async withdraw(token: string, released: string[]): Promise<boolean> {
    const claim = await invoke<{ payload: string; sessions: string[] } | null>('claim_tab', { token }).catch((e) => {
      log.warn('tab', 'Could not take back a dropped tab:', e);
      return null;
    });
    if (!claim) return false;
    for (const sessionId of released) this.host.leafOf(sessionId)?.startOutput();
    return true;
  }

  /**
   * Tell the windows where the tab (`kind` tab) or pane (`kind` pane) was dropped: `accepted` if one under that
   * point claimed it within DROP_ANSWER_MS, `refused` if one said a drop there does nothing (a pane's middle),
   * `none` if none answered. Listening starts first, so a quick answer is not missed.
   */
  async announceDrop(token: string, shellName: string, screenX: number, screenY: number, kind: 'tab' | 'pane'): Promise<DropAnswer> {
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
   * A window of its own for what was offered under `token` and dropped on no window, at (`screenX`, `screenY`)
   * less the grab point `anchor`. KDE on Wayland: a mouse event's screen point is this window's own (every
   * window reads 0, 0), and no window can place itself; KWin says where the pointer is, and the new window asks
   * KWin to put itself there (kwinAt). Null elsewhere.
   */
  async openWindowAt(token: string, screenX: number, screenY: number, anchor: TearOffAnchor): Promise<void> {
    const cursor = await invoke<{ x: number; y: number } | null>('kwin_cursor').catch(() => null);
    const kwinAt = cursor ? tearOffWindowOrigin(cursor.x, cursor.y, anchor) : null;
    await this.openWindowFor(token, kwinAt ?? tearOffWindowOrigin(screenX, screenY, anchor), kwinAt);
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
  async releaseAndDrain(tabId: string, sessions: string[]): Promise<void> {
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
    await Promise.all((this.host.tabs.get(tabId)?.viewTree.getAllLeaves() ?? []).map(parsed));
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
}
