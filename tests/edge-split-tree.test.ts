/**
 * A pull from a pane's edge, in the split tree: the shell is asked for, as
 * for a split from the menu, then the new pane goes on the edge's side, as big
 * as the pull, in the pane's folder; a split from the menu is as it was (after
 * the pane, halving it).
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
import { DWELL_MS } from '../src/edge-split';
import { nth } from '../src/bounds';

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

/** The shell picker shown in `leaf`, once it shows. */
const pickerIn = (leaf: ViewLeaf) => vi.waitFor(() => {
  const el = leaf.container.querySelector<HTMLElement>('.shell-picker');
  if (!el) throw new Error('no shell picker');
  return el;
});

const callbacks = (): SplitViewCallbacks => ({
  onLeafCreated: () => {}, onLeafRemoved: () => {}, onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
  onLeafActivity: () => {}, onLeafGlyph: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
});

const SHELL = 'C:\\Windows\\System32\\cmd.exe';
const PWSH = 'pwsh.exe';
const SHELLS = [{ name: 'Command Prompt', path: SHELL }, { name: 'PowerShell', path: PWSH }];

describe('a split placed and sized', () => {
  let root: HTMLElement;
  let tree: SplitViewTree;
  let first: ViewLeaf;

  /** The shell and folder each create_session was asked for. */
  const spawned = () => invoke.mock.calls.filter(([cmd]) => cmd === 'create_session').map(([, a]) => ({ shell: a.shell, cwd: a.cwd }));
  const order = (node: SplitNode) => Array.from(node.container.children).map((el) =>
    el.classList.contains('split-divider') ? 'divider' : node.children.findIndex((c) => c.container === el));

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'create_session' ? { session_id: `s${++nextSession}` } : cmd === 'list_shells' ? SHELLS : null));
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    root = document.createElement('div');
    document.body.appendChild(root);
    tree = new SplitViewTree(root, callbacks());
    first = tree.createLeaf('s0', root, SHELL);
    invoke.mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    tree.dispose();
    root.remove();
  });

  it('from the menu, as before: after the pane, halving it, in the default folder', async () => {
    first.cwd = 'C:\\work';
    const made = await tree.split(first, 'vertical');
    const split = tree.root as SplitNode;
    expect(split.direction).toBe('vertical');
    expect(split.children).toEqual([first, made]);
    expect(split.sizes).toEqual([0.5, 0.5]);
    expect(spawned()).toEqual([{ shell: SHELL, cwd: null }]);
  });

  it('pulled from the right edge: a pane on the right, as big as the pull, in the pane\'s folder', async () => {
    first.cwd = 'C:\\work';
    const made = await tree.edgeSplit(first, 'right', 0.3);
    const split = tree.root as SplitNode;
    expect(split.direction).toBe('vertical');
    expect(split.children).toEqual([first, made]);
    expect(split.sizes[0]).toBeCloseTo(0.7);
    expect(split.sizes[1]).toBeCloseTo(0.3);
    expect(order(split)).toEqual([0, 'divider', 1]);
    expect(made.shellPath).toBe(SHELL);
    expect(made.cwd).toBe('C:\\work');
    expect(spawned()).toEqual([{ shell: SHELL, cwd: 'C:\\work' }]);
    expect(tree.focusedLeaf).toBe(made);
  });

  it('pulled from the top edge: a pane above, the pane keeping the rest', async () => {
    const made = await tree.edgeSplit(first, 'top', 0.25);
    const split = tree.root as SplitNode;
    expect(split.direction).toBe('horizontal');
    expect(split.children).toEqual([made, first]);
    expect(split.sizes[0]).toBeCloseTo(0.25);
    expect(split.sizes[1]).toBeCloseTo(0.75);
    expect(order(split)).toEqual([0, 'divider', 1]);
  });

  it('with no folder reported, in the folder the pane is set to start in', async () => {
    first.startCwd = 'D:\\start';
    await tree.edgeSplit(first, 'left', 0.5);
    expect(spawned()).toEqual([{ shell: SHELL, cwd: 'D:\\start' }]);
  });

  it('in a split of the same direction: another splitter beside the pane, from the pane\'s own share', async () => {
    // Three stacked panes; a pull up from the bottom edge of the middle one, above the splitter below it.
    const second = await tree.split(first, 'horizontal');
    const third = await tree.split(second, 'horizontal');
    const split = tree.root as SplitNode;
    split.sizes = [0.5, 0.3, 0.2];
    const made = await tree.edgeSplit(second, 'bottom', 0.4);
    expect(tree.root).toBe(split);
    expect(split.children).toEqual([first, second, made, third]);
    expect(split.sizes.map((s) => +s.toFixed(6))).toEqual([0.5, 0.18, 0.12, 0.2]);
    expect(split.dividers).toHaveLength(3);
    expect(order(split)).toEqual([0, 'divider', 1, 'divider', 2, 'divider', 3]);
    // And from the top edge of the last: before it.
    const above = await tree.edgeSplit(third, 'top', 0.5);
    expect(split.children).toEqual([first, second, made, above, third]);
    expect(split.sizes.map((s) => +s.toFixed(6))).toEqual([0.5, 0.18, 0.12, 0.1, 0.1]);
    expect(order(split)).toEqual([0, 'divider', 1, 'divider', 2, 'divider', 3, 'divider', 4]);
  });

  it('across a split of the other direction: the pane is split in its place', async () => {
    const right = await tree.split(first, 'vertical');
    const made = await tree.edgeSplit(right, 'bottom', 0.5);
    const outer = tree.root as SplitNode;
    expect(outer.children[0]).toBe(first);
    const inner = outer.children[1] as SplitNode;
    expect(inner.direction).toBe('horizontal');
    expect(inner.children).toEqual([right, made]);
    expect(outer.sizes).toEqual([0.5, 0.5]);
  });

  it('keeps the pull\'s size with equal pane sizes on (a split from the menu equalizes)', async () => {
    const { updateSetting } = await import('../src/settings');
    updateSetting('equalizePanes', true);
    try {
      const second = await tree.split(first, 'vertical');
      await tree.edgeSplit(second, 'right', 0.2);
      const split = tree.root as SplitNode;
      expect(split.sizes.map((s) => +s.toFixed(6))).toEqual([0.5, 0.4, 0.1]);
    } finally {
      updateSetting('equalizePanes', false);
    }
  });

  it('the least share a pull gives a new pane is the least a divider keeps, of the split it goes in', async () => {
    expect(tree.edgeMinShare(first, 'right')).toBeCloseTo(0.05);
    const second = await tree.split(first, 'vertical');
    (tree.root as SplitNode).sizes = [0.75, 0.25];
    expect(tree.edgeMinShare(second, 'left')).toBeCloseTo(0.2);
    expect(tree.edgeMinShare(second, 'top')).toBeCloseTo(0.05);
    // A pane under a tenth of its split cannot hold two panes the least share: over a half, no handle.
    (tree.root as SplitNode).sizes = [0.94, 0.06];
    expect(tree.edgeMinShare(second, 'right')).toBeGreaterThan(0.5);
  });

  it('is what a pull on the pane\'s edge handle makes', async () => {
    first.container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 300, x: 0, y: 0, width: 400, height: 300, toJSON: () => ({}) });
    first.container.getClientRects = () => [first.container.getBoundingClientRect()] as unknown as DOMRectList;
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    first.container.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 200, clientY: 296 }));
    vi.advanceTimersByTime(DWELL_MS);
    const handle = first.container.querySelector('.edge-pull.edge-pull-shown')!;
    expect(handle).not.toBeNull();
    handle.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 200, clientY: 296, button: 0, buttons: 1 }));
    document.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 200, clientY: 180, buttons: 1 }));
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, clientX: 200, clientY: 180 }));
    vi.useRealTimers();
    // The shell is asked for first, as for a split from the menu: the pane's own chosen.
    const picker = await pickerIn(first);
    expect(picker.querySelector('.dropdown-item-focused')!.textContent).toBe('Command Prompt');
    expect(tree.getAllLeaves()).toHaveLength(1);
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await vi.waitFor(() => expect(tree.getAllLeaves()).toHaveLength(2));
    const split = tree.root as SplitNode;
    expect(split.direction).toBe('horizontal');
    expect(split.children[0]).toBe(first);
    expect(split.sizes[1]).toBeCloseTo(0.4);
    expect(nth(split.children, 1)).toMatchObject({ shellPath: PWSH });
  });

  it('asks for the shell; Esc there makes nothing', async () => {
    const asked = tree.requestEdgeSplit(first, 'left', 0.3);
    const picker = await pickerIn(first);
    picker.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await asked).toBeNull();
    expect(tree.root).toBe(first);
    expect(spawned()).toEqual([]);
  });

  it('asks for the shell, then opens it on the pulled side at the pulled size, in the pane\'s folder', async () => {
    first.cwd = 'C:\\work';
    const asked = tree.requestEdgeSplit(first, 'left', 0.3);
    const picker = await pickerIn(first);
    nth([...picker.querySelectorAll<HTMLElement>('.dropdown-item')], 1).click();
    const made = (await asked)!;
    const split = tree.root as SplitNode;
    expect(split.children).toEqual([made, first]);
    expect(split.sizes[0]).toBeCloseTo(0.3);
    expect(spawned()).toEqual([{ shell: PWSH, cwd: 'C:\\work' }]);
  });
});
