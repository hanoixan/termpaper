/**
 * Maximize Focused Pane in a tab's split tree: the focused pane shown as large as the others' minimums
 * allow, the user's sizes kept underneath, and resizing locked while it is on.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SplitNode, SplitViewCallbacks, ViewLeaf } from '../src/split-view';

let nextSession = 0;
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));

import { SplitViewTree } from '../src/split-view';
import { maximizeLayout } from '../src/maximize-layout';
import { minPanePx } from '../src/split-view-leaf';
import { DIVIDER_PX } from '../src/split-view-layout';
import { zoomPane } from '../src/pane-wiring';
import { updateSetting } from '../src/settings';

/** The observers made, with what each watches: a test calls them as a resize would. */
const observers: { cb: () => void; targets: Element[] }[] = [];
class FakeResizeObserver {
  private entry: { cb: () => void; targets: Element[] };
  constructor(cb: () => void) { this.entry = { cb, targets: [] }; observers.push(this.entry); }
  observe(target: Element): void { this.entry.targets.push(target); }
  unobserve(): void {}
  disconnect(): void {}
}

const callbacks = (): SplitViewCallbacks => ({
  onLeafCreated: () => {}, onLeafRemoved: () => {}, onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
  onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
});

const SHELL = 'C:\\Windows\\System32\\cmd.exe';
/** Settings' Minimum Unfocused Pane Size, as by default. */
const MIN = 64;
let W = 1200;
const H = 800;

describe('Maximize Focused Pane in a split tree', () => {
  let root: HTMLElement;
  let tree: SplitViewTree;
  let a: ViewLeaf;
  let b: ViewLeaf;

  beforeEach(async () => {
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'create_session' ? { session_id: `s${++nextSession}` } : cmd === 'list_shells' ? [{ name: 'cmd', path: SHELL }] : null));
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    root = document.createElement('div');
    Object.defineProperty(root, 'clientWidth', { configurable: true, get: () => W });
    Object.defineProperty(root, 'clientHeight', { configurable: true, get: () => H });
    document.body.appendChild(root);
    tree = new SplitViewTree(root, callbacks());
    a = tree.createLeaf('s0', root, SHELL);
    b = await tree.split(a, 'vertical');
  });
  afterEach(() => {
    tree.dispose();
    root.remove();
  });

  const split = () => tree.root as SplitNode;
  const expected = (focus: ViewLeaf) => {
    const [ma, mb] = [minPanePx(a, MIN), minPanePx(b, MIN)];
    return maximizeLayout({ kind: 'split', direction: 'vertical', sizes: split().sizes, children: [
      { kind: 'leaf', id: a.paneId, minW: ma.w, minH: ma.h }, { kind: 'leaf', id: b.paneId, minW: mb.w, minH: mb.h },
    ] }, focus.paneId, W, H, DIVIDER_PX)[0];
  };

  it('is off at first: the user\'s sizes show', () => {
    expect(tree.maximizeFocused).toBe(false);
    expect(split().shown).toBeUndefined();
  });

  it('on, shows the focused pane maximized and keeps the user\'s sizes', () => {
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    expect(split().sizes).toEqual([0.5, 0.5]);
    expect(split().shown).toEqual(expected(b));
    // As the page draws it: its share of the width, less half the divider.
    expect(split().shown![0]! * W - DIVIDER_PX / 2).toBeCloseTo(minPanePx(a, MIN).w);
  });

  it('follows the focus', () => {
    tree.setMaximizeFocused(true);
    tree.focusPane(a.paneId);
    expect(split().shown).toEqual(expected(a));
    tree.focusPane(b.paneId);
    expect(split().shown).toEqual(expected(b));
  });

  it('off again, every split shows the user\'s sizes', () => {
    tree.setMaximizeFocused(true);
    tree.setMaximizeFocused(false);
    expect(split().shown).toBeUndefined();
    expect(split().sizes).toEqual([0.5, 0.5]);
  });

  it('a pane added while it is on gives, once off, the sizes it would have had without it', async () => {
    tree.setMaximizeFocused(true);
    const c = await tree.split(b, 'vertical');
    expect(tree.focusedLeaf).toBe(c);
    tree.setMaximizeFocused(false);
    const withMode = split().sizes;

    const plainRoot = document.createElement('div');
    document.body.appendChild(plainRoot);
    const plain = new SplitViewTree(plainRoot, callbacks());
    const pa = plain.createLeaf('p0', plainRoot, SHELL);
    const pb = await plain.split(pa, 'vertical');
    await plain.split(pb, 'vertical');
    expect(withMode).toEqual((plain.root as SplitNode).sizes);
    expect(split().shown).toBeUndefined();
    plain.dispose();
    plainRoot.remove();
  });

  it('a pane closed while it is on, not the focused one, is laid out again', async () => {
    const c = await tree.split(b, 'vertical');
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    expect(split().shown).toHaveLength(3);
    tree.removeLeaf(c);
    expect(tree.focusedLeaf).toBe(b);
    expect(split().shown).toEqual(expected(b));
  });

  it('is laid out again when the tab\'s area resizes', () => {
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    W = 900;
    for (const o of observers) if (o.targets.includes(root)) o.cb();
    // As the page draws it: its share of the width, less half the divider.
    expect(split().shown![0]! * W - DIVIDER_PX / 2).toBeCloseTo(minPanePx(a, MIN).w);
    W = 1200;
  });

  it('a hidden tab (its area 0 x 0) keeps its shown sizes, so showing it again resizes nothing', () => {
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    const shown = split().shown;
    const saved = W;
    W = 0;
    for (const o of observers) if (o.targets.includes(root)) o.cb();
    W = saved;
    expect(split().shown).toEqual(shown);
  });

  it("an unfocused pane's minimum is Minimum Unfocused Pane Size, whatever its font; the setting changed, the window is laid out again", () => {
    const cell = { width: 8, height: 17 };
    vi.spyOn(a.terminal, 'cellSize').mockImplementation(() => ({ css: { ...cell }, device: { ...cell } }));
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    const before = split().shown![0]!;
    cell.width = 16;
    cell.height = 34;
    zoomPane(a, 6);
    expect(split().shown![0]).toBeCloseTo(before);
    updateSetting('minUnfocusedPaneSize', 300);
    try {
      tree.applyMaximize();
      expect(split().shown![0]! * W - DIVIDER_PX / 2).toBeCloseTo(minPanePx(a, 300).w);
    } finally {
      updateSetting('minUnfocusedPaneSize', MIN);
    }
  });

  it('a pane\'s screen: fitted with the mode off, and while it has focus', () => {
    expect(tree.screenRule(a)).toEqual({ fitting: true });
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    expect(tree.screenRule(b)).toEqual({ fitting: true });
    expect(tree.screenRule(a).fitting).toBe(false);
  });

  it('an unfocused pane\'s first screen in the mode is its box\'s with the mode off, then its own', () => {
    vi.spyOn(a.terminal, 'cellSize').mockReturnValue({ css: { width: 10, height: 20 }, device: { width: 10, height: 20 } });
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    const first = tree.screenRule(a);
    // Half of the width (the user's sizes), less the divider, the gutter and the text's padding; the
    // whole height less the bar and the padding.
    const min = minPanePx(a, MIN);
    expect(first.base!.cols).toBe(Math.floor(((W - DIVIDER_PX) / 2 - (min.w - MIN)) / 10));
    expect(first.base!.rows).toBe(Math.floor((H - (min.h - MIN)) / 20));
    expect(tree.screenRule(a)).toEqual({ fitting: false });
  });

  it('a pane that carried its size (a restart\'s shell) keeps it: no base', async () => {
    const carried = tree.createLeaf('s9', root, SHELL, { carriedScrollback: 'x', carriedSize: { cols: 132, rows: 43 } });
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    expect(tree.screenRule(carried)).toEqual({ fitting: false });
  });

  it('locks resizing: a divider drag and the keyboard change nothing', () => {
    tree.setMaximizeFocused(true);
    tree.focusPane(b.paneId);
    const before = { sizes: [...split().sizes], shown: [...split().shown!] };
    const divider = split().dividers[0]!;
    divider.dispatchEvent(new MouseEvent('mousedown', { clientX: 600, bubbles: true }));
    document.dispatchEvent(new MouseEvent('mousemove', { clientX: 300 }));
    document.dispatchEvent(new MouseEvent('mouseup', {}));
    expect(tree.resizeInDirection(b, 'left')).toBe(false);
    expect(split().sizes).toEqual(before.sizes);
    expect(split().shown).toEqual(before.shown);
    expect(root.classList.contains('split-view-locked')).toBe(true);
    tree.setMaximizeFocused(false);
    expect(root.classList.contains('split-view-locked')).toBe(false);
  });
});

/** A pane's least size: Minimum Unfocused Pane Size across and down, its bar, padding and gutter on top. */
describe('minPanePx', () => {
  function leaf(opts: { hover?: boolean; gear?: number; barPad?: number } = {}) {
    const container = document.createElement('div');
    const bar = document.createElement('div');
    bar.className = 'pane-header';
    bar.style.paddingLeft = `${opts.barPad ?? 0}px`;
    bar.style.paddingRight = `${opts.barPad ?? 0}px`;
    if (opts.hover) bar.style.position = 'absolute';
    Object.defineProperty(bar, 'offsetHeight', { get: () => 22 });
    const gear = document.createElement('button');
    gear.className = 'pane-header-gear';
    Object.defineProperty(gear, 'offsetWidth', { get: () => opts.gear ?? 20 });
    bar.appendChild(gear);
    const text = document.createElement('div');
    text.style.padding = '8px';
    container.append(bar, text);
    document.body.appendChild(container);
    return { container, terminal: { element: text } } as unknown as Parameters<typeof minPanePx>[0];
  }

  it('is the setting plus the padding and gutter across, plus the bar and padding down', () => {
    expect(minPanePx(leaf(), 100)).toEqual({ w: 100 + 16 + 15, h: 100 + 16 + 22 });
  });

  it('at 0 keeps the bar down and room for its gear across', () => {
    const m = minPanePx(leaf({ gear: 60, barPad: 10 }), 0);
    expect(m.h).toBe(16 + 22);
    expect(m.w).toBe(60 + 20);
  });

  it('keeps room for a bar shown only on hover', () => {
    expect(minPanePx(leaf({ hover: true }), 0).h).toBe(16 + 22);
  });
});
