/**
 * Splitting a pane by pulling from its edge (src/edge-split.ts): which edge
 * the mouse is near, the dwell before the handle shows, the handle's coming
 * and going, and the pull that makes the split, or is canceled.
 */
import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  APPEAR_MS, DISAPPEAR_MS, DWELL_MS, EdgeDwell, edgeAt, gapEdgeAt, edgeBox, edgeDirection, NEAR_PX, newPaneFirst, PULL_START_PX, pulledShare, wireEdgePull,
} from '../src/edge-split';
import type { Edge } from '../src/edge-split';

const RECT = { left: 100, top: 50, right: 500, bottom: 350 };

describe('the edge the mouse is near', () => {
  it('is the edge within 6 px inside the pane', () => {
    expect(NEAR_PX).toBe(6);
    expect(edgeAt(RECT, 100, 200)).toBe('left');
    expect(edgeAt(RECT, 105, 200)).toBe('left');
    expect(edgeAt(RECT, 106, 200)).toBeNull();
    expect(edgeAt(RECT, 499, 200)).toBe('right');
    expect(edgeAt(RECT, 494, 200)).toBe('right');
    expect(edgeAt(RECT, 493, 200)).toBeNull();
    expect(edgeAt(RECT, 300, 50)).toBe('top');
    expect(edgeAt(RECT, 300, 55)).toBe('top');
    expect(edgeAt(RECT, 300, 56)).toBeNull();
    expect(edgeAt(RECT, 300, 349)).toBe('bottom');
    expect(edgeAt(RECT, 300, 344)).toBe('bottom');
    expect(edgeAt(RECT, 300, 343)).toBeNull();
  });

  it('beyond a handle, between it and the pane\'s edge: over the bar above the top one, over the scroll bar right of the right one', () => {
    // The pane, its bar 20 px high, its scroll bar 10 px wide.
    const box = { left: 100, top: 70, right: 490, bottom: 350 };
    expect(gapEdgeAt(RECT, box, 300, 50)).toBe('top');
    expect(gapEdgeAt(RECT, box, 300, 69)).toBe('top');
    expect(gapEdgeAt(RECT, box, 300, 70)).toBeNull();
    expect(gapEdgeAt(RECT, box, 495, 200)).toBe('right');
    expect(gapEdgeAt(RECT, box, 490, 200)).toBe('right');
    expect(gapEdgeAt(RECT, box, 489, 200)).toBeNull();
    // Outside the pane: none.
    expect(gapEdgeAt(RECT, box, 300, 49)).toBeNull();
    expect(gapEdgeAt(RECT, box, 500, 200)).toBeNull();
    // With no bar and no scroll bar there is no gap.
    expect(gapEdgeAt(RECT, RECT, 300, 50)).toBeNull();
    expect(gapEdgeAt(RECT, RECT, 499, 200)).toBeNull();
  });

  it('is none outside the pane', () => {
    expect(edgeAt(RECT, 99, 200)).toBeNull();
    expect(edgeAt(RECT, 500, 200)).toBeNull();
    expect(edgeAt(RECT, 300, 49)).toBeNull();
    expect(edgeAt(RECT, 300, 350)).toBeNull();
  });

  it('is the nearer of two in a corner, the side one on a tie', () => {
    expect(edgeAt(RECT, 101, 55)).toBe('left');
    expect(edgeAt(RECT, 105, 51)).toBe('top');
    expect(edgeAt(RECT, 103, 53)).toBe('left');
    expect(edgeAt(RECT, 496, 346)).toBe('right');
    expect(edgeAt(RECT, 494, 348)).toBe('bottom');
  });

  it('is the nearest in a pane too small to have a middle, and none in an empty one', () => {
    expect(edgeAt({ left: 0, top: 0, right: 12, bottom: 12 }, 6, 6)).toBe('right');
    expect(edgeAt({ left: 0, top: 0, right: 12, bottom: 12 }, 4, 6)).toBe('left');
    expect(edgeAt({ left: 0, top: 0, right: 0, bottom: 0 }, 0, 0)).toBeNull();
  });
});

describe('what a pull from an edge makes', () => {
  it('a vertical splitter from a side edge, a horizontal one from the top or bottom', () => {
    expect(edgeDirection('left')).toBe('vertical');
    expect(edgeDirection('right')).toBe('vertical');
    expect(edgeDirection('top')).toBe('horizontal');
    expect(edgeDirection('bottom')).toBe('horizontal');
  });

  it('the new pane on the edge\'s side, like a drawer', () => {
    expect(newPaneFirst('left')).toBe(true);
    expect(newPaneFirst('top')).toBe(true);
    expect(newPaneFirst('right')).toBe(false);
    expect(newPaneFirst('bottom')).toBe(false);
  });

  it('a new pane as big as the pull, as a share of the pane', () => {
    expect(pulledShare('right', RECT, 400, 0)).toBeCloseTo(0.25);
    expect(pulledShare('left', RECT, 200, 0)).toBeCloseTo(0.25);
    expect(pulledShare('bottom', RECT, 0, 200)).toBeCloseTo(0.5);
    expect(pulledShare('top', RECT, 0, 110)).toBeCloseTo(0.2);
  });

  it('no more than the whole pane, nor less than none', () => {
    expect(pulledShare('right', RECT, 50, 0)).toBe(1);
    expect(pulledShare('right', RECT, 600, 0)).toBe(0);
    expect(pulledShare('top', RECT, 0, 0)).toBe(0);
  });
});

describe('the dwell before the handle shows', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const dwell = () => {
    const shown: (Edge | null)[] = [];
    const d = new EdgeDwell((edge) => shown.push(edge), () => shown.push(null));
    return { d, shown };
  };

  it('shows the handle after a quarter of a second near the same edge', () => {
    expect(DWELL_MS).toBe(250);
    const { d, shown } = dwell();
    d.at('right');
    vi.advanceTimersByTime(125);
    d.at('right');
    vi.advanceTimersByTime(124);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(shown).toEqual(['right']);
    expect(d.shown).toBe('right');
    d.at('right');
    vi.advanceTimersByTime(DWELL_MS * 2);
    expect(shown).toEqual(['right']);
  });

  it('starts again when the mouse moves to another edge', () => {
    const { d, shown } = dwell();
    d.at('right');
    vi.advanceTimersByTime(200);
    d.at('bottom');
    vi.advanceTimersByTime(200);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(50);
    expect(shown).toEqual(['bottom']);
    d.at('left');
    expect(shown).toEqual(['bottom', null]);
    vi.advanceTimersByTime(DWELL_MS);
    expect(shown).toEqual(['bottom', null, 'left']);
  });

  it('shows nothing when the mouse leaves first, and hides the handle when it leaves after', () => {
    const { d, shown } = dwell();
    d.at('top');
    vi.advanceTimersByTime(DWELL_MS - 1);
    d.at(null);
    vi.advanceTimersByTime(DWELL_MS);
    expect(shown).toEqual([]);
    d.at('top');
    vi.advanceTimersByTime(DWELL_MS);
    d.at(null);
    expect(shown).toEqual(['top', null]);
    expect(d.shown).toBeNull();
    d.at(null);
    expect(shown).toEqual(['top', null]);
  });

  it('cancel ends a dwell and hides a shown handle', () => {
    const { d, shown } = dwell();
    d.at('left');
    d.cancel();
    vi.advanceTimersByTime(DWELL_MS);
    expect(shown).toEqual([]);
    d.at('left');
    vi.advanceTimersByTime(DWELL_MS);
    d.cancel();
    expect(shown).toEqual(['left', null]);
  });
});

describe('a pane\'s edge handle and its pull', () => {
  let container: HTMLElement;
  /** The pane's terminal: the surface the mouse is over by default. */
  let surface: HTMLElement;
  let viewport: HTMLElement;
  let listening: AbortController;
  let pulls: [Edge, number][];
  let minShare: number;
  let page: (x: number, y: number) => boolean;
  let focus: Mock<() => void>;
  /** What is under the handle (document.elementsFromPoint, which jsdom lacks). */
  let under: Element;
  /** The pane's IntersectionObserver's callback: whether the pane is in sight. */
  let sightings: ((entries: { isIntersecting: boolean }[]) => void) | null;

  const move = (x: number, y: number, target: EventTarget = surface, init: MouseEventInit = {}) =>
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, buttons: 0, ...init }));
  const handle = () => container.querySelector<HTMLElement>('.edge-pull');
  const preview = () => container.querySelector<HTMLElement>('.edge-pull-preview');
  const press = (el: Element, x: number, y: number, init: MouseEventInit = {}) => {
    const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button: 0, buttons: 1, ...init });
    el.dispatchEvent(e);
    return e;
  };
  const drag = (x: number, y: number, buttons = 1) => document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, buttons }));
  const release = (x: number, y: number) => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
  /** The handle, shown after the dwell at (x, y). */
  const showAt = (x: number, y: number): HTMLElement => {
    move(x, y);
    vi.advanceTimersByTime(DWELL_MS);
    const h = handle();
    expect(h?.classList.contains('edge-pull-shown')).toBe(true);
    return h!;
  };
  /** The presses that reached the pane's terminal. */
  const pressesOnSurface = () => {
    const got: MouseEvent[] = [];
    surface.addEventListener('mousedown', (e) => got.push(e));
    return got;
  };
  const rect = (r: { left: number; top: number; right: number; bottom: number }) =>
    () => ({ ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON: () => ({}) }) as DOMRect;

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    container.getBoundingClientRect = rect(RECT);
    container.getClientRects = () => [container.getBoundingClientRect()] as unknown as DOMRectList;
    surface = document.createElement('div');
    surface.className = 'xterm';
    viewport = document.createElement('div');
    viewport.className = 'xterm-viewport';
    surface.appendChild(viewport);
    container.appendChild(surface);
    document.body.appendChild(container);
    under = surface;
    (document as { elementsFromPoint?: unknown }).elementsFromPoint = () => [handle(), under].filter((el) => el && el.isConnected);
    listening = new AbortController();
    pulls = [];
    minShare = 0.05;
    page = () => false;
    focus = vi.fn();
    sightings = null;
    vi.stubGlobal('IntersectionObserver', class {
      constructor(cb: (entries: { isIntersecting: boolean }[]) => void) { sightings = cb; }
      observe(): void {}
      disconnect(): void {}
    });
    wireEdgePull(container, {
      minShare: () => minShare, pull: (edge, share) => pulls.push([edge, share]), pageAt: (x, y) => page(x, y), focus, signal: listening.signal,
    });
  });
  afterEach(() => {
    listening.abort();
    container.remove();
    delete (document as { elementsFromPoint?: unknown }).elementsFromPoint;
    document.body.style.cursor = '';
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe('showing', () => {
    it('is not in the page until the mouse has stayed near an edge for half a second', () => {
      move(496, 200);
      vi.advanceTimersByTime(DWELL_MS - 1);
      expect(handle()).toBeNull();
      vi.advanceTimersByTime(1);
      const h = handle()!;
      expect(h.classList.contains('right')).toBe(true);
      expect(h.classList.contains('vertical')).toBe(true);
    });

    it('fades in, then out when the mouse moves off, and leaves the page once faded', () => {
      expect([APPEAR_MS, DISAPPEAR_MS]).toEqual([250, 125]);
      const h = showAt(300, 346);
      expect(h.classList.contains('bottom')).toBe(true);
      expect(h.classList.contains('horizontal')).toBe(true);
      move(300, 200);
      expect(h.classList.contains('edge-pull-shown')).toBe(false);
      expect(h.isConnected).toBe(true);
      vi.advanceTimersByTime(DISAPPEAR_MS);
      expect(h.isConnected).toBe(false);
    });

    it('goes when the mouse leaves the pane (onto a divider, or out of the window)', () => {
      const h = showAt(102, 200);
      container.dispatchEvent(new MouseEvent('mouseleave'));
      expect(h.classList.contains('edge-pull-shown')).toBe(false);
      vi.advanceTimersByTime(DISAPPEAR_MS);
      expect(handle()).toBeNull();
    });

    it('comes back when the mouse returns while it fades, after a new dwell', () => {
      showAt(102, 200);
      move(300, 200);
      move(102, 200);
      vi.advanceTimersByTime(DWELL_MS);
      expect(container.querySelectorAll('.edge-pull')).toHaveLength(1);
      expect(handle()!.classList.contains('edge-pull-shown')).toBe(true);
    });

    it('shows over the pane\'s bar too', () => {
      const bar = document.createElement('div');
      bar.className = 'pane-header';
      container.prepend(bar);
      move(300, 52, bar);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()?.classList.contains('top')).toBe(true);
      move(300, 200);
      // And over the terminal's segment below its last whole row.
      const segment = document.createElement('div');
      segment.className = 'term-segment active';
      container.appendChild(segment);
      move(300, 348, segment);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()?.classList.contains('bottom')).toBe(true);
    });

    it('does not come while a button is held (a selection being dragged)', () => {
      move(496, 200, surface, { buttons: 1 });
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).toBeNull();
    });

    it('does not come over the pane\'s controls, dialogs or bars, or over content from a program', () => {
      const overlays: [string, string][] = [
        ['button', 'termpaper-content-button termpaper-kill-toggle'],
        ['div', 'consent-bar'],
        ['div', 'shell-picker'],
        ['div', 'input-progress'],
        ['div', 'termpaper-content-item'],
        ['input', ''],
      ];
      for (const [tag, className] of overlays) {
        const el = document.createElement(tag);
        el.className = className;
        // Inside the terminal's element or over it: neither counts.
        (className.startsWith('termpaper-content') ? surface : container).appendChild(el);
        move(496, 200, el);
        vi.advanceTimersByTime(DWELL_MS);
        expect(handle(), `${tag}.${className}`).toBeNull();
        move(300, 200);
        el.remove();
      }
      const inItem = document.createElement('div');
      inItem.setAttribute('data-termpaper-shield', '');
      const item = document.createElement('div');
      item.className = 'termpaper-content-item';
      item.appendChild(inItem);
      surface.appendChild(item);
      move(496, 200, inItem);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle(), 'the shield of content without the keyboard').toBeNull();
    });

    it('does not come where a program\'s page takes the mouse, and goes when the mouse moves along it onto one', () => {
      page = (_x, y) => y < 100;
      move(496, 80);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).toBeNull();
      const h = showAt(496, 200);
      move(496, 90, h);
      expect(h.classList.contains('edge-pull-shown')).toBe(false);
    });

    it('does not come with Shift held, and goes when Shift is pressed', () => {
      move(496, 200, surface, { shiftKey: true });
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).toBeNull();
      const h = showAt(496, 200);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
      expect(h.classList.contains('edge-pull-shown')).toBe(false);
    });

    it('measures the right edge from the scroll bar\'s inner edge, the handle drawn there, at half its opacity over the scroll bar', () => {
      // A 7 px scroll bar at the pane's right edge (scroll-bar.ts).
      const bar = document.createElement('div');
      bar.className = 'pane-scroll-bar';
      bar.getBoundingClientRect = rect({ ...RECT, left: 493 });
      bar.getClientRects = () => [bar.getBoundingClientRect()] as unknown as DOMRectList;
      surface.appendChild(bar);
      expect(edgeBox(container)).toEqual({ ...RECT, right: 493 });
      // Over the scroll bar, beyond the handle: it shows, at half its opacity.
      const dim = showAt(496, 200);
      expect(dim.classList.contains('right')).toBe(true);
      expect(dim.style.right).toBe('7px');
      expect(dim.classList.contains('edge-pull-dim')).toBe(true);
      // Over the handle's own place (its zone, inside the scroll bar's inner edge): its own opacity.
      move(490, 200);
      expect(dim.classList.contains('edge-pull-dim')).toBe(false);
      // Back over the scroll bar, past the handle: still seen, at half again.
      move(493, 200);
      expect(dim.classList.contains('edge-pull-shown')).toBe(true);
      expect(dim.classList.contains('edge-pull-dim')).toBe(true);
      // Inside the pane beyond the zone: gone, as before.
      move(486, 200);
      expect(dim.classList.contains('edge-pull-shown')).toBe(false);
      // The pull is still measured from the pane's edge.
      const again = showAt(490, 200);
      press(again, 490, 200);
      drag(400, 200);
      release(400, 200);
      expect(pulls).toEqual([['right', 0.25]]);
    });

    it('puts the top handle just below the pane\'s bar, at half its opacity over the bar, and at the pane\'s top with no bar', () => {
      // A 20 px bar at the pane's top (pane-header.ts).
      const header = document.createElement('div');
      header.className = 'pane-header';
      header.getBoundingClientRect = rect({ ...RECT, bottom: RECT.top + 20 });
      header.getClientRects = () => [header.getBoundingClientRect()] as unknown as DOMRectList;
      container.prepend(header);
      expect(edgeBox(container)).toEqual({ ...RECT, top: RECT.top + 20 });
      const h = showAt(300, RECT.top + 22);
      expect(h.classList.contains('top')).toBe(true);
      expect(h.style.top).toBe('20px');
      expect(h.classList.contains('edge-pull-dim')).toBe(false);
      move(300, RECT.top + 10, header);
      expect(h.classList.contains('edge-pull-shown')).toBe(true);
      expect(h.classList.contains('edge-pull-dim')).toBe(true);
      header.remove();
      move(300, 250);
      vi.advanceTimersByTime(DWELL_MS);
      const top = showAt(300, RECT.top + 2);
      expect(top.style.top).toBe('');
    });

    it('does not come on an edge too small to split that way (the new pane and the pane under the least share)', () => {
      minShare = 0.6;
      move(496, 200);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).toBeNull();
    });

    it('does not come back by itself in a pane hidden during the dwell (its tab switched)', () => {
      move(496, 200);
      container.getClientRects = () => [] as unknown as DOMRectList;
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).toBeNull();
      container.getClientRects = () => [container.getBoundingClientRect()] as unknown as DOMRectList;
      move(495, 200);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).not.toBeNull();
    });

    it('a click near the edge before the handle shows is the pane\'s, and stops the dwell', () => {
      move(496, 200);
      vi.advanceTimersByTime(DWELL_MS - 100);
      press(surface, 496, 200);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).toBeNull();
    });

    it('goes at a wheel turn over it', () => {
      const h = showAt(496, 200);
      h.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 100 }));
      expect(h.classList.contains('edge-pull-shown')).toBe(false);
    });
  });

  describe('a press on it', () => {
    it('is held from the pane while it may become a pull', () => {
      const h = showAt(498, 200);
      const heard = vi.fn();
      container.addEventListener('mousedown', heard);
      const e = press(h, 498, 200);
      expect(e.defaultPrevented).toBe(true);
      expect(heard).not.toHaveBeenCalled();
    });

    it('released without moving is a click, handed on to the terminal under it, with its place and modifiers', () => {
      const got = pressesOnSurface();
      const h = showAt(498, 200);
      press(h, 498, 200, { detail: 2 });
      expect(got).toHaveLength(0);
      release(498, 200);
      expect(got).toHaveLength(1);
      expect(got[0]).toMatchObject({ clientX: 498, clientY: 200, button: 0, detail: 2, shiftKey: false });
      expect(pulls).toEqual([]);
      expect(handle()).toBeNull();
    });

    it('moved less than 4 px inward and released, is still a click', () => {
      expect(PULL_START_PX).toBe(4);
      const got = pressesOnSurface();
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(495, 200);
      expect(preview()).toBeNull();
      release(495, 200);
      expect(got).toHaveLength(1);
      expect(pulls).toEqual([]);
    });

    it('moved 4 px along the edge first, is the terminal\'s (a selection), from where it was pressed', () => {
      const got = pressesOnSurface();
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(498, 204);
      expect(got).toHaveLength(1);
      expect(got[0]).toMatchObject({ clientX: 498, clientY: 200 });
      expect(handle()).toBeNull();
      drag(400, 220);
      release(400, 220);
      expect(preview()).toBeNull();
      expect(pulls).toEqual([]);
    });

    it('with Shift, Ctrl or Alt, or another button, is the pane\'s at once', () => {
      for (const init of [{ shiftKey: true }, { ctrlKey: true }, { altKey: true }, { button: 2, buttons: 2 }] as MouseEventInit[]) {
        const got = pressesOnSurface();
        const h = showAt(498, 200);
        press(h, 498, 200, init);
        expect(got, JSON.stringify(init)).toHaveLength(1);
        expect(got[0]).toMatchObject(init);
        expect(handle()).toBeNull();
        drag(400, 200, init.buttons ?? 1);
        release(400, 200);
        expect(pulls).toEqual([]);
        move(300, 200);
      }
    });

    it('over something that is not the pane\'s surface by then (a page came under it), is handed on', () => {
      const h = showAt(498, 200);
      page = () => true;
      press(h, 498, 200);
      expect(handle()).toBeNull();
    });
  });

  describe('checked again', () => {
    it('at the end of the dwell: no handle when the mouse went into a frame meanwhile', () => {
      move(496, 200);
      const item = document.createElement('div');
      item.className = 'termpaper-content-item';
      const frame = document.createElement('iframe');
      item.appendChild(frame);
      surface.appendChild(item);
      // The frame takes the moves: the pane's document sees the mouse enter it, and nothing after.
      frame.dispatchEvent(new MouseEvent('mouseover', { bubbles: true, clientX: 494, clientY: 200 }));
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).toBeNull();
    });

    it('at the end of the dwell: no handle when content came under the resting mouse', () => {
      move(496, 200);
      const item = document.createElement('div');
      item.className = 'termpaper-content-item';
      surface.appendChild(item);
      under = item;
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()).toBeNull();
    });

    it('at the end of the dwell: no handle when a page came under it, Shift went down, or the pane went out of sight', () => {
      move(496, 200);
      page = () => true;
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle(), 'a page').toBeNull();
      page = () => false;
      move(495, 200);
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift', shiftKey: true }));
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle(), 'Shift').toBeNull();
      window.dispatchEvent(new KeyboardEvent('keyup', { key: 'Shift' }));
      move(494, 200);
      container.getClientRects = () => [] as unknown as DOMRectList;
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle(), 'hidden').toBeNull();
      container.getClientRects = () => [container.getBoundingClientRect()] as unknown as DOMRectList;
      move(497, 200);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle(), 'all clear again').not.toBeNull();
    });

    it('at every move over the shown handle: it goes when what is under it is not the pane\'s surface', () => {
      const h = showAt(496, 200);
      const overlay = document.createElement('div');
      surface.appendChild(overlay);
      under = overlay;
      move(496, 210, h);
      expect(h.classList.contains('edge-pull-shown')).toBe(false);
    });
  });

  describe('out of sight', () => {
    const cases: [string, () => void][] = [
      ['the window losing the focus', () => window.dispatchEvent(new Event('blur'))],
      ['the page hidden', () => document.dispatchEvent(new Event('visibilitychange'))],
      ['the pane hidden (its tab switched)', () => sightings!([{ isIntersecting: false }])],
    ];
    for (const [what, hideIt] of cases) {
      it(`goes at ${what}, and comes back only after a new dwell`, () => {
        const h = showAt(496, 200);
        hideIt();
        expect(h.classList.contains('edge-pull-shown')).toBe(false);
        vi.advanceTimersByTime(DISAPPEAR_MS);
        expect(handle()).toBeNull();
        move(496, 200);
        expect(handle()).toBeNull();
        vi.advanceTimersByTime(DWELL_MS);
        expect(handle()).not.toBeNull();
      });
    }
  });

  describe('the surface', () => {
    it('still shows in a pane inside an element with a role or a tab stop (a tab panel)', () => {
      const panel = document.createElement('div');
      panel.setAttribute('role', 'tabpanel');
      panel.tabIndex = 0;
      document.body.appendChild(panel);
      panel.appendChild(container);
      showAt(496, 200);
      panel.remove();
    });

    it('is only the elements named: an overlay put in the terminal, its segment or the pane bar gets no handle', () => {
      const segment = document.createElement('div');
      segment.className = 'term-segment';
      const bar = document.createElement('div');
      bar.className = 'pane-header';
      container.append(segment, bar);
      for (const parent of [surface, segment, bar]) {
        const overlay = document.createElement('div');
        overlay.className = 'some-new-overlay';
        parent.appendChild(overlay);
        move(496, 200, overlay);
        vi.advanceTimersByTime(DWELL_MS);
        expect(handle(), parent.className).toBeNull();
        overlay.remove();
      }
      const title = document.createElement('span');
      title.className = 'pane-header-title';
      bar.appendChild(title);
      move(300, 52, title);
      vi.advanceTimersByTime(DWELL_MS);
      expect(handle()?.classList.contains('top')).toBe(true);
    });
  });

  describe('the terminal under the shown handle', () => {
    it('follows the mouse over the handle (its links, a program\'s any-motion reports): the moves are replayed to it', () => {
      const moves: MouseEvent[] = [];
      surface.addEventListener('mousemove', (e) => moves.push(e));
      const h = showAt(496, 200);
      moves.length = 0;
      move(497, 230, h);
      expect(moves).toHaveLength(1);
      expect(moves[0]).toMatchObject({ clientX: 497, clientY: 230, buttons: 0 });
      expect(h.classList.contains('edge-pull-shown')).toBe(true);
    });

    it('is not left when the mouse goes onto the handle (its hovered link stays), and is left when the mouse leaves the handle for elsewhere', () => {
      const left = vi.fn();
      surface.addEventListener('mouseleave', left);
      const h = showAt(496, 200);
      surface.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: h }));
      expect(left).not.toHaveBeenCalled();
      // Back onto the terminal: nothing to tell it.
      h.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: viewport }));
      expect(left).not.toHaveBeenCalled();
      surface.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: h }));
      // Out of the pane (onto a divider): the terminal is told it was left.
      const divider = document.createElement('div');
      document.body.appendChild(divider);
      h.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: divider }));
      expect(left).toHaveBeenCalledTimes(1);
      divider.remove();
    });

    it('gets a click on the handle as a click: its press, release and click, in order, and the release only once', () => {
      const seen: string[] = [];
      for (const type of ['mousedown', 'mouseup', 'click']) surface.addEventListener(type, (e) => seen.push(e.type));
      const heard = vi.fn();
      container.addEventListener('mouseup', heard);
      const h = showAt(498, 200);
      press(h, 498, 200);
      const up = new MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: 498, clientY: 200, button: 0 });
      h.dispatchEvent(up);
      expect(seen).toEqual(['mousedown', 'mouseup', 'click']);
      expect(heard).toHaveBeenCalledTimes(1);
      expect(heard.mock.calls[0]![0].target).toBe(surface);
      expect(handle()).toBeNull();
    });

    it('is never sent a pointer event: a page is given the keyboard only by a real press (RFC 11.3)', () => {
      const pointer = vi.fn();
      for (const type of ['pointerdown', 'pointerup', 'pointermove']) {
        surface.addEventListener(type, pointer);
        container.addEventListener(type, pointer);
      }
      // A click, a selection, a press with Shift, and moves over the handle: all handed on.
      let h = showAt(498, 200);
      move(497, 210, h);
      press(h, 497, 210);
      release(497, 210);
      h = showAt(498, 200);
      press(h, 498, 200);
      drag(498, 210);
      release(498, 240);
      h = showAt(498, 200);
      press(h, 498, 200, { shiftKey: true });
      release(498, 200);
      expect(pointer).not.toHaveBeenCalled();
    });
  });

  describe('another button', () => {
    it('during a pull cancels it, goes nowhere itself, and its release commits nothing', () => {
      const heard = vi.fn();
      container.addEventListener('mousedown', heard);
      const h = showAt(498, 200);
      press(h, 498, 200);
      heard.mockClear();
      drag(400, 200);
      const right = new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 400, clientY: 200, button: 2, buttons: 3 });
      surface.dispatchEvent(right);
      expect(right.defaultPrevented).toBe(true);
      expect(heard).not.toHaveBeenCalled();
      expect(preview()).toBeNull();
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 400, clientY: 200, button: 2 }));
      release(400, 200);
      expect(pulls).toEqual([]);
    });

    it('before the pull starts cancels the press, and the left press is not handed on', () => {
      const got = pressesOnSurface();
      const h = showAt(498, 200);
      press(h, 498, 200);
      surface.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 498, clientY: 200, button: 1, buttons: 5 }));
      release(498, 200);
      expect(got).toHaveLength(0);
      expect(pulls).toEqual([]);
    });

    it('released alone (its press lost) during a pull commits nothing, and the left release still does', () => {
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(400, 200);
      document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 400, clientY: 200, button: 2 }));
      expect(pulls).toEqual([]);
      expect(preview()).not.toBeNull();
      release(400, 200);
      expect(pulls).toEqual([['right', 0.25]]);
    });

    it('lets no right click through to the pane over a press or a pull', () => {
      const menu = vi.fn();
      container.addEventListener('contextmenu', menu);
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(400, 200);
      const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 400, clientY: 200, button: 2 });
      surface.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
      expect(menu).not.toHaveBeenCalled();
      release(400, 200);
    });
  });

  describe('the pull', () => {
    it('pulled and released, splits the pane on the edge\'s side, as big as the pull', () => {
      const got = pressesOnSurface();
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(494, 205);
      expect(document.body.style.cursor).toBe('col-resize');
      expect(document.body.classList.contains('termpaper-dragging')).toBe(true);
      drag(450, 210);
      drag(400, 220);
      const p = preview()!;
      expect(p.classList.contains('right')).toBe(true);
      expect(p.style.width).toBe('100px');
      container.dispatchEvent(new MouseEvent('mouseleave'));
      expect(preview()).not.toBeNull();
      release(400, 220);
      expect(pulls).toEqual([['right', 0.25]]);
      expect(got).toHaveLength(0);
      expect(preview()).toBeNull();
      expect(handle()).toBeNull();
      expect(document.body.style.cursor).toBe('');
      expect(document.body.classList.contains('termpaper-dragging')).toBe(false);
    });

    it('is released by the pointer\'s release too (before its capture is let go), once', () => {
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(400, 200);
      document.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, clientX: 400, clientY: 200 }));
      h.dispatchEvent(new Event('lostpointercapture'));
      release(400, 200);
      expect(pulls).toEqual([['right', 0.25]]);
    });

    it('from the top, makes the new pane above, sized from the top', () => {
      const h = showAt(300, 52);
      press(h, 300, 52);
      drag(300, 60);
      expect(document.body.style.cursor).toBe('row-resize');
      drag(300, 110);
      expect(preview()!.style.height).toBe('60px');
      release(300, 110);
      expect(pulls).toEqual([['top', 0.2]]);
    });

    it('keeps the pane it splits at least the least share', () => {
      minShare = 0.1;
      const h = showAt(102, 200);
      press(h, 102, 200);
      drag(499, 200);
      expect(preview()!.style.width).toBe('360px');
      release(499, 200);
      expect(pulls).toEqual([['left', 0.9]]);
    });

    it('measures the pane at each move: it may change size meanwhile', () => {
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(450, 200);
      container.getBoundingClientRect = rect({ ...RECT, left: 300 });
      drag(400, 200);
      expect(preview()!.style.width).toBe('100px');
      release(400, 200);
      expect(pulls).toEqual([['right', 0.5]]);
    });

    it('released before the new pane is big enough, does nothing', () => {
      minShare = 0.1;
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(470, 200);
      release(470, 200);
      expect(pulls).toEqual([]);
      expect(preview()).toBeNull();
      expect(document.body.style.cursor).toBe('');
    });

    it('Esc cancels it, and goes no further', () => {
      const h = showAt(300, 346);
      press(h, 300, 346);
      drag(300, 200);
      const later = vi.fn();
      container.addEventListener('keydown', later);
      const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      container.dispatchEvent(esc);
      expect(esc.defaultPrevented).toBe(true);
      expect(later).not.toHaveBeenCalled();
      expect(preview()).toBeNull();
      release(300, 200);
      expect(pulls).toEqual([]);
      // Esc after the pull is the pane's again.
      container.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      expect(later).toHaveBeenCalledTimes(1);
    });

    it('takes the keyboard from a page that has it, so Esc reaches the pull', () => {
      const frame = document.createElement('iframe');
      surface.appendChild(frame);
      frame.focus();
      expect(document.activeElement).toBe(frame);
      const h = showAt(498, 200);
      press(h, 498, 200);
      expect(focus).not.toHaveBeenCalled();
      drag(400, 200);
      expect(focus).toHaveBeenCalledTimes(1);
      release(400, 200);
    });

    const losses: [string, (h: HTMLElement) => void][] = [
      ['a move with no button held (the release was lost)', () => drag(380, 200, 0)],
      ['the window losing the focus', () => window.dispatchEvent(new Event('blur'))],
      ['the page hidden', () => document.dispatchEvent(new Event('visibilitychange'))],
      ['the pointer canceled', (h) => h.dispatchEvent(new Event('pointercancel'))],
      ['the pointer capture lost', (h) => h.dispatchEvent(new Event('lostpointercapture'))],
    ];
    for (const [what, lose] of losses) {
      it(`ends, with nothing made, at ${what}; the next click is a click`, () => {
        const h = showAt(498, 200);
        press(h, 498, 200);
        drag(400, 200);
        lose(h);
        expect(preview()).toBeNull();
        expect(handle()).toBeNull();
        expect(document.body.style.cursor).toBe('');
        press(surface, 300, 200);
        release(300, 200);
        expect(pulls).toEqual([]);
      });
    }

    it('a press lost before it was a pull ends too, and hands nothing on', () => {
      const got = pressesOnSurface();
      const h = showAt(498, 200);
      press(h, 498, 200);
      window.dispatchEvent(new Event('blur'));
      expect(handle()).toBeNull();
      release(498, 200);
      expect(got).toHaveLength(0);
    });

    it('ends with the pane: no handle, no pull, the page\'s cursor back', () => {
      const h = showAt(498, 200);
      press(h, 498, 200);
      drag(400, 200);
      listening.abort();
      expect(preview()).toBeNull();
      expect(handle()).toBeNull();
      expect(document.body.style.cursor).toBe('');
      release(400, 200);
      move(496, 200);
      vi.advanceTimersByTime(DWELL_MS);
      expect(pulls).toEqual([]);
      expect(handle()).toBeNull();
    });
  });
});

describe('the handle\'s style', () => {
  const style = (file: string) => readFileSync(resolve(__dirname, '../src/styles', file), 'utf8');
  /** Every rule of `css` whose selector names `name`, as [selector, body]. */
  const rules = (css: string, name: string) => Array.from(css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^}]*)\}/g))
    .map((m) => [m[1]!.trim(), m[2]!] as const)
    .filter(([selector]) => selector.split(',').some((s) => s.includes(name)));

  it('is as wide as the edge counts near, and fades in and out as timed', () => {
    const width = style('tokens.css').match(/--tp-edge-pull-width:\s*(\d+)px;/);
    expect(width, 'the --tp-edge-pull-width token').not.toBeNull();
    expect(Number(width![1])).toBe(NEAR_PX);
    const css = style('panes.css');
    const body = (selector: string) => rules(css, '.edge-pull').find(([s]) => s === selector)?.[1] ?? '';
    expect(body('.edge-pull')).toMatch(new RegExp(`transition:\\s*opacity\\s+${DISAPPEAR_MS / 1000}s`));
    expect(body('.edge-pull.edge-pull-shown')).toMatch(new RegExp(`transition:\\s*opacity\\s+${APPEAR_MS / 1000}s`));
    expect(body('.edge-pull')).toMatch(/pointer-events:\s*none/);
    expect(body('.edge-pull.edge-pull-shown')).toMatch(/pointer-events:\s*auto/);
    // No other rule for the handle changes its transition or what it takes.
    const others = rules(css, '.edge-pull').filter(([s, b]) => !s.includes('preview') && /transition|pointer-events/.test(b));
    expect(others).toHaveLength(2);
  });

  it('keeps a drag\'s cursor over everything during a drag, the terminal\'s own included', () => {
    expect(style('base.css')).toMatch(/body\.termpaper-dragging \*\s*\{\s*cursor:\s*inherit !important;\s*\}/);
  });
});
