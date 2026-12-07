/**
 * A dragged tab or pane dropped on a pane's edge, in the split tree: a layout put in the half of the pane on
 * that side, its own splits kept in proportion; a pane moved within its tab, as it is; a pane taken out to go
 * elsewhere, its session kept; and the gap either leaves closed as a removed pane's is.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SplitNode, SplitViewCallbacks, ViewLeaf } from '../src/split-view';
import type { LayoutNode } from '../src/layout';
import type { PaneSession } from '../src/failed-pane';

let nextSession = 0;
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));

import { SplitViewTree } from '../src/split-view';

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const removed: ViewLeaf[] = [];
const callbacks = (): SplitViewCallbacks => ({
  onLeafCreated: () => {}, onLeafRemoved: (leaf) => removed.push(leaf), onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
  onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
});

const pane = (id: string): LayoutNode => ({ type: 'pane', id, shell: null, startCwd: null, cwd: null, command: null });
const sessionsFor = (...ids: string[]) => new Map<string, PaneSession>(ids.map((id) => [id, { sessionId: `carried-${id}` }]));

/** The tree's shape: each leaf by pane id, each split with its direction and sizes (rounded). */
type Shape = string | { d: 'h' | 'v'; s: number[]; c: Shape[] };
function shape(node: ViewLeaf | SplitNode | null): Shape | null {
  if (!node) return null;
  if (node.kind === 'leaf') return node.paneId;
  return { d: node.direction === 'horizontal' ? 'h' : 'v', s: node.sizes.map((x) => Math.round(x * 1000) / 1000), c: node.children.map((c) => shape(c)!) };
}

/** Whether the page holds the tree as the tree says: each split's container its children's, dividers between. */
function domMatches(node: ViewLeaf | SplitNode, parentEl: HTMLElement): boolean {
  if (node.container.parentElement !== parentEl) return false;
  if (node.kind === 'leaf') return true;
  const kids = Array.from(node.container.children);
  const want = node.children.flatMap((c, i) => (i === 0 ? [c.container] : [node.dividers[i - 1], c.container]));
  if (kids.length !== want.length || kids.some((k, i) => k !== want[i])) return false;
  if (node.dividers.length !== node.children.length - 1) return false;
  return node.children.every((c) => domMatches(c, node.container));
}

describe('a pane dropped on, moved, or taken out', () => {
  let root: HTMLElement;
  let tree: SplitViewTree;
  let a: ViewLeaf;
  const closed = () => invoke.mock.calls.filter(([cmd]) => cmd === 'close_session').map(([, args]) => args.sessionId);

  beforeEach(() => {
    removed.length = 0;
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'create_session' ? { session_id: `s${++nextSession}` } : null));
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    root = document.createElement('div');
    document.body.appendChild(root);
    tree = new SplitViewTree(root, callbacks());
    a = tree.createLeaf('s-a', root, null, { paneId: 'a' });
  });
  afterEach(() => {
    tree.dispose();
    root.remove();
  });

  /** Panes a | b | c side by side (b and c split from a), sizes as given. */
  async function row(sizes = [0.5, 0.25, 0.25]): Promise<ViewLeaf[]> {
    const b = await tree.split(a, 'vertical');
    const c = await tree.split(b, 'vertical');
    (tree.root as SplitNode).sizes = [...sizes];
    return [a, b, c];
  }

  describe('a layout dropped on a pane\'s edge', () => {
    it('on the right of the only pane: the right half, a vertical splitter between', () => {
      const made = tree.insertLayoutAt(a, 'right', pane('x'), sessionsFor('x'));
      expect(made.map((l) => l.paneId)).toEqual(['x']);
      expect(made[0]!.sessionId).toBe('carried-x');
      expect(shape(tree.root)).toEqual({ d: 'v', s: [0.5, 0.5], c: ['a', 'x'] });
      expect(domMatches(tree.root!, root)).toBe(true);
      expect(tree.focusedLeaf).toBe(made[0]);
    });

    it('on the bottom: the bottom half, a horizontal splitter; on the top or left, first', () => {
      tree.insertLayoutAt(a, 'bottom', pane('x'), sessionsFor('x'));
      expect(shape(tree.root)).toEqual({ d: 'h', s: [0.5, 0.5], c: ['a', 'x'] });
      tree.insertLayoutAt(a, 'left', pane('y'), sessionsFor('y'));
      expect(shape(tree.root)).toEqual({ d: 'h', s: [0.5, 0.5], c: [{ d: 'v', s: [0.5, 0.5], c: ['y', 'a'] }, 'x'] });
      tree.insertLayoutAt(a, 'top', pane('z'), sessionsFor('z'));
      expect(shape(tree.root)).toEqual({ d: 'h', s: [0.5, 0.5], c: [{ d: 'v', s: [0.5, 0.5], c: ['y', { d: 'h', s: [0.5, 0.5], c: ['z', 'a'] }] }, 'x'] });
      expect(domMatches(tree.root!, root)).toBe(true);
    });

    it('in a split going the same way: beside the pane, the pane\'s share halved between them', async () => {
      await row([0.5, 0.3, 0.2]);
      const b = tree.getAllLeaves()[1]!;
      tree.insertLayoutAt(b, 'right', pane('x'), sessionsFor('x'));
      expect(shape(tree.root)).toEqual({ d: 'v', s: [0.5, 0.15, 0.15, 0.2], c: ['a', b.paneId, 'x', expect.any(String)] });
      tree.insertLayoutAt(a, 'left', pane('y'), sessionsFor('y'));
      expect(shape(tree.root)).toMatchObject({ s: [0.25, 0.25, 0.15, 0.15, 0.2], c: ['y', 'a', b.paneId, 'x', expect.any(String)] });
      expect(domMatches(tree.root!, root)).toBe(true);
    });

    it('a tab of several panes: its splits kept, in proportion, within the half', () => {
      const tab: LayoutNode = {
        type: 'split', direction: 'horizontal', sizes: [0.3, 0.7], children: [
          pane('p1'),
          { type: 'split', direction: 'vertical', sizes: [0.6, 0.4], children: [pane('p2'), pane('p3')] },
        ],
      };
      const made = tree.insertLayoutAt(a, 'right', tab, sessionsFor('p1', 'p2', 'p3'), undefined, 'p3');
      expect(made.map((l) => l.paneId)).toEqual(['p1', 'p2', 'p3']);
      expect(shape(tree.root)).toEqual({ d: 'v', s: [0.5, 0.5], c: ['a', { d: 'h', s: [0.3, 0.7], c: ['p1', { d: 'v', s: [0.6, 0.4], c: ['p2', 'p3'] }] }] });
      expect(tree.captureLayout()).toMatchObject({ type: 'split', direction: 'vertical', sizes: [0.5, 0.5], children: [{ id: 'a' }, { sizes: [0.3, 0.7] }] });
      // Its focused pane takes the keyboard.
      expect(tree.focusedLeaf?.paneId).toBe('p3');
      expect(domMatches(tree.root!, root)).toBe(true);
      // Nothing is left of the holder it was built in.
      expect(root.querySelector('.split-view-holder')).toBeNull();
    });

    it('takes each pane\'s carried options, as a tab opened from another window', () => {
      const made = tree.insertLayoutAt(a, 'bottom', pane('x'), sessionsFor('x'), () => ({ consent: 'y', carriedScrollback: 'old text' }));
      expect(made[0]!.protocol.userConsent()).toBe('y');
      expect(invoke.mock.calls.filter(([cmd]) => cmd === 'create_session')).toEqual([]);
    });
  });

  describe('a pane moved within its tab', () => {
    it('to the far side of another: as it is, its terminal and session kept, the gap closed', async () => {
      const [, b, c] = await row([0.5, 0.25, 0.25]);
      const terminal = a.terminal;
      expect(tree.moveLeaf(a, c!, 'right')).toBe(true);
      // a's half went to b, its neighbour; c's share is halved with a.
      expect(shape(tree.root)).toEqual({ d: 'v', s: [0.75, 0.125, 0.125], c: [b!.paneId, c!.paneId, 'a'] });
      expect(a.terminal).toBe(terminal);
      expect(closed()).toEqual([]);
      expect(removed).toEqual([]);
      expect(tree.focusedLeaf).toBe(a);
      expect(domMatches(tree.root!, root)).toBe(true);
    });

    it('onto its only neighbour\'s bottom: the split turns, half each', async () => {
      const b = await tree.split(a, 'vertical');
      expect(tree.moveLeaf(a, b, 'bottom')).toBe(true);
      expect(shape(tree.root)).toEqual({ d: 'h', s: [0.5, 0.5], c: [b.paneId, 'a'] });
      expect(domMatches(tree.root!, root)).toBe(true);
    });

    it('out of a nested split: the split it leaves gives its place to the pane left', async () => {
      const b = await tree.split(a, 'vertical');
      const c = await tree.split(b, 'horizontal');
      expect(shape(tree.root)).toEqual({ d: 'v', s: [0.5, 0.5], c: ['a', { d: 'h', s: [0.5, 0.5], c: [b.paneId, c.paneId] }] });
      expect(tree.moveLeaf(c, a, 'top')).toBe(true);
      expect(shape(tree.root)).toEqual({ d: 'v', s: [0.5, 0.5], c: [{ d: 'h', s: [0.5, 0.5], c: [c.paneId, 'a'] }, b.paneId] });
      expect(domMatches(tree.root!, root)).toBe(true);
    });

    it('onto itself, or a pane of another tab: nothing moves', async () => {
      const b = await tree.split(a, 'vertical');
      const before = shape(tree.root);
      expect(tree.moveLeaf(a, a, 'left')).toBe(false);
      const other = new SplitViewTree(document.createElement('div'), callbacks());
      expect(tree.moveLeaf(a, { ...b, paneId: 'elsewhere' } as ViewLeaf, 'left')).toBe(false);
      other.dispose();
      expect(shape(tree.root)).toEqual(before);
    });
  });

  describe('a pane taken out (carried to another tab or window)', () => {
    it('keeps its session; the pane beside it takes its share', async () => {
      const [, b, c] = await row([0.5, 0.25, 0.25]);
      tree.takeOutLeaf(b!);
      expect(shape(tree.root)).toEqual({ d: 'v', s: [0.5, 0.5], c: ['a', c!.paneId] });
      expect(closed()).toEqual([]);
      expect(removed).toEqual([b]);
      expect(b!.container.isConnected).toBe(false);
      expect(domMatches(tree.root!, root)).toBe(true);
    });

    it('from a split of two: the split goes, the other pane in its place', async () => {
      const b = await tree.split(a, 'horizontal');
      tree.takeOutLeaf(a);
      expect(tree.root).toBe(b);
      expect(b.container.parentElement).toBe(root);
      expect(tree.focusedLeaf).toBe(b);
    });

    it('the only pane: the tree is left empty', () => {
      tree.takeOutLeaf(a);
      expect(tree.root).toBeNull();
      expect(closed()).toEqual([]);
    });
  });
});
