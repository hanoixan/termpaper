/**
 * Tabs and panes dragged and dropped: where a drag over this window would land (`dropTargetAt`) and its
 * mark, a drag from another window shown and its drop taken, a pane dragged by its bar moved within its
 * tab, to another tab, onto the strip or out of the window, and a tab torn off or dropped into a pane.
 */
import { invoke } from './invoke';
import { emit } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ViewLeaf, capturePane } from './split-view';
import { paneTitle } from './split-view-types';
import type { TabLayout } from './layout';
import { TearOffAnchor } from './tab-drag';
import { carryTab } from './tear-off';
import type { TearOffPayload } from './tear-off';
import type { DragPoint } from './pane-drag';
import { dropAt, landing, stripIndex } from './pane-drop';
import { toScreen, type DragPlace } from './drag-screen';
import type { Edge } from './edge-split';
import { log, warnWith } from './log';
import { isLive, type TabCarrier } from './tab-carry';
import { asNewTab, place, type TabsHost } from './tab-session';
import type { TabStrip } from './tab-strip';

/**
 * How long a dragged pane rests on a tab of the strip before that tab is shown, so the pane can be dropped
 * on one of its panes.
 * @internal Exported for its tests.
 */
export const SPRING_MS = 600;

/** What is dragged: a tab, or a pane of a tab (this window's); null, something from another window. */
export type DragSource = { kind: 'tab'; tabId: string } | { kind: 'pane'; tabId: string; leaf: ViewLeaf } | null;

/**
 * Where a drag over this window would land (pane-drop.ts `dropAt`, with this window's parts): `strip`, in the
 * tab strip at `index`; `pane`, in the half of pane `leaf` of the shown tab on its `edge` side; `center`, in a
 * pane's middle, where a drop does nothing; `self`, over what is dragged; `window`, over none of those;
 * `outside`, not over this window's page.
 */
export type DropHere =
  | { kind: 'outside' }
  | { kind: 'window' }
  | { kind: 'self' }
  | { kind: 'center' }
  | { kind: 'strip'; index: number }
  | { kind: 'pane'; tabId: string; leaf: ViewLeaf; edge: Edge };

/** The window's drags and drops of tabs and panes (tab-manager.ts). */
export class TabDrops {
  /** The half of a pane a drag would take, and the splitter it would make (`showDropMark`). */
  private dropMark: { half: HTMLElement; splitter: HTMLElement } | null = null;
  /** The tab a dragged pane rests on, and its wait to be shown (`springTo`). */
  private spring: { tabId: string; timer: ReturnType<typeof setTimeout> } | null = null;
  /** When a dragged pane's place was last told to the other windows. */
  private paneHoverSent = 0;

  constructor(
    private readonly host: TabsHost,
    private readonly carrier: TabCarrier,
    private readonly strip: TabStrip,
    /** Whether a pane is being dragged by its bar (pane-drag.ts). */
    private readonly paneDragging: () => boolean,
    /** This page's place on the screen for a drag, where it must be read (TabManager.dragPlace). */
    private readonly dragPlace: () => DragPlace | null,
  ) {}

  /**
   * Where a drag at (`x`, `y`) in this page would land (`DropHere`): its strip, a pane of the shown tab (what
   * is dragged, `source`, being `self`: the dragged pane, or every pane of the dragged tab), or neither.
   */
  dropTargetAt(x: number, y: number, source: DragSource): DropHere {
    const shown = this.host.activeTabId ? this.host.tabs.get(this.host.activeTabId) : undefined;
    const leaves = shown?.viewTree.getAllLeaves() ?? [];
    const panes = leaves.map((leaf) => ({
      id: leaf.paneId,
      box: leaf.container.getBoundingClientRect(),
      self: (source?.kind === 'tab' && source.tabId === shown?.id) || (source?.kind === 'pane' && source.leaf === leaf),
    }));
    const at = dropAt(x, y, { width: window.innerWidth, height: window.innerHeight }, this.host.tabBar.getBoundingClientRect(), panes);
    switch (at.kind) {
      case 'strip': {
        const dragged = source?.kind === 'tab' ? this.host.tabs.get(source.tabId)?.tabElement : undefined;
        const tabs = [...this.host.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab')].filter((el) => el !== dragged).map((el) => el.getBoundingClientRect());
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
    if (here.kind === 'strip') this.strip.showExternalDropPlaceholder(x);
    else this.strip.hideExternalDropPlaceholder();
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
    this.strip.hideExternalDropPlaceholder();
    if (here.kind === 'outside') return 'missed';
    if (here.kind === 'center' || (kind === 'pane' && here.kind !== 'strip' && here.kind !== 'pane')) {
      answer(false);
      return 'refused';
    }
    const payload = await this.carrier.claimTab(token).catch((e) => {
      log.warn('tab', 'Could not claim the dropped tab:', e);
      return null;
    });
    if (!payload) return 'missed';
    answer(true);
    if (here.kind === 'pane') this.carrier.insertCarried(here.tabId, here.leaf, here.edge, payload);
    else this.carrier.openCarriedTab(payload, here.kind === 'strip' ? here.index : undefined);
    return 'accepted';
  }

  /** A dragged pane moved: where it would land shown, here or (off this page) in the window under it. */
  paneDragMoved(source: { tabId: string; leaf: ViewLeaf }, at: DragPoint): void {
    const here = this.dropTargetAt(at.clientX, at.clientY, { kind: 'pane', ...source });
    this.showDropMark(here);
    if (here.kind === 'strip') this.strip.showExternalDropPlaceholder(at.clientX);
    else this.strip.hideExternalDropPlaceholder();
    this.springTo(here.kind === 'strip' ? this.tabAtX(at.clientX) : null);
    const now = Date.now();
    if (now - this.paneHoverSent >= 50) {
      this.paneHoverSent = now;
      this.tellHover(at, {
        tabId: source.tabId, shellName: this.host.tabs.get(source.tabId)?.shellName ?? '',
        sourceLabel: getCurrentWindow().label, kind: 'pane', inSource: here.kind !== 'outside',
      });
    }
  }

  /**
   * The other windows told where a dragged tab or pane is (`tab-drag-hover`, with `about` it): at the mouse
   * event's screen point; where no window knows its place (`dragPlace`), at this page's place plus the point
   * in it (the event's screen point is this window's own surface's there), once that place is read.
   */
  tellHover(at: DragPoint, about: Record<string, unknown>): void {
    const tell = (screenX: number, screenY: number) => {
      emit('tab-drag-hover', { ...about, screenX, screenY }).catch(warnWith('tab', 'Could not tell the windows about a drag:'));
    };
    const dragPlace = this.dragPlace();
    if (!dragPlace) {
      tell(at.screenX, at.screenY);
      return;
    }
    dragPlace.current().then((place) => {
      if (!place) return;
      const screen = toScreen(place, at.clientX, at.clientY);
      tell(screen.x, screen.y);
    }).catch(warnWith('tab', 'Could not tell the windows about a drag:'));
  }

  /** A dragged pane let go: into a pane, onto a strip, into another window or a new one, or nowhere. */
  paneDropped(source: { tabId: string; leaf: ViewLeaf }, at: DragPoint): void {
    const here = this.dropTargetAt(at.clientX, at.clientY, { kind: 'pane', ...source });
    this.paneDragEnded(here.kind !== 'outside');
    this.dropPane(source.tabId, source.leaf, here, at).catch(warnWith('tab', 'Could not move the pane:'));
  }

  /**
   * A dragged pane's marks cleared. With `tell`, the other windows clear theirs; not for a drop off this page,
   * where the window under it clears its own as it takes the drop.
   */
  paneDragEnded(tell = true): void {
    this.dragPlace()?.end();
    this.clearDropMark();
    this.strip.hideExternalDropPlaceholder();
    this.springTo(null);
    if (tell) emit('tab-drag-end', { sourceLabel: getCurrentWindow().label }).catch(warnWith('tab', 'Could not tell the windows a drag ended:'));
  }

  /** The tab of the strip at `x`, if any (its id). */
  private tabAtX(x: number): string | null {
    for (const el of this.host.tabBar.querySelectorAll<HTMLElement>('.titlebar-tab')) {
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
    if (tabId === null || tabId === this.host.activeTabId || !this.host.tabs.has(tabId)) return;
    this.spring = {
      tabId,
      timer: setTimeout(() => {
        this.spring = null;
        if (this.paneDragging() && this.host.tabs.has(tabId)) this.host.switchTab(tabId);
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
    const tab = this.host.tabs.get(tabId);
    if (!tab || !tab.viewTree.getAllLeaves().includes(leaf)) return;
    if (here.kind === 'pane') {
      if (here.tabId === tabId) {
        // Moved in its tab: its box too, whether or not a pane's size changed (a resize relays it out as well).
        if (tab.viewTree.moveLeaf(leaf, here.leaf, here.edge)) tab.layoutIcon.relayout();
        return;
      }
      const payload = await this.carryPaneHere(tabId, leaf);
      if (payload) this.carrier.insertCarried(here.tabId, here.leaf, here.edge, payload);
      return;
    }
    if (here.kind === 'strip') {
      if (tab.viewTree.getAllLeaves().length === 1) {
        const from = this.host.tabIds().indexOf(tabId);
        if (here.index !== from && here.index !== from + 1) this.host.reorderTab(from, here.index);
        this.host.switchTab(tabId);
        return;
      }
      const payload = await this.carryPaneHere(tabId, leaf);
      if (payload) this.carrier.openCarriedTab(payload, here.index);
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
    const first = this.host.tabs.get(tabId);
    if (!first) return;
    const released = first.viewTree.getAllLeaves().filter(isLive).map((leaf) => leaf.sessionId);
    await this.carrier.releaseAndDrain(tabId, released);
    const tab = this.host.tabs.get(tabId);
    if (!tab) return;
    const token = await this.carrier.offerTab(tab, released);
    if (!token) return;
    const payload = await this.carrier.claimTab(token);
    if (!payload) return;
    this.host.detachTab(tabId);
    this.carrier.insertCarried(targetTab, target, edge, payload);
  }

  /**
   * Pane `leaf` of tab `tabId` offered, as a tab of one pane, for a window to claim: its session released and
   * its output here all parsed first. Its token and the sessions released; null if it cannot be (it stays, its
   * session this window's again) or it went meanwhile (exited 0).
   */
  private async offerPane(tabId: string, leaf: ViewLeaf): Promise<{ token: string; released: string[] } | null> {
    const released = isLive(leaf) ? [leaf.sessionId] : [];
    await this.carrier.releaseAndDrain(tabId, released);
    const tab = this.host.tabs.get(tabId);
    if (!tab || !tab.viewTree.getAllLeaves().includes(leaf)) return null;
    // A tab of its own now: a new tab, taking Maximize Focused Pane by Default.
    const layout: TabLayout = asNewTab({ shellName: tab.shellName, title: paneTitle(leaf) || tab.shellName, focusedPane: leaf.paneId, root: capturePane(leaf) });
    const live = isLive(leaf) ? [leaf.sessionId] : [];
    try {
      const token = await invoke<string>('offer_tab', { payload: JSON.stringify(carryTab(layout, [leaf])), sessionIds: live });
      return { token, released };
    } catch (e) {
      log.warn('tab', 'Could not move the pane:', e);
      this.carrier.takeBack(released);
      return null;
    }
  }

  /** Pane `leaf` of tab `tabId` carried for this window itself to put elsewhere: its payload, the pane gone from its tab. */
  private async carryPaneHere(tabId: string, leaf: ViewLeaf): Promise<TearOffPayload | null> {
    const offered = await this.offerPane(tabId, leaf);
    if (!offered) return null;
    const payload = await this.carrier.claimTab(offered.token);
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
    const shellName = this.host.tabs.get(tabId)?.shellName ?? 'Terminal';
    const answer = await this.carrier.announceDrop(offered.token, shellName, at.screenX, at.screenY, 'pane');
    if (answer === 'refused' && await this.carrier.withdraw(offered.token, offered.released)) return;
    if (answer === 'none') await this.carrier.openWindowAt(offered.token, at.screenX, at.screenY, this.firstSlotAnchor());
    this.removeCarriedLeaf(tabId, leaf);
  }

  /** Where a new window's only tab is grabbed: the first tab slot's left part, the strip's middle. */
  private firstSlotAnchor(): TearOffAnchor {
    const strip = this.host.tabBar.getBoundingClientRect();
    const firstTab = this.host.tabBar.querySelector<HTMLElement>('.titlebar-tab')?.getBoundingClientRect();
    return { x: (firstTab ? firstTab.left + this.host.tabBar.scrollLeft : strip.left) + 20, y: strip.top + strip.height / 2 };
  }

  /**
   * Pane `leaf`, gone to another tab or window with its session: out of tab `tabId`, the gap closed; the tab
   * closed if it is left empty, and the window if that was its last tab.
   */
  private removeCarriedLeaf(tabId: string, leaf: ViewLeaf): void {
    const tab = this.host.tabs.get(tabId);
    if (!tab) return;
    tab.viewTree.takeOutLeaf(leaf);
    if (tab.viewTree.root !== null) return;
    const wasLastTab = this.host.tabs.size === 1;
    this.host.detachTab(tabId);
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
    const first = this.host.tabs.get(tabId);
    if (!first) return;
    const released = first.viewTree.getAllLeaves().filter(isLive).map((leaf) => leaf.sessionId);
    await this.carrier.releaseAndDrain(tabId, released);
    // An exit that came before the hold has been applied: a pane exited 0 has closed (maybe the tab
    // with it), one exited otherwise goes as exited.
    const tab = this.host.tabs.get(tabId);
    if (!tab) return;
    const token = await this.carrier.offerTab(tab, released);
    if (!token) return;

    const answer = await this.carrier.announceDrop(token, tab.shellName, screenX, screenY, 'tab');
    if (answer === 'refused' && await this.carrier.withdraw(token, released)) return;
    if (answer === 'none') await this.carrier.openWindowAt(token, screenX, screenY, anchor);
    const wasLastTab = this.host.tabs.size === 1 && this.host.tabs.has(tabId);
    this.host.detachTab(tabId);
    if (wasLastTab) {
      getCurrentWindow().close().catch(warnWith('tab', 'Could not close the window:'));
    }
  }
}
