/**
 * View tab on hover and the window's WebGL contexts: a tab only viewed takes no context of the selected
 * tab's panes, takes none until the mouse has stayed VIEW_WEBGL_DWELL_MS, and gives back what it took.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

let nextSession = 0;
const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { ContextBudget, PaneRenderer, type RendererAddon } from '../src/pane-renderer';
import { TabManager } from '../src/tab-manager';
import { hoverWebglAtOnce, VIEW_REVEAL_MAX_MS, VIEW_WEBGL_DWELL_MS } from '../src/tab-view';
import { installFakeTree, made, setUpPage } from './fixtures/tab-harness';

/** A pane renderer in `budget`, its addons faked. */
function pane(budget: ContextBudget): PaneRenderer {
  const addon = (): RendererAddon => ({
    onContextLoss: () => ({ dispose: () => {} }),
    setTransparentBackground: () => {},
    setTextureProvider: () => {},
    dispose: () => {},
  });
  return new PaneRenderer({ create: addon, budget }, { transparent: false });
}

describe('a tab viewed on hover, in the context budget', () => {
  it('never takes a context of the selected tab\'s panes, and takes free ones', () => {
    const budget = new ContextBudget(12);
    // The selected tab: 10 panes, all in WebGL.
    const selected = Array.from({ length: 10 }, () => pane(budget));
    // A hidden tab of 4 panes, released.
    const viewed = Array.from({ length: 4 }, () => pane(budget));
    for (const r of viewed) r.release();
    expect(selected.every((r) => r.mode === 'webgl')).toBe(true);
    for (const r of viewed) r.restoreForHover();
    // Two contexts free: two of its panes take them, the others stay on DOM (released), none waits.
    expect(viewed.map((r) => r.mode)).toEqual(['webgl', 'webgl', 'released', 'released']);
    expect(selected.every((r) => r.mode === 'webgl')).toBe(true);
    expect(budget.live).toBe(12);
    // Hovered off: given back.
    for (const r of viewed) r.release();
    expect(budget.live).toBe(10);
    expect(selected.every((r) => r.mode === 'webgl')).toBe(true);
  });

  it('is outranked by any pane shown for real', () => {
    const budget = new ContextBudget(2);
    const viewed = pane(budget);
    viewed.release();
    const shown = pane(budget);
    viewed.restoreForHover();
    expect(viewed.mode).toBe('webgl');
    // A third pane shown (a tab selected, a split): it takes the viewed pane's context, not the shown one's.
    const third = pane(budget);
    expect(third.mode).toBe('webgl');
    expect(shown.mode).toBe('webgl');
    expect(viewed.mode).toBe('waiting');
  });
});

describe('View tab on hover\'s WebGL dwell', () => {
  let tabs: TabManager;
  beforeEach(async () => {
    vi.useFakeTimers();
    installFakeTree();
    const page = setUpPage();
    tabs = new TabManager(page.root, page.bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    tabs.switchTab(tabs.tabIds()[0]!);
  });
  afterEach(() => vi.useRealTimers());

  it('shows a tab at once without WebGL, and asks for free contexts once the mouse has stayed', () => {
    const hovered = made[1]!.renderer;
    vi.mocked(hovered.restore).mockClear();
    tabs.viewTab(tabs.tabIds()[1]!);
    expect(hovered.restore).not.toHaveBeenCalled();
    expect(hovered.restoreForHover).not.toHaveBeenCalled();
    vi.advanceTimersByTime(VIEW_WEBGL_DWELL_MS - 1);
    expect(hovered.restoreForHover).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(hovered.restoreForHover).toHaveBeenCalledTimes(1);
    expect(hovered.restore).not.toHaveBeenCalled();
  });

  it('asks for none when the mouse leaves within the dwell', () => {
    const hovered = made[1]!.renderer;
    tabs.viewTab(tabs.tabIds()[1]!);
    vi.advanceTimersByTime(VIEW_WEBGL_DWELL_MS / 2);
    tabs.viewTab(null);
    vi.advanceTimersByTime(VIEW_WEBGL_DWELL_MS * 2);
    expect(hovered.restoreForHover).not.toHaveBeenCalled();
  });

  it('gives the selected tab back its view at a key', () => {
    tabs.viewTab(tabs.tabIds()[1]!);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', bubbles: true }));
    expect(tabs.viewedTab).toBe(tabs.tabIds()[1]);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
    expect(tabs.viewedTab).toBeNull();
  });
});

describe('View tab on hover while the strip scrolls', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('gives the viewed tab no WebGL while the strip keeps scrolling', async () => {
    installFakeTree();
    const page = setUpPage();
    const tabs = new TabManager(page.root, page.bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    tabs.switchTab(tabs.tabIds()[0]!);
    tabs.viewTab(tabs.tabIds()[1]!);
    const hovered = made[1]!.renderer;
    for (let i = 0; i < 10; i++) {
      vi.advanceTimersByTime(VIEW_WEBGL_DWELL_MS / 2);
      page.bar.dispatchEvent(new Event('scroll'));
    }
    expect(hovered.restoreForHover).not.toHaveBeenCalled();
    vi.advanceTimersByTime(VIEW_WEBGL_DWELL_MS);
    expect(hovered.restoreForHover).toHaveBeenCalledTimes(1);
  });
});

describe('A tab viewed on hover, before its panes have drawn', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is laid out unseen, then shown once they have drawn, or VIEW_REVEAL_MAX_MS at most', async () => {
    installFakeTree();
    const page = setUpPage();
    const tabs = new TabManager(page.root, page.bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    await tabs.createTab(null, 'c');
    tabs.switchTab(tabs.tabIds()[0]!);
    const box = (i: number) => made[i]!.container.parentElement!;
    // Panes that draw: shown after the frames that follow their drawing.
    let drew: (() => void) | null = null;
    (made[1]!.terminal as unknown as { onRender: (f: () => void) => { dispose(): void } }).onRender = (f) => { drew = f; return { dispose: () => {} }; };
    tabs.viewTab(tabs.tabIds()[1]!);
    expect(box(1).style.display).toBe('flex');
    expect(box(1).style.visibility).toBe('hidden');
    vi.advanceTimersByTime(40);
    expect(box(1).style.visibility).toBe('hidden');
    drew!();
    expect(box(1).style.visibility).toBe('');
    // Panes that never say they drew: shown at the cap.
    tabs.viewTab(tabs.tabIds()[2]!);
    expect(box(2).style.visibility).toBe('hidden');
    vi.advanceTimersByTime(VIEW_REVEAL_MAX_MS - 1);
    expect(box(2).style.visibility).toBe('hidden');
    vi.advanceTimersByTime(1);
    expect(box(2).style.visibility).toBe('');
    // Off the strip: the selected tab's again, nothing left unseen.
    tabs.viewTab(null);
    expect(box(2).style.visibility).toBe('');
    expect(box(0).style.visibility).toBe('');
  });
});

describe('View tab on hover on the Mac: one look a hover', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    Object.defineProperty(navigator, 'platform', { configurable: true, value: 'MacIntel' });
  });
  afterEach(() => {
    vi.useRealTimers();
    delete (navigator as { platform?: string }).platform;
  });

  it('takes free contexts as the view begins, kept unseen until drawn, and never changes renderer while shown', async () => {
    expect(hoverWebglAtOnce()).toBe(true);
    installFakeTree();
    const page = setUpPage();
    const tabs = new TabManager(page.root, page.bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    tabs.switchTab(tabs.tabIds()[0]!);
    const hovered = made[1]!.renderer;
    const box = made[1]!.container.parentElement!;
    let drew: (() => void) | null = null;
    (made[1]!.terminal as unknown as { onRender: (f: () => void) => { dispose(): void } }).onRender = (f) => { drew = f; return { dispose: () => {} }; };
    tabs.viewTab(tabs.tabIds()[1]!);
    expect(hovered.restoreForHover).toHaveBeenCalledTimes(1);
    expect(box.style.visibility).toBe('hidden');
    vi.advanceTimersByTime(40);
    expect(box.style.visibility).toBe('hidden');
    drew!();
    expect(box.style.visibility).toBe('');
    // Neither the dwell nor a scroll of the strip asks again while it shows.
    vi.advanceTimersByTime(VIEW_WEBGL_DWELL_MS * 3);
    page.bar.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(VIEW_WEBGL_DWELL_MS * 3);
    expect(hovered.restoreForHover).toHaveBeenCalledTimes(1);
  });
});

describe('The selected tab\'s view under a tab viewed on hover', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is unseen (its opacity alone) while the view shows, seen while the view is held and the moment it ends', async () => {
    installFakeTree();
    const page = setUpPage();
    const tabs = new TabManager(page.root, page.bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    await tabs.createTab(null, 'c');
    tabs.switchTab(tabs.tabIds()[0]!);
    const box = (i: number) => made[i]!.container.parentElement!;
    const under = () => box(0).classList.contains('tab-content-under-view');
    tabs.viewTab(tabs.tabIds()[1]!);
    // Held unseen while its panes draw: the selected tab's still shows, so nothing flashes empty.
    expect(box(1).style.visibility).toBe('hidden');
    expect(under()).toBe(false);
    vi.advanceTimersByTime(VIEW_REVEAL_MAX_MS);
    expect(box(1).style.visibility).toBe('');
    expect(under()).toBe(true);
    // Laid out and shown as ever, only unseen: no display or visibility of its own changed.
    expect(box(0).style.display).toBe('flex');
    expect(box(0).style.visibility).toBe('');
    // Another tab viewed: still unseen once that one shows; off the strip, seen at once.
    tabs.viewTab(tabs.tabIds()[2]!);
    expect(under()).toBe(false);
    vi.advanceTimersByTime(VIEW_REVEAL_MAX_MS);
    expect(under()).toBe(true);
    tabs.viewTab(null);
    expect(under()).toBe(false);
    // A viewed tab selected: every view seen.
    tabs.viewTab(tabs.tabIds()[1]!);
    vi.advanceTimersByTime(VIEW_REVEAL_MAX_MS);
    tabs.switchTab(tabs.tabIds()[1]!);
    expect([0, 1, 2].some((i) => box(i).classList.contains('tab-content-under-view'))).toBe(false);
  });

  it('is seen again when the viewed tab is closed from its tab without being selected', async () => {
    installFakeTree();
    const page = setUpPage();
    const tabs = new TabManager(page.root, page.bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    const [first, second] = tabs.tabIds() as [string, string];
    tabs.switchTab(first);
    const selected = made[0]!.container.parentElement!;
    tabs.viewTab(second);
    vi.advanceTimersByTime(VIEW_REVEAL_MAX_MS);
    expect(selected.classList.contains('tab-content-under-view')).toBe(true);
    await tabs.closeTab(second);
    expect(tabs.activeTab).toBe(first);
    expect(selected.classList.contains('tab-content-under-view')).toBe(false);
    expect(selected.style.display).toBe('flex');
    expect(tabs.viewedTab).toBeNull();
  });

  it('is seen again when the viewed tab is dragged to another window without being selected', async () => {
    installFakeTree();
    const page = setUpPage();
    const tabs = new TabManager(page.root, page.bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    const [first, second] = tabs.tabIds() as [string, string];
    tabs.switchTab(first);
    const selected = made[0]!.container.parentElement!;
    tabs.viewTab(second);
    vi.advanceTimersByTime(VIEW_REVEAL_MAX_MS);
    (tabs as unknown as { detachTab(id: string): void }).detachTab(second);
    expect(selected.classList.contains('tab-content-under-view')).toBe(false);
    expect(tabs.viewedTab).toBeNull();
  });

  it('is seen when the viewed tab is closed while it is still held unseen, and stays seen', async () => {
    installFakeTree();
    const page = setUpPage();
    const tabs = new TabManager(page.root, page.bar);
    await tabs.createTab(null, 'a');
    await tabs.createTab(null, 'b');
    const [first, second] = tabs.tabIds() as [string, string];
    tabs.switchTab(first);
    const selected = made[0]!.container.parentElement!;
    tabs.viewTab(second);
    await tabs.closeTab(second);
    // The reveal it had under way does not hide the selected tab's view afterwards.
    vi.advanceTimersByTime(VIEW_REVEAL_MAX_MS * 2);
    expect(selected.classList.contains('tab-content-under-view')).toBe(false);
  });
});
