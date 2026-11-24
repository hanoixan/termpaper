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
import { SCROLL_SETTLE_MS, TabHover } from '../src/tab-hover';
import { fitLine, graphemes, middleEllipsis } from '../src/tab-fit';
import { installFakeTree, setUpPage } from './fixtures/tab-harness';

const WIDTH = 128;
const VIEW = 400;

/** The strip laid out as the engine would: tabs WIDTH px each from x = 0, VIEW px of it in view. */
function layOut(strip: HTMLElement): void {
  let scroll = 0;
  Object.defineProperty(strip, 'scrollLeft', { configurable: true, get: () => scroll, set: (v: number) => { scroll = v; strip.dispatchEvent(new Event('scroll')); } });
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
