/**
 * Tabs without xterm: SplitViewTree's createLeaf and buildLayout are replaced
 * with ones that make fake leaves (a jsdom page cannot run real terminals),
 * so TabManager's own handling of tabs, panes and sessions can be tested.
 * The test file mocks @tauri-apps/api; `invoke` here is what it calls.
 */
import { vi } from 'vitest';
import { SplitViewTree } from '../../src/split-view';
import { markExited } from '../../src/process-exit';
import type { LeafOptions, SplitNode, ViewLeaf, ViewNode } from '../../src/split-view';
import { normalizeSizes } from '../../src/layout';
import type { LayoutNode } from '../../src/layout';
import type { PaneSession } from '../../src/failed-pane';
import type { SavedContent } from '../../src/protocol/handlers/line-feed';

export interface Call { cmd: string; args?: Record<string, unknown> }

export interface FakeLeaf extends ViewLeaf {
  /** What was written to its terminal. */
  written: string[];
  /** The options it was made with. */
  opts: LeafOptions;
  restored: SavedContent[][];
  /** What the fake serializer returns. */
  history: string;
  content: SavedContent[];
  consent: 'y' | 'n' | null;
}

/** Every leaf made, in order. */
export const made: FakeLeaf[] = [];

export function fakeLeaf(sessionId: string, opts: LeafOptions = {}, shellPath: string | null = null): FakeLeaf {
  // As createLeaf does: a pane with no process takes no input.
  if (opts.failed) markExited(sessionId);
  if (opts.exited) markExited(sessionId, opts.exited.code);
  const container = document.createElement('div');
  const written: string[] = [];
  const leaf = {
    kind: 'leaf',
    paneId: opts.paneId ?? crypto.randomUUID(),
    sessionId,
    shellPath,
    container,
    // As a real leaf's bar, as far as the tab reaches it: its shell's icon (tab-manager.ts showShells).
    header: { icon: document.createElement('img'), title: document.createElement('span') },
    parent: null,
    tabTitle: null,
    windowTitle: null,
    cwd: opts.cwd ?? null,
    startCwd: opts.startCwd ?? null,
    initialCommand: opts.command ?? null,
    fontOffset: 0,
    outputSinceSnapshot: false,
    // As a real leaf's: the command it was made with (last-command.ts).
    lastCommand: { command: opts.lastCommand ?? null, input: () => {}, typedAtPrompt: () => {}, dispose: () => {} },
    // As a real leaf's: the previous commands and the own background it was made with.
    commandHistory: { commands: opts.history ?? [], dispose: () => {} },
    backdrop: { background: opts.background ?? null, apply: () => {}, dispose: () => {} },
    disposables: [],
    renderer: { release: vi.fn(), restore: vi.fn(), restoreForHover: vi.fn(), touch: vi.fn(), setTransparentBackground: vi.fn(), setTextureProvider: vi.fn(), dispose: vi.fn() },
    written,
    opts,
    restored: [] as SavedContent[][],
    history: `history of ${sessionId}`,
    content: [] as SavedContent[],
    consent: null as 'y' | 'n' | null,
    ...(opts.failed ? { failed: opts.failed, keptScrollback: opts.scrollback ?? null } : {}),
    terminal: {
      textarea: null,
      focus: () => {},
      dispose: vi.fn(),
      write: (data: string, done?: () => void) => {
        if (data) written.push(data);
        done?.();
      },
    },
    serializer: { serialize: () => leaf.history },
    lineFeed: {
      exportState: () => leaf.content,
      restoreState: (states: SavedContent[]) => leaf.restored.push(states),
    },
    protocol: {
      userConsent: () => leaf.consent,
      heldOutput: () => null,
      setConsent: vi.fn(),
      dispose: vi.fn(),
      processExited: vi.fn(),
      // Nothing held: once the terminal has parsed what was written, as PaneProtocol does.
      afterFeed: (fn: () => void) => leaf.terminal.write('', fn),
      foregroundChanged: vi.fn(),
      pages: { refresh: vi.fn() },
    },
    startOutput: vi.fn(),
    outputSinceCheckpoint: true,
    outputPlace: () => ({ epoch: 1, parsed: 0 }),
    stopReports: vi.fn(),
    selectionCursor: { dispose: () => {} },
    miniSplit: { dispose: () => {}, update: () => {}, holding: false, release: () => {}, restore: () => {} },
    segmentManager: { dispose: () => {} },
  } as unknown as FakeLeaf;
  // Released as a real pane's are (disposeLeafParts), in the same order.
  const parts = leaf as unknown as Record<'protocol' | 'selectionCursor' | 'miniSplit' | 'segmentManager' | 'terminal', { dispose(): void }>;
  leaf.disposables.push(parts.protocol, parts.selectionCursor, parts.miniSplit, parts.segmentManager, parts.terminal);
  made.push(leaf);
  return leaf;
}

type Tree = {
  _root: ViewNode | null;
  _focusedLeaf: ViewLeaf | null;
  callbacks: { onLeafCreated(leaf: ViewLeaf): void };
};

/** What the fake buildLayout was asked to build, in order. */
export const built: { layout: LayoutNode; sessions: Map<string, PaneSession>; carried?: (paneId: string) => LeafOptions }[] = [];

/** Install the fakes on SplitViewTree; call in beforeEach. */
export function installFakeTree(): void {
  made.length = 0;
  built.length = 0;
  vi.spyOn(SplitViewTree.prototype, 'createLeaf').mockImplementation(function (this: SplitViewTree, sessionId, parent, shellPath = null, opts = {}) {
    const tree = this as unknown as Tree;
    const leaf = fakeLeaf(sessionId, opts, shellPath);
    parent.appendChild(leaf.container);
    if (tree._root === null) tree._root = leaf;
    tree.callbacks.onLeafCreated(leaf);
    return leaf;
  });
  vi.spyOn(SplitViewTree.prototype, 'buildLayout').mockImplementation(function (this: SplitViewTree, layout, sessions, _scrollback, _run, ...rest: unknown[]) {
    const tree = this as unknown as Tree;
    const carried = rest[0] as ((paneId: string) => LeafOptions) | undefined;
    built.push({ layout, sessions, carried });
    const build = (node: LayoutNode, parent: SplitNode | null): ViewNode => {
      if (node.type === 'pane') {
        const session = sessions.get(node.id)!;
        const leaf = fakeLeaf(session.sessionId, {
          paneId: node.id, startCwd: node.startCwd, command: node.command, cwd: node.cwd,
          failed: session.failed, ...(carried?.(node.id) ?? {}),
        }, node.shell);
        leaf.parent = parent;
        tree.callbacks.onLeafCreated(leaf);
        return leaf;
      }
      const split = { kind: 'split', direction: node.direction, sizes: [...node.sizes], children: [], dividers: [], container: document.createElement('div'), parent } as unknown as SplitNode;
      split.children = node.children.map((c) => build(c, split));
      return split;
    };
    tree._root = build(layout, null);
  });
}

/** A layout of panes p1..pn side by side, with shells sh1..shn. */
export function rowLayout(n: number): LayoutNode {
  const panes: LayoutNode[] = Array.from({ length: n }, (_, i) => ({
    type: 'pane', id: `p${i + 1}`, shell: `sh${i + 1}`, startCwd: null, cwd: `C:\\dir${i + 1}`, command: null,
  }));
  return n === 1 ? panes[0] : { type: 'split', direction: 'horizontal', sizes: normalizeSizes(Array(n).fill(1), n), children: panes };
}

export function setUpPage(): { root: HTMLElement; bar: HTMLElement } {
  document.body.innerHTML = '<div id="root"></div><div id="tabs"></div>';
  return { root: document.getElementById('root')!, bar: document.getElementById('tabs')! };
}
