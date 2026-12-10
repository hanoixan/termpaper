/**
 * Tabs of a fixed width in a strip that scrolls: the selected tab always in view, the strip's edges marked
 * where tabs are out of view; a tab's line cut by graphemes, and fitted once for the same text, room and font.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn(async (cmd: string): Promise<unknown> => (cmd === 'create_session' ? { session_id: `s${Math.random()}` } : null));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { STRIP_FADE_PX } from '../src/tab-strip';
import { EDGE_SCROLL_MAX, edgeScrollStep } from '../src/tab-drag';
import { SCROLL_SETTLE_MS, TabHover } from '../src/tab-hover';
import { fitLine, graphemes, middleEllipsis } from '../src/tab-fit';
import { installFakeTree, setUpPage } from './fixtures/tab-harness';

const WIDTH = 128;
const VIEW = 400;

/** The strip laid out as the engine would: tabs WIDTH px each from x = 0, VIEW px of it in view. */
function layOut(strip: HTMLElement): void {
  let scroll = 0;
  Object.defineProperty(strip, 'scrollLeft', { configurable: true, get: () => scroll, set: (v: number) => {
    // Clamped, as the engine's.
    const next = Math.max(0, Math.min(v, strip.querySelectorAll('.titlebar-tab').length * WIDTH - VIEW));
    if (next === scroll) return;
    scroll = next;
    strip.dispatchEvent(new Event('scroll'));
  } });
  Object.defineProperty(strip, 'clientWidth', { configurable: true, get: () => VIEW });
  Object.defineProperty(strip, 'scrollWidth', { configurable: true, get: () => strip.querySelectorAll('.titlebar-tab').length * WIDTH });
  strip.getBoundingClientRect = () => ({ left: 0, right: VIEW, top: 0, bottom: 36, width: VIEW, height: 36, x: 0, y: 0, toJSON: () => ({}) });
  const proto = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (!this.classList.contains('titlebar-tab')) return proto.call(this);
    const i = [...strip.querySelectorAll('.titlebar-tab')].indexOf(this);
    const left = i * WIDTH - scroll;
    return { left, right: left + WIDTH, top: 2, bottom: 36, width: WIDTH, height: 34, x: left, y: 2, toJSON: () => ({}) };
  });
}

const inView = (tabs: TabManager, id: string, strip: HTMLElement) => {
  const r = tabs.tabElementOf(id)!.getBoundingClientRect();
  return r.left >= 0 && r.right <= strip.clientWidth;
};

describe('the tab strip', () => {
  let tabs: TabManager;
  let strip: HTMLElement;
  beforeEach(async () => {
    installFakeTree();
    const page = setUpPage();
    strip = page.bar;
    layOut(strip);
    tabs = new TabManager(page.root, strip);
    for (let i = 0; i < 12; i++) await tabs.createTab(null, `t${i}`);
  });

  it('brings a new tab into view, whole, and marks the edge where tabs are out of view', () => {
    const last = tabs.tabIds()[11]!;
    expect(inView(tabs, last, strip)).toBe(true);
    expect(strip.scrollLeft).toBe(12 * WIDTH - VIEW);
    expect(strip.classList.contains('tp-more-left')).toBe(true);
    expect(strip.classList.contains('tp-more-right')).toBe(false);
  });

  it('brings a tab switched to into view, either way, and a moved one', () => {
    const first = tabs.tabIds()[0]!;
    tabs.switchTab(first);
    expect(strip.scrollLeft).toBe(0);
    expect(inView(tabs, first, strip)).toBe(true);
    expect(strip.classList.contains('tp-more-left')).toBe(false);
    expect(strip.classList.contains('tp-more-right')).toBe(true);
    const sixth = tabs.tabIds()[6]!;
    tabs.switchTab(sixth);
    expect(inView(tabs, sixth, strip)).toBe(true);
    expect(strip.classList.contains('tp-more-left')).toBe(true);
    expect(strip.classList.contains('tp-more-right')).toBe(true);
    // Moved to the end: followed there.
    tabs.reorderTab(6, 12);
    expect(inView(tabs, sixth, strip)).toBe(true);
  });

});

describe('the strip\'s own scroll', () => {
  it('is no browse: View tab on hover neither waits nor shows a tab for it', () => {
    vi.useFakeTimers();
    try {
      const bar = document.createElement('div');
      const view = vi.fn();
      const scrolled = vi.fn();
      let own = true;
      new TabHover(bar, { enabled: () => true, tabAt: () => 't9', view, scrolled, ownScroll: () => own }, () => 0);
      bar.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
      view.mockClear();
      bar.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(SCROLL_SETTLE_MS * 2);
      expect(scrolled).not.toHaveBeenCalled();
      expect(view).not.toHaveBeenCalled();
      // The user's scroll: as before.
      own = false;
      bar.dispatchEvent(new Event('scroll'));
      vi.advanceTimersByTime(SCROLL_SETTLE_MS);
      expect(scrolled).toHaveBeenCalled();
      expect(view).toHaveBeenCalledWith('t9');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a tab\'s line', () => {
  it('is cut by graphemes: an emoji sequence, a flag and a letter with its marks stay whole', () => {
    expect(graphemes('a\u{1F468}‍\u{1F469}‍\u{1F467}b')).toHaveLength(3);
    expect(graphemes('\u{1F1EB}\u{1F1F7}')).toHaveLength(1);
    expect(graphemes('é')).toHaveLength(1);
    const family = '\u{1F468}‍\u{1F469}‍\u{1F467}';
    const cut = middleEllipsis(`${family}${family}${family}${family}`, 30, (s) => graphemes(s).length * 10);
    expect(cut).toBe(`${family}…${family}`);
  });

  it('is fitted once for the same text, room and font', () => {
    const line = document.createElement('span');
    document.body.appendChild(line);
    let reads = 0;
    Object.defineProperty(line, 'clientWidth', { configurable: true, get: () => 50 });
    Object.defineProperty(line, 'scrollWidth', { configurable: true, get: () => { reads++; return [...(line.textContent ?? '')].length * 10; } });
    fitLine(line, 'abcdefghijkl');
    const first = reads;
    expect(first).toBeGreaterThan(0);
    fitLine(line, 'abcdefghijkl');
    expect(reads).toBe(first);
    fitLine(line, 'abcdefghijklm');
    expect(reads).toBeGreaterThan(first);
  });
});

describe('a tab brought into view', () => {
  it('is kept clear of the fade on a side with more tabs beyond it', async () => {
    installFakeTree();
    const page = setUpPage();
    layOut(page.bar);
    const tabs = new TabManager(page.root, page.bar);
    for (let i = 0; i < 12; i++) await tabs.createTab(null, `t${i}`);
    for (const i of [0, 6, 2, 11, 5]) {
      tabs.switchTab(tabs.tabIds()[i]!);
      const r = tabs.tabElementOf(tabs.tabIds()[i]!)!.getBoundingClientRect();
      expect(r.left).toBeGreaterThanOrEqual(i === 0 ? 0 : STRIP_FADE_PX);
      expect(r.right).toBeLessThanOrEqual(VIEW - (i === 11 ? 0 : STRIP_FADE_PX));
    }
  });
});

describe('a tab dragged along the strip', () => {
  it('scrolls the strip at an edge, faster nearer it, none away from it', () => {
    expect(edgeScrollStep(200, 0, 400)).toBe(0);
    expect(edgeScrollStep(399, 0, 400)).toBeGreaterThan(edgeScrollStep(370, 0, 400));
    expect(edgeScrollStep(370, 0, 400)).toBeGreaterThan(0);
    expect(edgeScrollStep(420, 0, 400)).toBe(EDGE_SCROLL_MAX);
    expect(edgeScrollStep(5, 0, 400)).toBeLessThan(0);
    expect(edgeScrollStep(-10, 0, 400)).toBe(-EDGE_SCROLL_MAX);
  });

  it('reaches a place scrolled out of view, and the drop shows the moved tab, not the selected one', async () => {
    vi.useFakeTimers();
    try {
      installFakeTree();
      const page = setUpPage();
      layOut(page.bar);
      const tabs = new TabManager(page.root, page.bar);
      for (let i = 0; i < 12; i++) await tabs.createTab(null, `t${i}`);
      const selected = tabs.tabIds()[3]!;
      tabs.switchTab(selected);
      const first = tabs.tabIds()[0]!;
      const firstEl = tabs.tabElementOf(first)!;
      const at = (x: number) => ({ bubbles: true, clientX: x, clientY: 18, screenX: x, screenY: 18, button: 0, buttons: 1 });
      const start = page.bar.scrollLeft;
      firstEl.dispatchEvent(new MouseEvent('mousedown', at(60)));
      document.dispatchEvent(new MouseEvent('mousemove', at(200)));
      vi.advanceTimersByTime(200);
      // Away from the edges: no scroll.
      expect(page.bar.scrollLeft).toBe(start);
      // Held at the strip's right edge: it scrolls, frame by frame, to its end.
      document.dispatchEvent(new MouseEvent('mousemove', at(VIEW - 2)));
      vi.advanceTimersByTime(2000);
      expect(page.bar.scrollLeft).toBe(12 * WIDTH - VIEW);
      document.dispatchEvent(new MouseEvent('mouseup', { ...at(VIEW - 2), buttons: 0 }));
      // Dropped past the last tab: moved to the end, and that is what the strip shows.
      const order = [...page.bar.querySelectorAll<HTMLElement>('.titlebar-tab')].map((e) => e.dataset.tabId);
      expect(order[order.length - 1]).toBe(first);
      expect(inView(tabs, first, page.bar)).toBe(true);
      expect(tabs.activeTab).toBe(selected);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('a tab half out of view, clicked', () => {
  it('scrolls whole into view without showing the neighbor that slid under the mouse', () => {
    vi.useFakeTimers();
    try {
      const bar = document.createElement('div');
      const neighbor = document.createElement('div');
      neighbor.className = 'titlebar-tab';
      neighbor.dataset.tabId = 'neighbor';
      bar.appendChild(neighbor);
      const view = vi.fn();
      let own = false;
      new TabHover(bar, { enabled: () => true, tabAt: () => 'neighbor', view, scrolled: vi.fn(), ownScroll: () => own }, () => performance.now());
      bar.dispatchEvent(new MouseEvent('mousemove', { clientX: 390, clientY: 18 }));
      view.mockClear();
      // The click's tab scrolled whole into view by the app: the engine then sends a move where the mouse
      // still is, over the neighbor now.
      own = true;
      bar.dispatchEvent(new Event('scroll'));
      own = false;
      neighbor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 390, clientY: 18 }));
      vi.advanceTimersByTime(SCROLL_SETTLE_MS * 3);
      neighbor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 390, clientY: 18 }));
      expect(view).not.toHaveBeenCalled();
      // The mouse moves: the tab under it shows, as ever.
      neighbor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 392, clientY: 18 }));
      expect(view).toHaveBeenLastCalledWith('neighbor');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('after the app\'s own scroll, a move that stops on a tab', () => {
  it('shows it once the mouse has been still for 80 ms; a still mouse shows nothing', () => {
    vi.useFakeTimers();
    try {
      const bar = document.createElement('div');
      const neighbor = document.createElement('div');
      neighbor.className = 'titlebar-tab';
      neighbor.dataset.tabId = 'neighbor';
      bar.appendChild(neighbor);
      const view = vi.fn();
      let own = false;
      let now = 0;
      new TabHover(bar, { enabled: () => true, tabAt: () => 'neighbor', view, scrolled: vi.fn(), ownScroll: () => own }, () => now);
      bar.dispatchEvent(new MouseEvent('mousemove', { clientX: 390, clientY: 18 }));
      view.mockClear();
      own = true;
      bar.dispatchEvent(new Event('scroll'));
      own = false;
      // A real move within the 80 ms, then the mouse still on the neighbor.
      now = 20;
      vi.advanceTimersByTime(20);
      neighbor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 395, clientY: 18 }));
      vi.advanceTimersByTime(SCROLL_SETTLE_MS - 1);
      expect(view).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(view).toHaveBeenCalledWith('neighbor');
      // A still mouse after the app's own scroll: nothing, however long.
      view.mockClear();
      now = 1000;
      own = true;
      bar.dispatchEvent(new Event('scroll'));
      own = false;
      neighbor.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 395, clientY: 18 }));
      vi.advanceTimersByTime(SCROLL_SETTLE_MS * 4);
      expect(view).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});
