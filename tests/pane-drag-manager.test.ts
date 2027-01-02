/**
 * Tabs dropped into panes and panes dragged by their bars, in TabManager: where a drag would land, what each
 * drop does (moved as it is within a tab; carried, its session with it, to another tab or window; a tab of its
 * own on a strip; a window of its own on no window; nothing in a pane's middle), and what is left closing (a
 * tab left empty, a window left with no tab).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Call } from './fixtures/tab-harness';

const calls: Call[] = [];
let nextSession = 0;
const offers = new Map<string, { payload: string; sessions: string[] }>();
const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  calls.push({ cmd, args });
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  if (cmd === 'offer_tab') {
    const token = `t${offers.size + 1}-${nextSession}`;
    offers.set(token, { payload: args!.payload as string, sessions: args!.sessionIds as string[] });
    return token;
  }
  if (cmd === 'claim_tab') {
    const claim = offers.get(args!.token as string) ?? null;
    offers.delete(args!.token as string);
    return claim;
  }
  if (cmd === 'retarget_tab') return true;
  if (cmd === 'kwin_cursor') return null;
  if (cmd === 'release_session') setTimeout(() => onRelease(args!.sessionId as string), 0);
  return null;
});
let onRelease: (sessionId: string) => void = () => {};
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));

const emitted: { event: string; payload: Record<string, unknown> }[] = [];
const listeners = new Map<string, (e: { payload: unknown }) => void>();
vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn(async (event: string, payload: Record<string, unknown>) => { emitted.push({ event, payload }); }),
  listen: vi.fn(async (event: string, handler: (e: { payload: unknown }) => void) => {
    listeners.set(event, handler);
    return () => listeners.delete(event);
  }),
}));
const closeWindow = vi.fn(async () => {});
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: closeWindow }) }));
const opened: { label: string; url: string }[] = [];
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: vi.fn(function (label: string, opts: { url: string }) { opened.push({ label, url: opts.url }); }),
}));

import { TabManager } from '../src/tab-manager';
import { SPRING_MS } from '../src/tab-drop';
import { DragPlace } from '../src/drag-screen';
import type { SplitNode, ViewLeaf } from '../src/split-view';
import { installFakeTree, setUpPage } from './fixtures/tab-harness';
import type { FakeLeaf } from './fixtures/tab-harness';

const at = { clientX: -5, clientY: -5, screenX: 1500, screenY: 400 };

function box(el: Element, left: number, top: number, width: number, height: number): void {
  (el as HTMLElement).getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) }) as DOMRect;
}

describe('tabs and panes dragged into panes and strips', () => {
  let tabs: TabManager;
  let bar: HTMLElement;

  beforeEach(() => {
    calls.length = 0;
    emitted.length = 0;
    opened.length = 0;
    offers.clear();
    listeners.clear();
    closeWindow.mockClear();
    installFakeTree();
    const page = setUpPage();
    bar = page.bar;
    tabs = new TabManager(page.root, bar);
    onRelease = (id) => tabs.routeHeld(id);
  });
  afterEach(() => vi.useRealTimers());

  const ids = () => tabs.tabIds();
  const leavesOf = (tabId: string) => tabs.treeOf(tabId)!.getAllLeaves() as FakeLeaf[];
  const cmds = (name: string) => calls.filter((c) => c.cmd === name);

  /** The panes tab `tabId`'s layout icon shows, in order. */
  const iconPanes = (tabId: string) => [...tabs.tabElementOf(tabId)!.querySelectorAll<HTMLElement>('.tab-layout-pane')].map((b) => b.dataset.paneId);

  /** A tab of `n` panes side by side (split from its first). */
  async function tabOf(n: number): Promise<string> {
    await tabs.createTab(null, 'cmd');
    const tabId = tabs.activeTab!;
    const tree = tabs.treeOf(tabId)!;
    for (let i = 1; i < n; i++) await tree.split(tree.getAllLeaves()[i - 1]!, 'vertical');
    return tabId;
  }

  describe('a pane let go', () => {
    it('on another pane of its tab moves there as it is: nothing released, offered or closed', async () => {
      const tabId = await tabOf(3);
      const [a, b, c] = leavesOf(tabId);
      calls.length = 0;
      await tabs.dropPane(tabId, a!, { kind: 'pane', tabId, leaf: c!, edge: 'bottom' }, at);
      expect(calls).toEqual([]);
      const root = tabs.treeOf(tabId)!.root as SplitNode;
      expect(root.children[0]).toBe(b);
      expect((root.children[1] as SplitNode).children).toEqual([c, a]);
      // Its tab's layout icon follows, though no pane's terminal resized.
      await Promise.resolve();
      expect(iconPanes(tabId)).toEqual([b!.paneId, c!.paneId, a!.paneId]);
      const box = (id: string) => tabs.tabElementOf(tabId)!.querySelector<HTMLElement>(`[data-pane-id="${id}"]`)!.style;
      expect([box(b!.paneId).left, box(c!.paneId).top, box(a!.paneId).top]).toEqual(['0%', '0%', '50%']);
    });

    it('on a pane of another tab is carried there, its session with it; its old tab keeps the rest', async () => {
      const from = await tabOf(2);
      const to = await tabOf(1);
      const [moving, staying] = leavesOf(from);
      moving!.history = 'its history';
      const target = leavesOf(to)[0]!;
      calls.length = 0;
      await tabs.dropPane(from, moving!, { kind: 'pane', tabId: to, leaf: target, edge: 'right' }, at);
      expect(cmds('release_session').map((c) => c.args!.sessionId)).toEqual([moving!.sessionId]);
      expect(cmds('offer_tab')).toHaveLength(1);
      expect(cmds('claim_tab')).toHaveLength(1);
      expect(cmds('close_session')).toEqual([]);
      expect(leavesOf(from)).toEqual([staying]);
      const there = leavesOf(to);
      expect(there.map((l) => l.sessionId)).toEqual([target.sessionId, moving!.sessionId]);
      expect(there[1]!.paneId).toBe(moving!.paneId);
      expect(there[1]!.opts.carriedScrollback).toBe('its history');
      expect((tabs.treeOf(to)!.root as SplitNode).direction).toBe('vertical');
      expect(tabs.activeTab).toBe(to);
      // Its old leaf let go of what it held here.
      expect(moving!.terminal.dispose).toHaveBeenCalledTimes(1);
      // Each tab's layout icon: the old one without the pane's box, the new one with it.
      await Promise.resolve();
      expect(iconPanes(from)).toEqual([staying!.paneId]);
      expect(iconPanes(to)).toEqual([target.paneId, moving!.paneId]);
    });

    it('its tab\'s only pane, on a pane of another tab: the tab, left empty, closes', async () => {
      const from = await tabOf(1);
      const to = await tabOf(1);
      await tabs.dropPane(from, leavesOf(from)[0]!, { kind: 'pane', tabId: to, leaf: leavesOf(to)[0]!, edge: 'left' }, at);
      expect(ids()).toEqual([to]);
      expect(leavesOf(to)).toHaveLength(2);
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it('on the strip: a tab of its own where it was let go, the pane gone from its tab', async () => {
      const first = await tabOf(1);
      const from = await tabOf(2);
      const moving = leavesOf(from)[1]!;
      await tabs.dropPane(from, moving, { kind: 'strip', index: 0 }, at);
      expect(ids()).toHaveLength(3);
      expect(ids()[1]).toBe(first);
      expect(leavesOf(ids()[0]!).map((l) => l.sessionId)).toEqual([moving.sessionId]);
      expect(leavesOf(from)).toHaveLength(1);
      expect(cmds('close_session')).toEqual([]);
    });

    it('its tab\'s only pane, on the strip: the tab moves there, nothing carried', async () => {
      const a = await tabOf(1);
      const b = await tabOf(1);
      calls.length = 0;
      await tabs.dropPane(b, leavesOf(b)[0]!, { kind: 'strip', index: 0 }, at);
      expect(ids()).toEqual([b, a]);
      expect(calls).toEqual([]);
    });

    it('in a pane\'s middle, on itself, or on the window: nothing', async () => {
      const tabId = await tabOf(2);
      const [a] = leavesOf(tabId);
      calls.length = 0;
      for (const here of [{ kind: 'center' }, { kind: 'self' }, { kind: 'window' }] as const) await tabs.dropPane(tabId, a!, here, at);
      expect(calls).toEqual([]);
      expect(leavesOf(tabId)).toHaveLength(2);
    });

    it('off the page, where no window takes it: a window of its own, the pane gone from its tab', async () => {
      const tabId = await tabOf(2);
      const moving = leavesOf(tabId)[1]!;
      await tabs.dropPane(tabId, moving, { kind: 'outside' }, at);
      const drop = emitted.find((e) => e.event === 'tab-drop')!;
      expect(drop.payload).toMatchObject({ kind: 'pane', screenX: 1500, screenY: 400 });
      expect(opened).toHaveLength(1);
      expect(new URLSearchParams(opened[0]!.url.split('?')[1]).get('claim')).toBe(drop.payload.token);
      expect(leavesOf(tabId)).toHaveLength(1);
      const offered = JSON.parse(offers.get(drop.payload.token as string)!.payload);
      expect(offered.tab.root).toMatchObject({ type: 'pane', id: moving.paneId });
      expect(closeWindow).not.toHaveBeenCalled();
    });

    it('off the page, the window\'s last pane: the window closes as its tab goes', async () => {
      const tabId = await tabOf(1);
      await tabs.dropPane(tabId, leavesOf(tabId)[0]!, { kind: 'outside' }, at);
      expect(opened).toHaveLength(1);
      expect(tabs.tabCount).toBe(0);
      expect(closeWindow).toHaveBeenCalledTimes(1);
    });

    it('on another window that refuses it (a pane\'s middle there): it stays, its session taken back', async () => {
      const tabId = await tabOf(2);
      const moving = leavesOf(tabId)[1]!;
      const dropping = tabs.dropPane(tabId, moving, { kind: 'outside' }, at);
      await vi.waitFor(() => expect(emitted.find((e) => e.event === 'tab-drop')).toBeTruthy());
      const token = emitted.find((e) => e.event === 'tab-drop')!.payload.token;
      listeners.get('tab-drop-refused')!({ payload: { token } });
      await dropping;
      expect(leavesOf(tabId)).toHaveLength(2);
      expect(opened).toEqual([]);
      expect(cmds('claim_tab').map((c) => c.args!.token)).toEqual([token]);
      expect(moving.startOutput).toHaveBeenCalled();
      expect(moving.terminal.dispose).not.toHaveBeenCalled();
    });

    it('on another window that takes it: gone from here', async () => {
      const tabId = await tabOf(2);
      const moving = leavesOf(tabId)[1]!;
      const dropping = tabs.dropPane(tabId, moving, { kind: 'outside' }, at);
      await vi.waitFor(() => expect(emitted.find((e) => e.event === 'tab-drop')).toBeTruthy());
      listeners.get('tab-drop-accepted')!({ payload: { token: emitted.find((e) => e.event === 'tab-drop')!.payload.token } });
      await dropping;
      expect(leavesOf(tabId)).toHaveLength(1);
      expect(opened).toEqual([]);
    });
  });

  describe('a tab dropped into a pane', () => {
    it('takes the pane\'s half with all its panes, its splits kept; the tab closes, no session closed', async () => {
      const from = await tabOf(3);
      (tabs.treeOf(from)!.root as SplitNode).sizes = [0.2, 0.3, 0.5];
      const moving = leavesOf(from).map((l) => l.sessionId);
      const to = await tabOf(1);
      const target = leavesOf(to)[0]!;
      await tabs.dropTabIntoPane(from, to, target, 'bottom');
      expect(ids()).toEqual([to]);
      expect(cmds('close_session')).toEqual([]);
      expect(cmds('release_session').map((c) => c.args!.sessionId).sort()).toEqual([...moving].sort());
      const root = tabs.treeOf(to)!.root as SplitNode;
      expect(root.direction).toBe('horizontal');
      expect(root.sizes).toEqual([0.5, 0.5]);
      expect(root.children[0]).toBe(target);
      const half = root.children[1] as SplitNode;
      expect(half.direction).toBe('vertical');
      expect(half.sizes.map((x) => Math.round(x * 10) / 10)).toEqual([0.2, 0.3, 0.5]);
      expect((half.children as ViewLeaf[]).map((l) => l.sessionId)).toEqual(moving);
    });

    it('on its own tab: nothing', async () => {
      const tabId = await tabOf(2);
      calls.length = 0;
      await tabs.dropTabIntoPane(tabId, tabId, leavesOf(tabId)[0]!, 'left');
      expect(calls).toEqual([]);
    });
  });

  describe('a tab torn off onto another window', () => {
    it('refused there (a pane\'s middle): stays, its sessions taken back', async () => {
      await tabOf(1);
      const tabId = await tabOf(2);
      const tearing = tabs.tearOffTab(tabId, 500, 300, { x: 0, y: 0 });
      await vi.waitFor(() => expect(emitted.find((e) => e.event === 'tab-drop')).toBeTruthy());
      const drop = emitted.find((e) => e.event === 'tab-drop')!;
      expect(drop.payload.kind).toBe('tab');
      listeners.get('tab-drop-refused')!({ payload: { token: drop.payload.token } });
      await tearing;
      expect(ids()).toContain(tabId);
      expect(leavesOf(tabId).every((l) => vi.mocked(l.startOutput).mock.calls.length > 0)).toBe(true);
      expect(opened).toEqual([]);
      expect(closeWindow).not.toHaveBeenCalled();
    });
  });

  describe('where a drag over this window would land', () => {
    /** A window 1024 wide: the strip at the top; the shown tab's two panes side by side below it. */
    async function laidOut(): Promise<{ left: FakeLeaf; right: FakeLeaf; tabId: string; other: string }> {
      const other = await tabOf(1);
      const tabId = await tabOf(2);
      box(bar, 0, 0, 800, 32);
      bar.querySelectorAll('.titlebar-tab').forEach((el, i) => box(el, i * 100, 0, 100, 32));
      const [left, right] = leavesOf(tabId);
      box(left!.container, 0, 40, 500, 600);
      box(right!.container, 504, 40, 500, 600);
      return { left: left!, right: right!, tabId, other };
    }

    it('a pane\'s edge slice, its middle, the pane dragged itself, the strip', async () => {
      const { left, right, tabId } = await laidOut();
      expect(tabs.dropTargetAt(990, 300, { kind: 'pane', tabId, leaf: left })).toMatchObject({ kind: 'pane', leaf: right, edge: 'right' });
      expect(tabs.dropTargetAt(750, 330, { kind: 'pane', tabId, leaf: left })).toEqual({ kind: 'center' });
      expect(tabs.dropTargetAt(100, 300, { kind: 'pane', tabId, leaf: left })).toEqual({ kind: 'self' });
      expect(tabs.dropTargetAt(140, 16, { kind: 'pane', tabId, leaf: left })).toEqual({ kind: 'strip', index: 1 });
      expect(tabs.dropTargetAt(2000, 16, null)).toEqual({ kind: 'outside' });
    });

    it('for a tab dragged: its own panes are itself; another tab shown, they are targets', async () => {
      const { left, tabId, other } = await laidOut();
      expect(tabs.dropTargetAt(10, 300, { kind: 'tab', tabId })).toEqual({ kind: 'self' });
      expect(tabs.dropTargetAt(10, 300, { kind: 'tab', tabId: other })).toMatchObject({ kind: 'pane', leaf: left, edge: 'left' });
    });

    it('a pane\'s half is shown with the splitter at its middle, and cleared', async () => {
      const { right, tabId } = await laidOut();
      tabs.showDropMark({ kind: 'pane', tabId, leaf: right, edge: 'bottom' });
      const half = document.querySelector<HTMLElement>('.pane-drop-half')!;
      const splitter = document.querySelector<HTMLElement>('.pane-drop-splitter')!;
      expect([half.style.left, half.style.top, half.style.width, half.style.height]).toEqual(['504px', '340px', '500px', '300px']);
      expect([splitter.style.top, splitter.style.height, splitter.style.width]).toEqual(['338px', '4px', '500px']);
      tabs.showDropMark({ kind: 'center' });
      expect(document.querySelector('.pane-drop-half')).toBeNull();
      expect(document.querySelector('.pane-drop-splitter')).toBeNull();
    });

    it('a pane dragged by its bar: the half shown under the pointer, dropped there, moved as it is', async () => {
      const { left, right, tabId } = await laidOut();
      const tree = tabs.treeOf(tabId)!;
      tree.onHeaderPress!(left, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 45 }));
      const move = (type: string, x: number, y: number) => document.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, buttons: type === 'mouseup' ? 0 : 1, clientX: x, clientY: y }));
      move('mousemove', 300, 300);
      expect(document.querySelector('.pane-drag-ghost')).not.toBeNull();
      expect(document.querySelector('.pane-drop-half')).toBeNull();
      move('mousemove', 750, 630);
      expect(document.querySelector<HTMLElement>('.pane-drop-half')?.dataset.edge).toBe('bottom');
      move('mouseup', 750, 630);
      await vi.waitFor(() => expect((tree.root as SplitNode).direction).toBe('horizontal'));
      expect((tree.root as SplitNode).children).toEqual([right, left]);
      expect(document.querySelector('.pane-drop-half')).toBeNull();
      expect(document.querySelector('.pane-drag-ghost')).toBeNull();
      expect(cmds('release_session')).toEqual([]);
    });

    it('a pane dragged by its bar, Esc: nothing moves, nothing shown', async () => {
      const { left, tabId } = await laidOut();
      const tree = tabs.treeOf(tabId)!;
      const before = tree.getAllLeaves();
      tree.onHeaderPress!(left, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 45 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 990, clientY: 300 }));
      expect(document.querySelector('.pane-drop-half')).not.toBeNull();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 990, clientY: 300 }));
      await new Promise((r) => setTimeout(r, 10));
      expect(tree.getAllLeaves()).toEqual(before);
      expect((tree.root as SplitNode).children).toEqual(before);
      expect(document.querySelector('.pane-drop-half')).toBeNull();
      expect(emitted.some((e) => e.event === 'tab-drag-end')).toBe(true);
    });

    it('where no window knows its place (Wayland): the other windows told the pointer by this page\'s place', async () => {
      const { left, tabId } = await laidOut();
      const read = vi.fn(async () => ({ x: 40, y: 60, scale: 1 }));
      tabs.dragPlace = new DragPlace(read);
      tabs.treeOf(tabId)!.onHeaderPress!(left, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 45 }));
      // Off the page to the right: its screen point is the dragging surface's own, of no use elsewhere.
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 1100, clientY: 200, screenX: 1100, screenY: 200 }));
      await vi.waitFor(() => expect(emitted.find((e) => e.event === 'tab-drag-hover')).toBeTruthy());
      expect(emitted.find((e) => e.event === 'tab-drag-hover')!.payload).toMatchObject({ screenX: 1140, screenY: 260, kind: 'pane', inSource: false });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      // The next drag reads the place again (the window may have moved between).
      tabs.treeOf(tabId)!.onHeaderPress!(left, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 45 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 1100, clientY: 200 }));
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    it('a tab dragged off the strip where no window knows its place: told by this page\'s place too', async () => {
      await laidOut();
      tabs.dragPlace = new DragPlace(async () => ({ x: 10, y: 20, scale: 2 }));
      const tabEl = bar.querySelectorAll<HTMLElement>('.titlebar-tab')[0]!;
      tabEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0, clientX: 50, clientY: 16 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 1100, clientY: 300, screenX: 1100, screenY: 300 }));
      await vi.waitFor(() => expect(emitted.find((e) => e.event === 'tab-drag-hover')).toBeTruthy());
      expect(emitted.find((e) => e.event === 'tab-drag-hover')!.payload).toMatchObject({ screenX: 2210, screenY: 620 });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    it('elsewhere the mouse event\'s own screen point is told, as it is', async () => {
      const { left, tabId } = await laidOut();
      tabs.treeOf(tabId)!.onHeaderPress!(left, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 45 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 1100, clientY: 200, screenX: 1500, screenY: 400 }));
      expect(emitted.find((e) => e.event === 'tab-drag-hover')?.payload).toMatchObject({ screenX: 1500, screenY: 400 });
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });

    it('a dragged pane resting on another tab of the strip shows that tab', async () => {
      const { left, tabId, other } = await laidOut();
      vi.useFakeTimers();
      tabs.treeOf(tabId)!.onHeaderPress!(left, new MouseEvent('mousedown', { button: 0, clientX: 100, clientY: 45 }));
      document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, buttons: 1, clientX: 40, clientY: 16 }));
      expect(tabs.activeTab).toBe(tabId);
      vi.advanceTimersByTime(SPRING_MS + 1);
      expect(tabs.activeTab).toBe(other);
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
  });

  describe('a drop from another window', () => {
    async function laidOut() {
      const tabId = await tabOf(1);
      box(bar, 0, 0, 800, 32);
      bar.querySelectorAll('.titlebar-tab').forEach((el, i) => box(el, i * 100, 0, 100, 32));
      const pane = leavesOf(tabId)[0]!;
      box(pane.container, 0, 40, 1000, 600);
      return { tabId, pane };
    }
    /** An offer as another window makes it: a tab of one pane. */
    function offered(): string {
      const payload = {
        version: 1,
        tab: { shellName: 'pwsh', focusedPane: 'far', root: { type: 'pane', id: 'far', shell: null, startCwd: null, cwd: null, command: null } },
        panes: { 'far-session': { paneId: 'far', scrollback: 'from afar', content: [], consent: null } },
      };
      offers.set('far', { payload: JSON.stringify(payload), sessions: ['far-session'] });
      return 'far';
    }

    it('on a pane\'s edge slice: in that half of the pane', async () => {
      const { tabId, pane } = await laidOut();
      const answer = vi.fn();
      expect(await tabs.takeForeignDrop(offered(), 'pane', 990, 300, answer)).toBe('accepted');
      expect(answer).toHaveBeenCalledWith(true);
      expect(leavesOf(tabId).map((l) => l.sessionId)).toEqual([pane.sessionId, 'far-session']);
    });

    it('in a pane\'s middle: refused, never claimed', async () => {
      await laidOut();
      const answer = vi.fn();
      expect(await tabs.takeForeignDrop(offered(), 'tab', 500, 340, answer)).toBe('refused');
      expect(answer).toHaveBeenCalledWith(false);
      expect(cmds('claim_tab')).toEqual([]);
    });

    it('on the strip: a tab of its own there', async () => {
      const { tabId } = await laidOut();
      expect(await tabs.takeForeignDrop(offered(), 'pane', 20, 16, () => {})).toBe('accepted');
      expect(ids()).toHaveLength(2);
      expect(ids()[1]).toBe(tabId);
    });

    it('elsewhere in the window: a tab joins the tabs, last; a pane is refused', async () => {
      await laidOut();
      expect(await tabs.takeForeignDrop(offered(), 'pane', 1010, 300, () => {})).toBe('refused');
      expect(await tabs.takeForeignDrop(offered(), 'tab', 1010, 300, () => {})).toBe('accepted');
      expect(ids()).toHaveLength(2);
    });

    it('not over this page: missed, nothing said', async () => {
      await laidOut();
      const answer = vi.fn();
      expect(await tabs.takeForeignDrop(offered(), 'tab', 5000, 300, answer)).toBe('missed');
      expect(answer).not.toHaveBeenCalled();
    });
  });
});
