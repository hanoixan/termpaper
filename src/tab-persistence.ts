/**
 * A window's tabs saved and brought back: captured for the session and preset files
 * (`captureTabs`, `collectScrollback`) and restored from them (`restoreTabs`), parked before the page
 * goes and claimed by the page that comes back (`parkWindow`, `claimParked`, `openParked`, `unpark`),
 * and checkpointed for a page that crashes (`checkpointWindow`).
 */
import { invoke } from './invoke';
import { ViewLeaf, paneHistory } from './split-view';
import { spawnSession } from './session';
import { spawnPanes } from './failed-pane';
import { paneLayouts, spawnCwd } from './layout';
import type { TabLayout } from './layout';
import { carryPane, carryTab, parkedSessions, parseParked } from './tear-off';
import type { CarriedPane, ParkedWindow, TearOffPayload } from './tear-off';
import type { OutputPlace } from './output-flow';
import { log, errorKind, warnWith } from './log';
import { isLive, type TabCarrier } from './tab-carry';
import { tabLayout, type TabsHost } from './tab-session';

/** The window's tabs as saved, parked and checkpointed (tab-manager.ts). */
export class TabPersistence {
  /** Each pane's carry as last checkpointed, by leaf: only panes with output since are carried again. */
  private checkpointed = new WeakMap<ViewLeaf, { carry: CarriedPane; place: OutputPlace }>();
  /** Each pane's buffer as last collected, by pane id (see `collectScrollback`). */
  private collected = new Map<string, string | null>();
  /** Panes whose serialization failed, so that is logged once. */
  private unserializable = new Set<string>();

  constructor(private readonly host: TabsHost, private readonly carrier: TabCarrier) {}

  /**
   * Park this window before its page goes (a recycle; an app restart): every tab's live sessions released, the
   * output each sent before its hold parsed, and every tab carried as a torn-off tab is, under the window's
   * id `windowId`, for the page that comes back to claim (`claimParked`). False if it could not be parked:
   * its sessions this window's again, with what they held.
   */
  async parkWindow(windowId: string): Promise<boolean> {
    const order = this.host.tabIds();
    const released: string[] = [];
    for (const tabId of order) {
      const live = this.host.tabs.get(tabId)?.viewTree.getAllLeaves().filter(isLive).map((leaf) => leaf.sessionId) ?? [];
      released.push(...live);
      await this.carrier.releaseAndDrain(tabId, live);
    }
    const tabs: ParkedWindow['tabs'] = [];
    let activeTab = 0;
    for (const tabId of order) {
      const tab = this.host.tabs.get(tabId);
      const layout = tab && tabLayout(tab);
      if (!tab || !layout) continue;
      if (tabId === this.host.activeTabId) activeTab = tabs.length;
      tabs.push(carryTab(layout, tab.viewTree.getAllLeaves()));
    }
    const parked: ParkedWindow = { version: 1, tabs, activeTab };
    try {
      await invoke('park_window', { windowId, payload: JSON.stringify(parked), sessionIds: parkedSessions(parked) });
      return true;
    } catch (e) {
      log.warn('tab', 'Could not park the window:', e);
      this.carrier.takeBack(released);
      return false;
    }
  }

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
    for (const tabId of this.host.tabIds()) {
      const tab = this.host.tabs.get(tabId);
      const layout = tab && tabLayout(tab);
      if (!tab || !layout) continue;
      if (tabId === this.host.activeTabId) activeTab = tabs.length;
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
    for (const sessionId of claim?.sessions ?? []) this.host.leafOf(sessionId)?.startOutput();
  }

  /** A parked window's tabs opened here, its shells running on where they were, and its tab shown. */
  openParked(parked: ParkedWindow): void {
    const before = this.host.tabIds().length;
    for (const tab of parked.tabs) this.carrier.openCarriedTab(tab);
    const shown = this.host.tabIds()[before + parked.activeTab];
    if (shown) this.host.switchTab(shown);
  }

  /** The tabs, in tab-bar order, as saved in session and preset files. */
  captureTabs(): { tabs: TabLayout[]; activeTab: number } {
    const tabs: TabLayout[] = [];
    let activeTab = 0;
    for (const el of this.host.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab')) {
      const tab = this.host.tabs.get(el.dataset.tabId ?? '');
      const layout = tab && tabLayout(tab);
      if (!tab || !layout) continue;
      if (tab.id === this.host.activeTabId) activeTab = tabs.length;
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
        tabId = this.host.setupTab(tab.shellName, (tree) => {
          // As the tab was saved, whatever Maximize Focused Pane by Default says.
          tree.setMaximizeFocused(tab.maximizeFocusedPane === true);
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
    if (ids[activeTab]) this.host.switchTab(ids[activeTab]);
  }

  /**
   * Each pane's buffer, serialized with colors, by pane id. Only the panes
   * with output since the last collection (or not collected yet) are
   * serialized again: the rest are as collected then. With `changedOnly`,
   * null unless some pane is.
   */
  collectScrollback(changedOnly: boolean): Record<string, string> | null {
    const leaves = Array.from(this.host.tabs.values()).flatMap((tab) => tab.viewTree.getAllLeaves());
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
}
