/**
 * Splitting a pane by pulling from its edge (src/edge-split.ts): which edge
 * the mouse is near, the dwell before the handle shows, the handle's coming
 * and going, and the pull that makes the split, or is cancelled.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  APPEAR_MS, DISAPPEAR_MS, DWELL_MS, EdgeDwell, edgeAt, edgeDirection, NEAR_PX, newPaneFirst, pulledShare, wireEdgePull,
} from '../src/edge-split';
import type { Edge } from '../src/edge-split';

const RECT = { left: 100, top: 50, right: 500, bottom: 350 };

describe('the edge the mouse is near', () => {
  it('is the edge within 8 px inside the pane', () => {
    expect(NEAR_PX).toBe(8);
    expect(edgeAt(RECT, 100, 200)).toBe('left');
    expect(edgeAt(RECT, 107, 200)).toBe('left');
    expect(edgeAt(RECT, 108, 200)).toBeNull();
    expect(edgeAt(RECT, 499, 200)).toBe('right');
    expect(edgeAt(RECT, 492, 200)).toBe('right');
    expect(edgeAt(RECT, 491, 200)).toBeNull();
    expect(edgeAt(RECT, 300, 50)).toBe('top');
    expect(edgeAt(RECT, 300, 57)).toBe('top');
    expect(edgeAt(RECT, 300, 58)).toBeNull();
    expect(edgeAt(RECT, 300, 349)).toBe('bottom');
    expect(edgeAt(RECT, 300, 342)).toBe('bottom');
    expect(edgeAt(RECT, 300, 341)).toBeNull();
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

  it('shows the handle after half a second near the same edge', () => {
    expect(DWELL_MS).toBe(500);
    const { d, shown } = dwell();
    d.at('right');
    vi.advanceTimersByTime(250);
    d.at('right');
    vi.advanceTimersByTime(249);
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
    vi.advanceTimersByTime(400);
    d.at('bottom');
    vi.advanceTimersByTime(400);
    expect(shown).toEqual([]);
    vi.advanceTimersByTime(100);
    expect(shown).toEqual(['bottom']);
    d.at('left');
    expect(shown).toEqual(['bottom', null]);
    vi.advanceTimersByTime(DWELL_MS);
    expect(shown).toEqual(['bottom', null, 'left']);
  });

  it('shows nothing when the mouse leaves first, and hides the handle when it leaves after', () => {
    const { d, shown } = dwell();
    d.at('top');
    vi.advanceTimersByTime(499);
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
  let listening: AbortController;
  let pulls: [Edge, number][];
  let minShare: number;

  const move = (x: number, y: number, target: EventTarget = container, buttons = 0) =>
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, buttons }));
  const handle = () => container.querySelector<HTMLElement>('.edge-pull');
  const preview = () => container.querySelector<HTMLElement>('.edge-pull-preview');
  const press = (el: Element, x: number, y: number, button = 0) =>
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: x, clientY: y, button, buttons: 1 }));
  const drag = (x: number, y: number) => document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: x, clientY: y, buttons: 1 }));
  const release = (x: number, y: number) => document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: x, clientY: y }));
  /** The handle on `edge`, shown after the dwell at (x, y). */
  const showAt = (x: number, y: number): HTMLElement => {
    move(x, y);
    vi.advanceTimersByTime(DWELL_MS);
    const h = handle();
    expect(h?.classList.contains('edge-pull-shown')).toBe(true);
    return h!;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    container = document.createElement('div');
    container.getBoundingClientRect = () => ({ ...RECT, x: RECT.left, y: RECT.top, width: 400, height: 300, toJSON: () => ({}) });
    document.body.appendChild(container);
    listening = new AbortController();
    pulls = [];
    minShare = 0.05;
    wireEdgePull(container, { minShare: () => minShare, pull: (edge, share) => pulls.push([edge, share]), ignore: '.overlay', signal: listening.signal });
  });
  afterEach(() => {
    listening.abort();
    container.remove();
    document.body.style.cursor = '';
    vi.useRealTimers();
  });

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

  it('comes back at once when the mouse returns while it fades, after a new dwell', () => {
    showAt(102, 200);
    move(300, 200);
    move(102, 200);
    vi.advanceTimersByTime(DWELL_MS);
    expect(container.querySelectorAll('.edge-pull')).toHaveLength(1);
    expect(handle()!.classList.contains('edge-pull-shown')).toBe(true);
  });

  it('does not come while a button is held (a selection being dragged) or over an overlay in the pane', () => {
    move(496, 200, container, 1);
    vi.advanceTimersByTime(DWELL_MS);
    expect(handle()).toBeNull();
    const overlay = document.createElement('div');
    overlay.className = 'overlay';
    container.appendChild(overlay);
    move(496, 200, overlay);
    vi.advanceTimersByTime(DWELL_MS);
    expect(handle()).toBeNull();
  });

  it('a click near the edge before the handle shows is the pane\'s, and stops the dwell', () => {
    move(496, 200);
    vi.advanceTimersByTime(DWELL_MS - 100);
    press(container, 496, 200);
    vi.advanceTimersByTime(DWELL_MS);
    expect(handle()).toBeNull();
  });

  it('pulled and released, splits the pane on the edge\'s side, as big as the pull', () => {
    const h = showAt(498, 200);
    const pressed = new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 498, clientY: 200, button: 0, buttons: 1 });
    h.dispatchEvent(pressed);
    expect(pressed.defaultPrevented).toBe(true);
    expect(document.body.style.cursor).toBe('col-resize');
    drag(450, 210);
    drag(400, 220);
    const p = preview()!;
    expect(p.classList.contains('right')).toBe(true);
    expect(p.style.width).toBe('100px');
    release(400, 220);
    expect(pulls).toEqual([['right', 0.25]]);
    expect(preview()).toBeNull();
    expect(handle()).toBeNull();
    expect(document.body.style.cursor).toBe('');
  });

  it('from the top, makes the new pane above, sized from the top', () => {
    const h = showAt(300, 52);
    press(h, 300, 52);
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

  it('Esc during the pull cancels it, and goes no further', () => {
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

  it('a press with another button is not a pull', () => {
    const h = showAt(498, 200);
    press(h, 498, 200, 2);
    drag(400, 200);
    release(400, 200);
    expect(pulls).toEqual([]);
    expect(preview()).toBeNull();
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

describe('the handle\'s style', () => {
  const style = (file: string) => readFileSync(resolve(__dirname, '../src/styles', file), 'utf8');

  it('is as wide as the edge counts near, and fades in and out as timed', () => {
    const width = style('tokens.css').match(/--tp-edge-pull-width:\s*(\d+)px;/);
    expect(width, 'the --tp-edge-pull-width token').not.toBeNull();
    expect(Number(width![1])).toBe(NEAR_PX);
    const css = style('panes.css');
    const rule = (selector: string) => css.match(new RegExp(`${selector.replace(/\./g, '\\.')}\\s*\\{([^}]*)\\}`))?.[1] ?? '';
    expect(rule('.edge-pull')).toMatch(new RegExp(`transition:\\s*opacity\\s+${DISAPPEAR_MS / 1000}s`));
    expect(rule('.edge-pull.edge-pull-shown')).toMatch(new RegExp(`transition:\\s*opacity\\s+${APPEAR_MS / 1000}s`));
    expect(rule('.edge-pull')).toMatch(/pointer-events:\s*none/);
    expect(rule('.edge-pull.edge-pull-shown')).toMatch(/pointer-events:\s*auto/);
  });
});
