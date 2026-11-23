/**
 * Closing a pane, or a tab, leaves nothing listening behind: every listener
 * a pane or a tree put on the document or the window is removed, and every
 * ResizeObserver and media query it watched is let go. Real panes (xterm in
 * jsdom), with the backend's commands answered here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let nextSession = 0;
const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  if (cmd === 'list_shells') return [];
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string) => invoke(cmd),
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
// jsdom measures no cells: a test that needs a size sets one.
const measured = vi.hoisted(() => ({ cell: null as { width: number; height: number } | null }));
vi.mock('../src/cell-metrics', () => ({ cellMetrics: () => measured.cell }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));

import { SplitViewTree } from '../src/split-view';
import type { SplitViewCallbacks, ViewLeaf } from '../src/split-view';

/** Listeners on one target, as added and not yet removed. */
class Listening {
  readonly live = new Map<string, number>();
  private restore: (() => void)[] = [];

  constructor(private name: string, target: EventTarget) {
    const add = target.addEventListener;
    const remove = target.removeEventListener;
    const keyOf = (type: string, listener: unknown, options?: boolean | EventListenerOptions) =>
      `${type}|${typeof options === 'boolean' ? options : !!options?.capture}|${listenerIds.get(listener) ?? listenerIds.set(listener, listenerIds.size).get(listener)}`;
    const listenerIds = new Map<unknown, number>();
    const live = this.live;
    target.addEventListener = function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions) {
      if (listener) {
        const key = keyOf(type, listener, options);
        const signal = typeof options === 'object' ? options.signal : undefined;
        if (!signal?.aborted && !live.has(key)) {
          live.set(key, 1);
          signal?.addEventListener('abort', () => live.delete(key));
        }
      }
      return add.call(this, type, listener, options);
    };
    target.removeEventListener = function (this: EventTarget, type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions) {
      if (listener) live.delete(keyOf(type, listener, options));
      return remove.call(this, type, listener, options);
    };
    this.restore.push(() => {
      target.addEventListener = add;
      target.removeEventListener = remove;
    });
  }

  get count(): number {
    return this.live.size;
  }

  /** The types still listened for, for a failure's message. */
  types(): string {
    return `${this.name}: ${[...this.live.keys()].map((k) => k.split('|')[0]).join(', ')}`;
  }

  stop(): void {
    for (const r of this.restore) r();
  }
}

/** ResizeObservers and media queries made, and those let go. */
const observers: { observing: number; disconnected: boolean }[] = [];
const mediaListeners = new Set<unknown>();

class FakeResizeObserver {
  private entry = { observing: 0, disconnected: false };
  constructor(_callback: ResizeObserverCallback) {
    observers.push(this.entry);
  }
  observe(): void { this.entry.observing++; }
  unobserve(): void { this.entry.observing = Math.max(0, this.entry.observing - 1); }
  disconnect(): void { this.entry.observing = 0; this.entry.disconnected = true; }
}

const observing = () => observers.filter((o) => o.observing > 0 && !o.disconnected).length;

function callbacks(): SplitViewCallbacks {
  return {
    onLeafCreated: () => {}, onLeafRemoved: () => {}, onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
    onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
  };
}

describe('closing panes and tabs', () => {
  let doc: Listening;
  let win: Listening;
  let root: HTMLElement;

  beforeEach(() => {
    observers.length = 0;
    mediaListeners.clear();
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({
      matches: false,
      addEventListener: (_t: string, l: unknown) => mediaListeners.add(l),
      removeEventListener: (_t: string, l: unknown) => mediaListeners.delete(l),
      // xterm's own watch of the pixel ratio.
      addListener: (l: unknown) => mediaListeners.add(l),
      removeListener: (l: unknown) => mediaListeners.delete(l),
    }));
    root = document.createElement('div');
    document.body.appendChild(root);
    doc = new Listening('document', document);
    win = new Listening('window', window);
  });

  afterEach(() => {
    doc.stop();
    win.stop();
    root.remove();
    vi.unstubAllGlobals();
  });

  /** A tree of one pane, then split in three (a row, and the second pane split in a column). */
  async function threePanes(): Promise<{ tree: SplitViewTree; leaves: ViewLeaf[] }> {
    const tree = new SplitViewTree(root, callbacks());
    const first = tree.createLeaf('s0', root, null);
    const second = await tree.split(first, 'vertical', null);
    await tree.split(second, 'horizontal', null);
    return { tree, leaves: tree.getAllLeaves() };
  }

  it('leaves no listener of a closed pane on the document or the window', async () => {
    const tree = new SplitViewTree(root, callbacks());
    const first = tree.createLeaf('s0', root, null);
    const afterOne = { doc: doc.count, win: win.count, observing: observing(), media: mediaListeners.size };
    const second = await tree.split(first, 'vertical', null);
    expect(doc.count).toBeGreaterThanOrEqual(afterOne.doc);
    tree.removeLeaf(second);
    expect(doc.count, doc.types()).toBe(afterOne.doc);
    expect(win.count, win.types()).toBe(afterOne.win);
    expect(observing()).toBe(afterOne.observing);
    expect(mediaListeners.size).toBe(afterOne.media);
    tree.dispose();
  });

  it('leaves nothing listening once a tab is closed (its tree disposed)', async () => {
    const before = { doc: doc.count, win: win.count };
    const { tree } = await threePanes();
    expect(observing()).toBeGreaterThan(0);
    tree.dispose();
    expect(doc.count, doc.types()).toBe(before.doc);
    expect(win.count, win.types()).toBe(before.win);
    expect(observing()).toBe(0);
    expect(mediaListeners.size).toBe(0);
  });

  it('leaves nothing listening once a tab is torn off (its tree detached, its sessions kept)', async () => {
    const before = { doc: doc.count, win: win.count };
    const { tree } = await threePanes();
    invoke.mockClear();
    tree.detach();
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'close_session')).toHaveLength(0);
    expect(doc.count, doc.types()).toBe(before.doc);
    expect(win.count, win.types()).toBe(before.win);
    expect(observing()).toBe(0);
    expect(mediaListeners.size).toBe(0);
  });

  it('puts nothing on the document or the window by being imported', async () => {
    vi.resetModules();
    const before = { doc: doc.count, win: win.count };
    await import('../src/split-view');
    expect(doc.count, doc.types()).toBe(before.doc);
    expect(win.count, win.types()).toBe(before.win);
  });

  it('puts nothing on the document for a pane menu that is not showing', async () => {
    const { tree, leaves } = await threePanes();
    const idle = doc.count;
    const screen = leaves[0].container.querySelector('.xterm-screen')!;
    const open = () => screen.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 5, clientY: 5, shiftKey: true }));
    open();
    const menu = document.querySelector<HTMLElement>('.split-context-menu')!;
    expect(menu.style.display).toBe('block');
    // Escape, a click or another right click elsewhere hides it, and what it listened with goes with it.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(menu.style.display).toBe('none');
    expect(doc.count, doc.types()).toBe(idle);
    open();
    document.body.click();
    expect(menu.style.display).toBe('none');
    expect(doc.count, doc.types()).toBe(idle);
    open();
    document.body.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true }));
    expect(menu.style.display).toBe('none');
    expect(doc.count, doc.types()).toBe(idle);
    tree.dispose();
  });

  it('listens on the document during a rectangle selection only', async () => {
    const { tree, leaves } = await threePanes();
    const idle = doc.count;
    const leaf = leaves[0];
    const start = vi.spyOn(leaf.selectionCursor, 'startMouseRect');
    const finish = vi.spyOn(leaf.selectionCursor, 'finishMouseRect');
    // The drag starts only where the terminal has a size.
    measured.cell = { width: 8, height: 16 };
    leaf.container.querySelector('.xterm-screen')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, ctrlKey: true, clientX: 20, clientY: 20 }));
    expect(start).toHaveBeenCalledWith(2, 1);
    expect(doc.count).toBeGreaterThan(idle);
    // A drag across cells (a release where it was pressed drops the rectangle instead).
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 60, clientY: 50 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 60, clientY: 50 }));
    expect(finish).toHaveBeenCalledTimes(1);
    expect(doc.count, doc.types()).toBe(idle);
    measured.cell = null;
    tree.dispose();
  });
});

describe('dividers', () => {
  let root: HTMLElement;
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    root = document.createElement('div');
    document.body.appendChild(root);
  });
  afterEach(() => {
    root.remove();
    vi.unstubAllGlobals();
  });

  /** A drag of `divider` by `dx` px in a row 1000 px wide (frames run at once). */
  function drag(divider: HTMLElement, container: HTMLElement, dx: number): void {
    vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({ width: 1000, height: 500, left: 0, top: 0, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 0; });
    divider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 500 + dx }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  }

  for (const end of ['dispose', 'detach'] as const) {
    it(`give the page its cursor and selection back when the tab ends mid-drag (${end})`, async () => {
      const tree = new SplitViewTree(root, callbacks());
      const first = tree.createLeaf('s0', root, null);
      await tree.split(first, 'vertical', null);
      const split = first.parent!;
      vi.spyOn(split.container, 'getBoundingClientRect').mockReturnValue({ width: 1000, height: 500, left: 0, top: 0, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });
      split.dividers[0].dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500 }));
      expect([document.body.style.cursor, document.body.style.userSelect]).toEqual(['col-resize', 'none']);
      tree[end]();
      expect([document.body.style.cursor, document.body.style.userSelect]).toEqual(['', '']);
      // The drag's mouseup, when it comes, finds nothing to do.
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
      expect([document.body.style.cursor, document.body.style.userSelect]).toEqual(['', '']);
    });
  }

  it('stay the same elements as panes come and go, and each drags the panes beside it', async () => {
    const tree = new SplitViewTree(root, callbacks());
    const first = tree.createLeaf('s0', root, null);
    const second = await tree.split(first, 'vertical', null);
    const split = first.parent!;
    const [d1] = split.dividers;
    await tree.split(second, 'vertical', null);
    const [, d2] = split.dividers;
    expect(split.dividers[0]).toBe(d1);
    expect(d1.isConnected && d2.isConnected).toBe(true);
    split.sizes = [0.4, 0.3, 0.3];
    drag(d2, split.container, 100);
    expect(split.sizes.map((s) => Math.round(s * 100))).toEqual([40, 40, 20]);
    // The first pane goes: the divider after it goes, and the one left is now the first, and drags as such.
    tree.removeLeaf(first);
    expect(split.dividers).toEqual([d2]);
    split.sizes = [0.5, 0.5];
    drag(d2, split.container, -100);
    expect(split.sizes.map((s) => Math.round(s * 100))).toEqual([40, 60]);
    tree.dispose();
  });

  it('stop a drag whose pane beside it goes mid-drag, leaving a size for each pane, so later drags still work', async () => {
    const tree = new SplitViewTree(root, callbacks());
    const first = tree.createLeaf('s0', root, null);
    const second = await tree.split(first, 'vertical', null);
    const third = await tree.split(second, 'vertical', null);
    const split = first.parent!;
    const [d1, d2] = split.dividers;
    vi.spyOn(split.container, 'getBoundingClientRect').mockReturnValue({ width: 1000, height: 500, left: 0, top: 0, right: 1000, bottom: 500, x: 0, y: 0, toJSON: () => ({}) });
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { fn(0); return 0; });
    d2!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 500 }));
    // The third pane's shell exits while its divider is held.
    tree.removeLeaf(third);
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 600 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
    expect(split.sizes).toHaveLength(split.children.length);
    expect(document.body.style.cursor).toBe('');
    split.sizes = [0.5, 0.5];
    drag(d1!, split.container, 100);
    expect(split.sizes.map((s) => Math.round(s * 100))).toEqual([60, 40]);
    expect(second.container.style.flex).toContain('40%');
    tree.dispose();
  });
});
