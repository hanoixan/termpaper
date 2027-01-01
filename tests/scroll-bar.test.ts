import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import {
  bandFollowsMaximized, clampWidth, LEAVE_MS, MIN_EDGE_INSET_PX, lineForDrag, PaneScrollBar, platformScrollBar, resizeInset, SCROLL_LINGER_MS, ScrollBarState, scrollBarLook,
  setPlatformScrollBar, setWindowMaximized, thumbGeometry, trackInsets, watchScale,
} from '../src/scroll-bar';

/** How far a clipped screen is moved (terminal-screen.ts `clipOffsetPx`): 0 unless a test moves it. */
const clipOffset = vi.hoisted(() => ({ x: 0, y: 0 }));
vi.mock('../src/terminal-screen', async (original) => ({ ...(await original<object>()), clipOffsetPx: () => clipOffset }));

describe('the scroll bar width', () => {
  it('is whole px from 2 to 16', () => {
    expect(clampWidth(17)).toBe(16);
    expect(clampWidth(1)).toBe(2);
    expect(clampWidth(11.6)).toBe(12);
  });

  it('is the platform\'s until set, clamped; hiding too', () => {
    setPlatformScrollBar({ width: 17, inset: 4.5, hide: true });
    expect(platformScrollBar()).toEqual({ width: 16, inset: 5, insetPerScale: null, hide: true });
    expect(scrollBarLook({})).toEqual({ width: 16, hide: true, inset: 5, corner: 0 });
    expect(scrollBarLook({ scrollbarWidth: 9, hideScrollbar: false })).toEqual({ width: 9, hide: false, inset: 5, corner: 0 });
    expect(scrollBarLook({ scrollbarWidth: 40 }).width).toBe(16);
    expect(document.documentElement.style.getPropertyValue('--tp-resize-inset')).toBe('5px');
  });

  it('keeps the values it has for those the platform does not give', () => {
    setPlatformScrollBar({ width: 15, inset: 0, hide: false });
    setPlatformScrollBar({ width: Number.NaN, hide: undefined });
    expect(platformScrollBar()).toEqual({ width: 15, inset: 0, insetPerScale: null, hide: false });
    setPlatformScrollBar(undefined);
    expect(platformScrollBar()).toEqual({ width: 15, inset: 0, insetPerScale: null, hide: false });
  });
});

describe('the resize band', () => {
  /** matchMedia's lists, so a test can say the resolution changed. */
  let lists: { query: string; listeners: Set<() => void> }[];
  beforeEach(() => {
    lists = [];
    vi.stubGlobal('matchMedia', (query: string) => {
      const list = { query, listeners: new Set<() => void>() };
      lists.push(list);
      return {
        addEventListener: (_: string, fn: () => void) => list.listeners.add(fn),
        removeEventListener: (_: string, fn: () => void) => list.listeners.delete(fn),
      };
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    Object.defineProperty(window, 'devicePixelRatio', { value: 1, configurable: true });
  });
  const scale = (dpr: number) => {
    Object.defineProperty(window, 'devicePixelRatio', { value: dpr, configurable: true });
    for (const list of [...lists]) for (const fn of [...list.listeners]) fn();
  };

  it('is the platform value where it does not grow with the scale', () => {
    setPlatformScrollBar({ width: 17, inset: 4, insetPerScale: null, hide: true });
    scale(2);
    expect(resizeInset()).toBe(4);
  });

  it('is none where the platform has none (macOS); the Settings panel keeps its bar 4 px off the edge', () => {
    setPlatformScrollBar({ width: 12, inset: 0, insetPerScale: null, hide: true });
    expect(MIN_EDGE_INSET_PX).toBe(4);
    expect(resizeInset()).toBe(0);
    expect(scrollBarLook({}).inset).toBe(0);
    expect(document.documentElement.style.getPropertyValue('--tp-resize-inset')).toBe('4px');
    expect(bandFollowsMaximized()).toBe(false);
  });

  it('is none while the window is maximized (nothing resizes it then)', () => {
    scale(1);
    // Windows: a band as wide as the least inset still follows the maximized state.
    setPlatformScrollBar({ width: 16, inset: 4, insetPerScale: null, hide: true });
    expect(bandFollowsMaximized()).toBe(true);
    setPlatformScrollBar({ width: 16, inset: 5, insetPerScale: 5, hide: true });
    expect(bandFollowsMaximized()).toBe(true);
    expect(setWindowMaximized(true)).toBe(true);
    expect(resizeInset()).toBe(0);
    expect(scrollBarLook({}).inset).toBe(0);
    expect(document.documentElement.style.getPropertyValue('--tp-resize-inset')).toBe('4px');
    expect(bandFollowsMaximized()).toBe(true);
    expect(setWindowMaximized(true)).toBe(false);
    expect(setWindowMaximized(false)).toBe(true);
    expect(resizeInset()).toBe(5);
    setPlatformScrollBar({ width: 15, inset: 0, insetPerScale: null, hide: false });
    expect(bandFollowsMaximized()).toBe(false);
  });

  it('follows the window to a screen of another scale (Linux), and says so', () => {
    scale(1);
    setPlatformScrollBar({ width: 16, inset: 5, insetPerScale: 5, hide: true });
    expect(resizeInset()).toBe(5);
    const changed = vi.fn();
    const stop = watchScale(changed);
    expect(lists[lists.length - 1].query).toBe('(resolution: 1dppx)');
    scale(2);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(resizeInset()).toBe(10);
    expect(scrollBarLook({}).inset).toBe(10);
    expect(document.documentElement.style.getPropertyValue('--tp-resize-inset')).toBe('10px');
    // Watched again at the new resolution: back to 1 is told too.
    expect(lists[lists.length - 1].query).toBe('(resolution: 2dppx)');
    scale(1);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(resizeInset()).toBe(5);
    stop();
    scale(2);
    expect(changed).toHaveBeenCalledTimes(2);
    setPlatformScrollBar({ width: 15, inset: 0, insetPerScale: null, hide: false });
  });
});

describe('the track\'s place', () => {
  const win = { width: 1000, height: 800 };

  it('keeps out of the window\'s resize band at the window\'s right and bottom edges', () => {
    expect(trackInsets({ right: 1000, bottom: 800 }, win, 5)).toEqual({ right: 5, bottom: 5, edgeRight: 0, edgeBottom: 0 });
    // A pane inside the window's 1 px frame.
    expect(trackInsets({ right: 999, bottom: 799 }, win, 5)).toEqual({ right: 4, bottom: 4, edgeRight: 0, edgeBottom: 0 });
  });

  it('runs to the window edge where no band takes the press, its thumb kept 4 px off it', () => {
    expect(trackInsets({ right: 1000, bottom: 800 }, win, 0)).toEqual({ right: 0, bottom: 0, edgeRight: 4, edgeBottom: 4 });
    expect(trackInsets({ right: 999, bottom: 800 }, win, 0)).toEqual({ right: 0, bottom: 0, edgeRight: 3, edgeBottom: 4 });
    // A band narrower than the least inset: the track keeps out of the band, the thumb the rest.
    expect(trackInsets({ right: 1000, bottom: 800 }, win, 3)).toEqual({ right: 3, bottom: 3, edgeRight: 1, edgeBottom: 1 });
  });

  it('is at its host\'s edges away from the window\'s, and where there is no band', () => {
    expect(trackInsets({ right: 600, bottom: 400 }, win, 5)).toEqual({ right: 0, bottom: 0, edgeRight: 0, edgeBottom: 0 });
  });
});

describe('the thumb', () => {
  it('is as tall as the share of the buffer shown, and as far down as the view', () => {
    expect(thumbGeometry(400, 25, 75, 75)).toEqual({ top: 300, height: 100 });
    expect(thumbGeometry(400, 25, 75, 0)).toEqual({ top: 0, height: 100 });
    expect(thumbGeometry(400, 25, 75, 37.5)!.top).toBe(150);
  });

  it('is never shorter than 20 px, nor taller than the track', () => {
    expect(thumbGeometry(400, 25, 100000, 0)!.height).toBe(20);
    expect(thumbGeometry(10, 25, 100000, 0)!.height).toBe(10);
  });

  it('is none with nothing to scroll (no scrollback, the alternate screen)', () => {
    expect(thumbGeometry(400, 25, 0, 0)).toBeNull();
    expect(thumbGeometry(0, 25, 75, 0)).toBeNull();
  });

  it('moves the view by the share of the buffer it is dragged, within it', () => {
    // A 100 px thumb in a 400 px track: 300 px of run for 75 lines.
    expect(lineForDrag(400, 100, 75, 75, -100)).toBe(50);
    expect(lineForDrag(400, 100, 75, 75, -1000)).toBe(0);
    expect(lineForDrag(400, 100, 75, 0, 1000)).toBe(75);
    expect(lineForDrag(400, 400, 75, 30, 50)).toBe(30);
  });
});

describe('when the thumb is wide and when it shows', () => {
  let changes: number;
  let state: ScrollBarState;
  beforeEach(() => {
    vi.useFakeTimers();
    changes = 0;
    state = new ScrollBarState(() => changes++);
  });
  afterEach(() => {
    state.dispose();
    vi.useRealTimers();
  });

  it('widens as the mouse comes over the track, and narrows half a second after it leaves', () => {
    state.enter();
    expect(state.wide).toBe(true);
    state.leave();
    vi.advanceTimersByTime(LEAVE_MS - 1);
    expect(state.wide).toBe(true);
    vi.advanceTimersByTime(1);
    expect(state.wide).toBe(false);
  });

  it('stays wide when the mouse comes back before then', () => {
    state.enter();
    state.leave();
    vi.advanceTimersByTime(LEAVE_MS - 100);
    state.enter();
    vi.advanceTimersByTime(LEAVE_MS);
    expect(state.wide).toBe(true);
  });

  it('stays wide through a drag the mouse leaves the track in, and narrows half a second after the drag', () => {
    state.enter();
    state.dragStart();
    state.leave();
    vi.advanceTimersByTime(LEAVE_MS * 4);
    expect(state.wide).toBe(true);
    state.dragEnd();
    vi.advanceTimersByTime(LEAVE_MS);
    expect(state.wide).toBe(false);
  });

  it('keeps no timer for a scroll while it does not hide', () => {
    const timers = vi.getTimerCount();
    state.scrolled();
    expect(vi.getTimerCount()).toBe(timers);
    expect(state.shown).toBe(true);
  });

  it('always shows unless it hides', () => {
    expect(state.shown).toBe(true);
    state.setHides(true);
    expect(state.shown).toBe(false);
    state.enter();
    expect(state.shown).toBe(true);
    state.leave();
    vi.advanceTimersByTime(LEAVE_MS);
    expect(state.shown).toBe(false);
  });

  it('hidden, shows while the view scrolls, until half a second after it stops', () => {
    state.setHides(true);
    const before = changes;
    state.scrolled();
    expect(state.shown).toBe(true);
    expect(changes).toBe(before + 1);
    vi.advanceTimersByTime(SCROLL_LINGER_MS - 100);
    state.scrolled();
    vi.advanceTimersByTime(SCROLL_LINGER_MS - 1);
    expect(state.shown).toBe(true);
    expect(state.wide).toBe(false);
    vi.advanceTimersByTime(1);
    expect(state.shown).toBe(false);
  });
});

/** A terminal as the scroll bar reads it: its element, rows, buffer and events. */
function fakeTerminal(rows: number, baseY: number) {
  const element = document.createElement('div');
  element.className = 'xterm';
  // xterm's viewport: the wheel scrolls it, and xterm follows with no onScroll.
  const viewport = document.createElement('div');
  viewport.className = 'xterm-viewport';
  element.appendChild(viewport);
  document.body.appendChild(element);
  const listeners: (() => void)[] = [];
  const scrolls: (() => void)[] = [];
  const onIn = (list: (() => void)[]) => (fn: () => void) => {
    list.push(fn);
    return { dispose: () => list.splice(list.indexOf(fn), 1) };
  };
  const on = onIn(listeners);
  const active = { baseY, viewportY: baseY };
  const terminal = {
    element,
    rows,
    buffer: { active, onBufferChange: on },
    onScroll: onIn(scrolls),
    onResize: on,
    onWriteParsed: on,
    scrollToLine: vi.fn((line: number) => { active.viewportY = line; }),
    scrollPages: vi.fn(),
  };
  return { terminal, active, listeners, scrolls };
}

function pointer(type: string, init: { clientY?: number; buttons?: number; button?: number; pointerId?: number } = {}): MouseEvent {
  const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientY: init.clientY ?? 0, buttons: init.buttons ?? 0, button: init.button ?? 0 });
  Object.defineProperty(e, 'pointerId', { value: init.pointerId ?? 1 });
  return e;
}

describe('a pane\'s scroll bar', () => {
  let bar: PaneScrollBar;
  let fake: ReturnType<typeof fakeTerminal>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    // A 400 px track: 25 rows shown of 100.
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('xterm') ? 400 : 0;
    });
    fake = fakeTerminal(25, 75);
    bar = new PaneScrollBar(fake.terminal as unknown as Terminal, { width: 12, hide: false, inset: 0, corner: 0 });
  });
  afterEach(() => {
    bar.dispose();
    fake.terminal.element.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  const thumb = () => bar.element.querySelector<HTMLElement>('.pane-scroll-bar-thumb')!;

  it('is a track the width wide over the terminal\'s right edge, its thumb where the view is', () => {
    expect(bar.element.parentElement).toBe(fake.terminal.element);
    expect(bar.element.style.width).toBe('12px');
    expect(thumb().style.top).toBe('300px');
    expect(thumb().style.height).toBe('100px');
    bar.apply({ width: 6, hide: false, inset: 0, corner: 0 });
    expect(bar.element.style.width).toBe('6px');
  });

  it('follows the view, drawn once a frame', () => {
    fake.active.viewportY = 0;
    for (const fn of [...fake.listeners]) fn();
    expect(thumb().style.top).toBe('300px');
    vi.advanceTimersByTime(0);
    expect(thumb().style.top).toBe('0px');
  });

  it('follows a wheel scroll, which scrolls xterm’s viewport and says nothing else', () => {
    fake.active.viewportY = 40;
    fake.terminal.element.querySelector('.xterm-viewport')!.dispatchEvent(new Event('scroll'));
    vi.advanceTimersByTime(0);
    expect(thumb().style.top).toBe(`${(300 * 40) / 75}px`);
  });

  it('drags the view with the thumb, and keeps the press from the terminal', () => {
    const terminalPress = vi.fn();
    fake.terminal.element.addEventListener('mousedown', terminalPress);
    const down = pointer('pointerdown', { clientY: 350, buttons: 1 });
    bar.element.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(true);
    const mouse = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    bar.element.dispatchEvent(mouse);
    expect(terminalPress).not.toHaveBeenCalled();
    expect(mouse.defaultPrevented).toBe(true);
    expect(bar.element.classList.contains('pane-scroll-bar-wide')).toBe(true);
    document.dispatchEvent(pointer('pointermove', { clientY: 250, buttons: 1 }));
    expect(fake.terminal.scrollToLine).toHaveBeenLastCalledWith(50);
    document.dispatchEvent(pointer('pointerup', { clientY: 250 }));
    document.dispatchEvent(pointer('pointermove', { clientY: 350, buttons: 1 }));
    expect(fake.terminal.scrollToLine).toHaveBeenCalledTimes(1);
  });

  it('lets go of the drag at a move with no button held (a release never seen), at a blur, a hidden page, a lost capture or a cancel', () => {
    const ends: [string, () => void][] = [
      ['a move with no button', () => document.dispatchEvent(pointer('pointermove', { clientY: 300, buttons: 0 }))],
      ['the window\'s blur', () => window.dispatchEvent(new Event('blur'))],
      ['the page hidden', () => document.dispatchEvent(new Event('visibilitychange'))],
      ['the capture lost', () => bar.element.dispatchEvent(pointer('lostpointercapture'))],
      ['a cancel', () => document.dispatchEvent(pointer('pointercancel'))],
    ];
    for (const [what, end] of ends) {
      fake.terminal.scrollToLine.mockClear();
      fake.active.viewportY = 75;
      bar.element.dispatchEvent(pointer('pointerdown', { clientY: 350, buttons: 1 }));
      end();
      expect(bar.element.classList.contains('pane-scroll-bar-dragging'), what).toBe(false);
      document.dispatchEvent(pointer('pointermove', { clientY: 200, buttons: 1 }));
      expect(fake.terminal.scrollToLine, what).not.toHaveBeenCalled();
    }
  });

  it('pages toward a press on the track beside the thumb', () => {
    bar.element.dispatchEvent(pointer('pointerdown', { clientY: 100, buttons: 1 }));
    expect(fake.terminal.scrollPages).toHaveBeenLastCalledWith(-1);
    fake.active.viewportY = 0;
    // A look that moves nothing draws at the next frame.
    bar.apply({ width: 12, hide: false, inset: 0, corner: 0 });
    vi.advanceTimersByTime(0);
    bar.element.dispatchEvent(pointer('pointerdown', { clientY: 300, buttons: 1 }));
    expect(fake.terminal.scrollPages).toHaveBeenLastCalledWith(1);
  });

  it('hidden, shows while the view moves and fades after', () => {
    bar.apply({ width: 12, hide: true, inset: 0, corner: 0 });
    expect(bar.element.classList.contains('pane-scroll-bar-shown')).toBe(false);
    fake.active.viewportY = 70;
    for (const fn of [...fake.listeners]) fn();
    vi.advanceTimersByTime(0);
    expect(bar.element.classList.contains('pane-scroll-bar-shown')).toBe(true);
    expect(bar.element.classList.contains('pane-scroll-bar-wide')).toBe(false);
    vi.advanceTimersByTime(SCROLL_LINGER_MS);
    expect(bar.element.classList.contains('pane-scroll-bar-shown')).toBe(false);
  });

  it('hidden, shows while output scrolls a full scrollback, the view at the same line', () => {
    bar.apply({ width: 12, hide: true, inset: 0, corner: 0 });
    expect(bar.element.classList.contains('pane-scroll-bar-shown')).toBe(false);
    // Once a line at the bottom: taken once, at the frame's draw.
    for (let i = 0; i < 100; i++) for (const fn of [...fake.scrolls]) fn();
    expect(bar.element.classList.contains('pane-scroll-bar-shown')).toBe(false);
    vi.advanceTimersByTime(0);
    expect(bar.element.classList.contains('pane-scroll-bar-shown')).toBe(true);
    vi.advanceTimersByTime(SCROLL_LINGER_MS);
    expect(bar.element.classList.contains('pane-scroll-bar-shown')).toBe(false);
  });

  it('draws on output without measuring the layout again; measures when its host resizes', () => {
    const measured = vi.spyOn(fake.terminal.element, 'getBoundingClientRect');
    fake.active.viewportY = 0;
    for (const fn of [...fake.listeners]) fn();
    vi.advanceTimersByTime(0);
    expect(thumb().style.top).toBe('0px');
    expect(measured).not.toHaveBeenCalled();
    window.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(0);
    expect(measured).toHaveBeenCalledTimes(1);
  });

  it('takes no mouse with nothing to scroll, and a press there goes to the terminal', () => {
    expect(bar.element.classList.contains('pane-scroll-bar-idle')).toBe(false);
    fake.active.baseY = 0;
    fake.active.viewportY = 0;
    for (const fn of [...fake.listeners]) fn();
    vi.advanceTimersByTime(0);
    expect(bar.element.classList.contains('pane-scroll-bar-idle')).toBe(true);
    const down = pointer('pointerdown', { clientY: 100, buttons: 1 });
    bar.element.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);
    expect(fake.terminal.scrollPages).not.toHaveBeenCalled();
  });

  it('measures its place on a settings change only when its width or band changed', () => {
    const measured = vi.spyOn(fake.terminal.element, 'getBoundingClientRect');
    bar.apply({ width: 12, hide: true, inset: 0, corner: 0 });
    vi.advanceTimersByTime(0);
    expect(measured).not.toHaveBeenCalled();
    bar.apply({ width: 12, hide: true, inset: 5, corner: 0 });
    expect(measured).toHaveBeenCalledTimes(1);
    bar.apply({ width: 8, hide: true, inset: 5, corner: 0 });
    expect(measured).toHaveBeenCalledTimes(2);
  });

  it('runs its track to the window edge where no band is, the thumb drawn 4 px off it', () => {
    vi.spyOn(fake.terminal.element, 'getBoundingClientRect').mockReturnValue(
      { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight, width: window.innerWidth, height: window.innerHeight } as DOMRect,
    );
    window.dispatchEvent(new Event('resize'));
    vi.advanceTimersByTime(0);
    expect(bar.element.style.right).toBe('0px');
    expect(bar.element.style.width).toBe('16px');
    expect(bar.element.style.getPropertyValue('--pane-scroll-bar-edge')).toBe('4px');
    // The thumb runs 4 px short of the window's bottom too: 396 of the track's 400 px.
    const height = (396 * 25) / 100;
    expect(thumb().style.top).toBe(`${396 - height}px`);
    bar.apply({ width: 12, hide: false, inset: 5, corner: 0 });
    expect(bar.element.style.right).toBe('5px');
    expect(bar.element.style.width).toBe('12px');
    expect(bar.element.style.getPropertyValue('--pane-scroll-bar-edge')).toBe('0px');
  });

  it('goes with its listeners when disposed', () => {
    bar.dispose();
    expect(bar.element.isConnected).toBe(false);
    expect(fake.listeners).toHaveLength(0);
    expect(fake.scrolls).toHaveLength(0);
  });
});

describe('a pane\'s scroll bar over a clipped screen (Maximize Focused Pane)', () => {
  it('stays at the right edge of the pane\'s box, its track the box\'s height, not the screen\'s', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => setTimeout(() => fn(0), 0));
    vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
    // The screen laid out whole, 900 x 700, in a box 300 x 100 that shows its lower left.
    const size = (el: HTMLElement, xterm: number, box: number) => (el.classList.contains('xterm') ? xterm : el.classList.contains('screen-clipped') ? box : 0);
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (this: HTMLElement) { return size(this, 700, 100); });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return size(this, 700, 100); });
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return size(this, 900, 300); });
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return size(this, 900, 300); });
    const fake = fakeTerminal(25, 75);
    const box = document.createElement('div');
    box.className = 'term-segment active screen-clipped';
    document.body.appendChild(box);
    box.appendChild(fake.terminal.element);
    const bar = new PaneScrollBar(fake.terminal as unknown as Terminal, { width: 12, hide: false, inset: 0, corner: 0 });
    try {
      vi.advanceTimersByTime(20);
      // 600 px of the screen are clipped off at the right, and 600 at the top.
      expect(bar.element.style.right).toBe('600px');
      expect(bar.element.style.top).toBe('600px');
      const thumb = bar.element.querySelector<HTMLElement>('.pane-scroll-bar-thumb')!;
      expect(parseFloat(thumb.style.top) + parseFloat(thumb.style.height)).toBeLessThanOrEqual(100);
      // Output moved the screen to show its lowest text (terminal-screen.ts): the track follows at once.
      clipOffset.x = 100;
      clipOffset.y = 200;
      for (const fn of fake.listeners) fn();
      vi.advanceTimersByTime(20);
      expect(bar.element.style.right).toBe('500px');
      expect(bar.element.style.top).toBe('400px');
    } finally {
      clipOffset.x = 0;
      clipOffset.y = 0;
      bar.dispose();
      box.remove();
      vi.restoreAllMocks();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});
