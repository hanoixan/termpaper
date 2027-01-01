/**
 * A tab's panes: `SplitViewTree` holds them as a tree of splits and leaves (split-view-types.ts), and
 * splits, restores, moves, restarts and closes them, keeping which pane has the keyboard. A leaf is
 * made by split-view-leaf.ts, the tree's nodes sized and dragged by split-view-layout.ts, and a pane's
 * own keys and clipboard are split-view-keys.ts's.
 */
import { invoke } from './invoke';
import { getSettings } from './settings';
import { listShells, pickShell } from './shell-picker';
import { normalizeSizes } from './layout';
import { maximizeLayout, type MaxNode } from './maximize-layout';
import type { LayoutNode } from './layout';
import { openPaneConfig } from './pane-config';
import { focusedFrameOf, releaseFrameHold } from './frame-focus';
import type { PaneSession } from './failed-pane';
import { spawnSession } from './session';
import { arrowToDirection, PaneNavigator } from './pane-navigator';
import type { NavigationDirection } from './pane-navigator';
import type { MenuPlace } from './pane-menu';
import { nth } from './bounds';
import { edgeDirection, newPaneFirst } from './edge-split';
import type { Edge } from './edge-split';
import { warnWith } from './log';
import { pageChords } from './key-bindings';
import { runAppAction } from './app-actions';
import { buildLeaf, dimsForBox, minPanePx, type LeafHost } from './split-view-leaf';
import type { ScreenRule } from './terminal-screen';
import { showLeafMenu } from './split-view-menu';
import { PaneRestarts } from './split-view-restart';
import {
  applyLayout, collectLeaves, createDivider, DIVIDER_PX, edgeMinShare, findFirstLeaf, findNeighbor, keepShownSizes, replaceChild, resizeInDirection,
  wireDivider as wireDividerDrag,
} from './split-view-layout';
import { bindingFromPage, handleKeyAccelerator, handleMiniSplitKey, type PaneKeyHost } from './split-view-keys';
import {
  capturePane, disposeLeafParts, equalSizes, restoredLeafOptions,
  type LeafOptions, type SplitNode, type SplitPlace, type SplitViewCallbacks, type ViewLeaf, type ViewNode
} from './split-view-types';

export {
  capturePane, paneHistory,
  type LeafOptions, type SplitNode, type SplitViewCallbacks, type ViewLeaf, type ViewNode,
} from './split-view-types';

/** A tab's tree as Maximize Focused Pane's layout reads it: each pane with its least size. */
function maxNode(node: ViewNode): MaxNode {
  if (node.kind === 'leaf') {
    const min = minPanePx(node, getSettings().minUnfocusedPaneSize);
    return { kind: 'leaf', id: node.paneId, minW: min.w, minH: min.h };
  }
  return { kind: 'split', direction: node.direction, sizes: node.sizes, children: node.children.map(maxNode) };
}

// ---------------------------------------------------------------------------
// SplitViewTree
// ---------------------------------------------------------------------------

export class SplitViewTree {
  private rootContainer: HTMLElement;
  private callbacks: SplitViewCallbacks;
  private _root: ViewNode | null = null;
  private __focusedLeaf: ViewLeaf | null = null;
  private _heldArrows = new Set<string>();
  private _pickingShell = false;
  private __focusedIframeId: string | null = null;
  /** Maximize Focused Pane, on in this tab (the window's setting: TabManager). */
  private _maximize = false;
  /** Panes whose screen has been set by `screenRule` (or came with them): kept from then on in the mode. */
  private screened = new WeakSet<ViewLeaf>();
  /** What the tree listens with on the window and the document, until it is disposed. */
  private listening = new AbortController();
  /** Where Alt+Arrow goes: panes' terminals and items, and past the tab's edge (see PaneNavigator). */
  private navigator = new PaneNavigator<ViewLeaf>({
    neighbor: (leaf, direction) => this.findNeighbor(leaf, direction),
    focus: (leaf, item, entering) => {
      if (item === null) {
        this._focusedIframeId = null;
        this._focusedLeaf = leaf;
        leaf.terminal.focus();
        return;
      }
      if (entering) {
        this._focusedIframeId = null;
        this._focusedLeaf = leaf;
      }
      this._focusedIframeId = item;
      leaf.segmentManager.focusIframe(item);
    },
    edge: (direction) => {
      // Leaving an item: none has the keyboard now.
      if (this._focusedIframeId !== null) this._focusedIframeId = null;
      this.onEdgeNavigation?.(direction);
    },
  });

  private get _focusedLeaf(): ViewLeaf | null { return this.__focusedLeaf; }
  private set _focusedLeaf(leaf: ViewLeaf | null) {
    const changed = this.__focusedLeaf !== leaf;
    if (changed) {
      this.__focusedLeaf?.container.classList.remove('split-view-leaf-focused');
    }
    this.__focusedLeaf = leaf;
    this.updateFocusHighlight();
    this.applyMaximize();
    // Maximize Focused Pane: the pane given focus fits its box now, even where its box did not change.
    if (changed && this._maximize) leaf?.fit();
    if (changed) this.callbacks.onFocusedLeafChanged(leaf);
  }

  /** Maximize Focused Pane (the tab's This Tab setting): on, the focused pane is shown as large as the others allow. */
  get maximizeFocused(): boolean { return this._maximize; }

  /** Maximize Focused Pane on or off: the sizes shown are worked out again, and resizing is locked while it is on. */
  setMaximizeFocused(on: boolean): void {
    if (on === this._maximize) return;
    this._maximize = on;
    this.rootContainer.classList.toggle('split-view-locked', on);
    this.applyMaximize();
    // Every screen as the mode now says: off, each fits its box again; on, the focused one fits.
    for (const leaf of this.getAllLeaves()) leaf.fit();
  }

  /**
   * The sizes each split shows: with Maximize Focused Pane on, the focused pane as large as the other panes'
   * minimums allow (maximize-layout.ts); off, the user's. The user's sizes are never changed here.
   */
  applyMaximize(): void {
    const root = this._root;
    const focused = this.__focusedLeaf;
    const box = { w: this.rootContainer.clientWidth, h: this.rootContainer.clientHeight };
    // A hidden tab has no area: its shown sizes stay as they were, so showing it again resizes nothing.
    if (this._maximize && (box.w <= 0 || box.h <= 0)) return;
    const on = this._maximize && root?.kind === 'split' && focused !== null;
    const shown = on && root ? maximizeLayout(maxNode(root), focused.paneId, box.w, box.h, DIVIDER_PX) : [];
    let k = 0;
    const visit = (node: ViewNode | null): void => {
      if (!node || node.kind !== 'split') return;
      const want = on ? shown[k++] : undefined;
      if (String(want) !== String(node.shown)) {
        node.shown = want;
        applyLayout(node);
      }
      node.children.forEach(visit);
    };
    visit(root);
  }

  private get _focusedIframeId(): string | null { return this.__focusedIframeId; }
  private set _focusedIframeId(id: string | null) {
    this.__focusedIframeId = id;
    this.__focusedLeaf?.segmentManager.setFocusedIframe(id);
    this.updateFocusHighlight();
  }

  private updateFocusHighlight(): void {
    const leaf = this.__focusedLeaf;
    if (leaf) {
      leaf.container.classList.toggle('split-view-leaf-focused', this.__focusedIframeId === null);
    }
  }

  onEdgeNavigation: ((direction: NavigationDirection) => void) | null = null;
  onCloseLastPane: (() => void) | null = null;
  /** "Save Window as Preset…" was chosen in the pane menu at (x, y). */
  onSavePreset: ((x: number, y: number) => void) | null = null;
  /** "Save Tab as Template…" was chosen in the pane menu at (x, y). */
  onSaveTemplate: ((x: number, y: number) => void) | null = null;
  /** The left button pressed on a pane's bar (not its gear): a drag of the pane may start (pane-drag.ts). */
  onHeaderPress: ((leaf: ViewLeaf, e: MouseEvent) => void) | null = null;

  clearFocusHighlight(): void {
    this.__focusedLeaf?.container.classList.remove('split-view-leaf-focused');
    this.__focusedLeaf?.segmentManager.setFocusedIframe(null);
  }

  get root(): ViewNode | null {
    return this._root;
  }

  get focusedLeaf(): ViewLeaf | null {
    return this.__focusedLeaf;
  }

  constructor(rootContainer: HTMLElement, callbacks: SplitViewCallbacks) {
    this.rootContainer = rootContainer;
    this.callbacks = callbacks;
    // The tab's area resized (the window, its bar): Maximize Focused Pane's sizes are worked out again.
    if (typeof ResizeObserver !== 'undefined') {
      const area = new ResizeObserver(() => { if (this._maximize) this.applyMaximize(); });
      area.observe(rootContainer);
      this.listening.signal.addEventListener('abort', () => area.disconnect());
    }

    window.addEventListener('message', (event) => {
      const { type, name, data } = event.data ?? {};
      // Only from the page the user is typing into: any page can post this, at load or from a timer,
      // to move the keyboard to another item (its own fake prompt), resize panes or go full screen (RFC 11.3).
      if (type === 'termpaper' && name === '_nav_key' && focusedFrameOf(event.source)) {
        releaseFrameHold(); // the user's key moves the keyboard: no hold brings it back
        this.handleIframeNavKey(event.source as Window, data?.key, data?.shiftKey);
      }
      // A page asks which keys are Termpaper's (the pages' runtime), or pressed one of them.
      if (type === 'termpaper' && name === '_keys_please' && event.source) {
        (event.source as Window).postMessage({ type: 'termpaper', name: '_keys', data: pageChords() }, '*');
      }
      if (type === 'termpaper' && name === '_bound_key' && typeof data?.chord === 'string' && focusedFrameOf(event.source)) {
        releaseFrameHold();
        const owner = this.getAllLeaves().map((leaf) => ({ leaf, id: leaf.segmentManager.findIframeIdByWindow(event.source as Window) })).find((o) => o.id);
        if (owner) this.bindingFromPage(owner.leaf, owner.id, data.chord);
      }
    }, { signal: this.listening.signal });
  }

  /** What a pane's keys do in this tree (split-view-keys.ts). */
  private readonly keyHost: PaneKeyHost = {
    showPaneMenuOf: (leaf, place, keyboard) => this.showPaneMenuOf(leaf, place, keyboard),
    openPaneSettings: (leaf) => this.openPaneSettings(leaf),
    closePane: (leaf) => this.closePane(leaf),
    requestSplit: (leaf, direction) => this.requestSplit(leaf, direction),
    resizeInDirection: (leaf, direction) => this.resizeInDirection(leaf, direction),
    move: (leaf, iframeId, direction) => this.navigator.move(leaf, iframeId, direction),
    heldArrows: this._heldArrows,
  };

  /** What a new leaf needs of this tree (split-view-leaf.ts). */
  private readonly leafHost: LeafHost = (() => {
    const tree = this;
    return {
      get callbacks() { return tree.callbacks; },
      get onHeaderPress() { return tree.onHeaderPress; },
      setFocusedLeaf: (leaf) => { this._focusedLeaf = leaf; },
      setFocusedIframe: (id) => { this._focusedIframeId = id; },
      handleKeyAccelerator: (event, leaf) => this.handleKeyAccelerator(event, leaf),
      handleMiniSplitKey: (event, leaf) => this.handleMiniSplitKey(event, leaf),
      startDefaultShell: (placeholder) => this.startDefaultShell(placeholder),
      showPaneMenuOf: (leaf, place, keyboard) => this.showPaneMenuOf(leaf, place, keyboard),
      openPaneSettings: (leaf) => this.openPaneSettings(leaf),
      edgeMinShare: (leaf, edge) => this.edgeMinShare(leaf, edge),
      requestEdgeSplit: (leaf, edge, share) => this.requestEdgeSplit(leaf, edge, share),
      adopt: (leaf) => {
        if (this._root === null) {
          this._root = leaf;
        }
        this._focusedLeaf = leaf;
        this.callbacks.onLeafCreated(leaf);
      },
      screenRule: (leaf) => this.screenRule(leaf),
      paneZoomed: () => { if (this._maximize) this.applyMaximize(); },
    };
  })();

  /** A new pane's leaf in `parentContainer`, its session `sessionId` running `shellPath` (split-view-leaf.ts). */
  createLeaf(sessionId: string, parentContainer: HTMLElement, shellPath: string | null = null, opts: LeafOptions = {}): ViewLeaf {
    const leaf = buildLeaf(this.leafHost, sessionId, parentContainer, shellPath, opts);
    // Its shell's screen came with it (a restart's, a reload's): it is its own already.
    if (opts.carriedScrollback && opts.carriedSize) this.screened.add(leaf);
    return leaf;
  }

  /**
   * How `leaf`'s screen follows its box: fitted with Maximize Focused Pane off and while it has focus; else
   * kept, grown only (screen-rule.ts). The first time it is kept, unless its screen came with it, it starts
   * from the screen its box has with the mode off (the user's sizes), never the minimum.
   */
  screenRule(leaf: ViewLeaf): ScreenRule {
    if (!this._maximize || leaf === this.__focusedLeaf) {
      this.screened.add(leaf);
      return { fitting: true };
    }
    if (this.screened.has(leaf)) return { fitting: false };
    this.screened.add(leaf);
    const box = this.plainBox(leaf);
    const base = box ? dimsForBox(leaf, box.w, box.h) : null;
    return base ? { fitting: false, base } : { fitting: false };
  }

  /** `leaf`'s box in px with the user's sizes (Maximize Focused Pane off), or null outside this tree. */
  private plainBox(leaf: ViewLeaf): { w: number; h: number } | null {
    const path: ViewNode[] = [];
    for (let n: ViewNode | null = leaf; n; n = n.parent) path.unshift(n);
    if (path[0] !== this._root) return null;
    let w = this.rootContainer.clientWidth;
    let h = this.rootContainer.clientHeight;
    for (let i = 0; i + 1 < path.length; i++) {
      const split = path[i] as SplitNode;
      const index = split.children.indexOf(path[i + 1]!);
      const total = split.sizes.reduce((a, b) => a + b, 0) || 1;
      const share = nth(split.sizes, index) / total;
      // As the page draws it (split-view-layout.ts applyLayout): its share, less its part of the dividers.
      const part = (DIVIDER_PX * (split.children.length - 1)) / split.children.length;
      if (split.direction === 'vertical') w = w * share - part;
      else h = h * share - part;
    }
    return { w, h };
  }

  /**
   * Ask which shell the new pane should run, defaulting to this pane's, then
   * split, the new pane at `place`. Escape or a click elsewhere cancels without splitting.
   */
  async requestSplit(leaf: ViewLeaf, direction: 'horizontal' | 'vertical', place: SplitPlace = {}): Promise<ViewLeaf | null> {
    if (this._pickingShell) return null;
    this._pickingShell = true;
    try {
      const shells = await listShells();
      if (shells.length === 0) return await this.split(leaf, direction, leaf.shellPath, place);
      const choice = await pickShell(leaf.container, shells, leaf.shellPath, 'New pane: terminal type');
      if (!choice) {
        leaf.terminal.focus();
        return null;
      }
      return await this.split(leaf, direction, choice.path, place);
    } finally {
      this._pickingShell = false;
    }
  }

  /**
   * A pull from `edge` of the pane, released: which shell is asked, as for a split from the menu, then
   * the new pane goes on that side (`edgeSplit`). Escape in the shell list makes nothing.
   */
  requestEdgeSplit(leaf: ViewLeaf, edge: Edge, share: number): Promise<ViewLeaf | null> {
    return this.requestSplit(leaf, edgeDirection(edge), edgePlace(leaf, edge, share));
  }

  /**
   * A new pane on `edge`'s side of the pane, `share` of the pane's place, running `shellPath` (by
   * default the pane's) in the pane's folder.
   */
  edgeSplit(leaf: ViewLeaf, edge: Edge, share: number, shellPath: string | null = leaf.shellPath): Promise<ViewLeaf> {
    return this.split(leaf, edgeDirection(edge), shellPath, edgePlace(leaf, edge, share));
  }

  async split(leaf: ViewLeaf, direction: 'horizontal' | 'vertical', shellPath: string | null = leaf.shellPath, place: SplitPlace = {}): Promise<ViewLeaf> {
    const paneId = crypto.randomUUID();
    const cwd = place.cwd ?? null;
    const { sessionId: newSessionId } = await spawnSession(shellPath, { paneId, cwd });
    const share = place.share ?? 0.5;

    const parent = leaf.parent;

    // Same direction as parent → insert as sibling
    if (parent && parent.direction === direction) {
      // A pull sizes the new pane as it was seen: the sizes shown become the user's, as a divider's drag makes them.
      if (place.share !== undefined && !this._maximize) keepShownSizes(parent);
      const idx = parent.children.indexOf(leaf);
      const size = nth(parent.sizes, idx);
      const newSize = size * share;

      const divider = createDivider(direction);

      const newLeaf = this.createLeaf(newSessionId, parent.container, shellPath, { paneId, cwd });
      // Position in DOM: leaf.container, then divider, then newLeaf.container (or the other way round)
      if (place.first) leaf.container.before(newLeaf.container, divider);
      else leaf.container.after(divider, newLeaf.container);

      newLeaf.parent = parent;

      // Insert into arrays after (or at) idx
      const at = place.first ? idx : idx + 1;
      parent.children.splice(at, 0, newLeaf);
      parent.sizes.splice(idx, 1, ...(place.first ? [newSize, size - newSize] : [size - newSize, newSize]));
      if (getSettings().equalizePanes && place.share === undefined) parent.sizes = equalSizes(parent.children.length);
      parent.dividers.splice(idx, 0, divider);

      applyLayout(parent);
      this.wireDivider(parent, divider);

      requestAnimationFrame(() => newLeaf.terminal.focus());
      return newLeaf;
    }

    // Another direction, or the pane is the root: the pane and the new one in a split of their own.
    const splitContainer = document.createElement('div');
    splitContainer.className = `split-container ${direction}`;

    const divider = createDivider(direction);

    // Replace leaf's container in the DOM with the split container
    const parentEl = leaf.container.parentElement!;
    parentEl.replaceChild(splitContainer, leaf.container);

    // Reparent existing leaf as first child
    splitContainer.appendChild(leaf.container);
    splitContainer.appendChild(divider);

    // Create new leaf as second child (or first)
    const newLeaf = this.createLeaf(newSessionId, splitContainer, shellPath, { paneId, cwd });
    if (place.first) splitContainer.prepend(newLeaf.container, divider);

    const splitNode: SplitNode = {
      kind: 'split',
      direction,
      children: place.first ? [newLeaf, leaf] : [leaf, newLeaf],
      sizes: place.first ? [share, 1 - share] : [1 - share, share],
      dividers: [divider],
      container: splitContainer,
      parent: parent,
    };

    leaf.parent = splitNode;
    newLeaf.parent = splitNode;

    if (this._root === leaf) {
      this._root = splitNode;
    } else if (parent) {
      replaceChild(parent, leaf, splitNode);
    }

    applyLayout(splitNode);
    this.wireDivider(splitNode, divider);

    requestAnimationFrame(() => newLeaf.terminal.focus());
    return newLeaf;
  }

  /** The tree as saved in session and preset files. */
  captureLayout(): LayoutNode | null {
    const capture = (node: ViewNode): LayoutNode => node.kind === 'leaf'
      ? capturePane(node)
      : { type: 'split', direction: node.direction, sizes: normalizeSizes(node.sizes, node.children.length), children: node.children.map(capture) };
    return this._root ? capture(this._root) : null;
  }

  /**
   * Build an empty tree from a saved layout. Every pane's session must already
   * be spawned, in `sessions` by pane id (a failed one becomes a placeholder);
   * `scrollback` holds saved history by pane id. `carried` adds to a pane's
   * options (a tab torn off from another window).
   */
  buildLayout(layout: LayoutNode, sessions: Map<string, PaneSession>, scrollback: Record<string, string>, runCommands: boolean, carried?: (paneId: string) => LeafOptions): void {
    this._root = this.buildNode(layout, this.rootContainer, null, sessions, scrollback, runCommands, carried);
  }

  /** A saved layout's node built in `parentEl` under `parent` (`buildLayout`, `insertLayoutAt`). */
  private buildNode(node: LayoutNode, parentEl: HTMLElement, parent: SplitNode | null, sessions: Map<string, PaneSession>, scrollback: Record<string, string>, runCommands: boolean, carried?: (paneId: string) => LeafOptions): ViewNode {
    if (node.type === 'pane') {
      const session = sessions.get(node.id)!;
      const leaf = this.createLeaf(session.sessionId, parentEl, node.shell, {
        ...restoredLeafOptions(node, session, scrollback[node.id] ?? null, runCommands),
        ...(carried?.(node.id) ?? {}),
      });
      leaf.parent = parent;
      return leaf;
    }
    const container = document.createElement('div');
    container.className = `split-container ${node.direction}`;
    parentEl.appendChild(container);
    const split: SplitNode = { kind: 'split', direction: node.direction, children: [], sizes: [...node.sizes], dividers: [], container, parent };
    node.children.forEach((child, i) => {
      if (i > 0) {
        const divider = createDivider(node.direction);
        container.appendChild(divider);
        split.dividers.push(divider);
      }
      split.children.push(this.buildNode(child, container, split, sessions, scrollback, runCommands, carried));
    });
    applyLayout(split);
    for (const divider of split.dividers) this.wireDivider(split, divider);
    return split;
  }

  /**
   * A dropped tab's or pane's layout (`layout`, its sessions in `sessions` by pane id, `carried` adding to each
   * pane's options as `buildLayout` takes them) put in the half of pane `target` on its `edge` side: the pane
   * keeps the other half, and what came keeps its own splits, in proportion, within its half. Its pane
   * `focusPaneId` (else its first) takes the keyboard. Its leaves, in order.
   */
  insertLayoutAt(target: ViewLeaf, edge: Edge, layout: LayoutNode, sessions: Map<string, PaneSession>, carried?: (paneId: string) => LeafOptions, focusPaneId?: string | null): ViewLeaf[] {
    // Built in the page beside the pane (a terminal is opened in the page), then moved to its place.
    const holder = document.createElement('div');
    holder.className = 'split-view-holder';
    (target.container.parentElement ?? this.rootContainer).appendChild(holder);
    let node: ViewNode;
    try {
      node = this.buildNode(layout, holder, null, sessions, {}, false, carried);
      this.insertNodeAt(target, edge, node);
    } finally {
      holder.remove();
    }
    const leaves: ViewLeaf[] = [];
    collectLeaves(node, leaves);
    const focus = leaves.find((l) => l.paneId === focusPaneId) ?? leaves[0];
    if (focus) {
      this._focusedIframeId = null;
      this._focusedLeaf = focus;
      requestAnimationFrame(() => focus.terminal.focus());
    }
    return leaves;
  }

  /**
   * Pane `leaf` moved, as it is (its terminal and session kept), to the half of pane `target` (of this tree) on
   * its `edge` side; the gap it leaves closes, as when a pane is removed. False, and nothing moves, where
   * `target` is `leaf` itself or either is not in this tree.
   */
  moveLeaf(leaf: ViewLeaf, target: ViewLeaf, edge: Edge): boolean {
    if (leaf === target) return false;
    const leaves = this.getAllLeaves();
    if (!leaves.includes(leaf) || !leaves.includes(target)) return false;
    leaf.container.remove();
    this.closeGap(leaf, false);
    leaf.container.style.flex = '';
    this.insertNodeAt(target, edge, leaf);
    this._focusedIframeId = null;
    this._focusedLeaf = leaf;
    requestAnimationFrame(() => leaf.terminal.focus());
    return true;
  }

  /**
   * Pane `leaf` taken out of the tree, its session kept (it went to another tab or window, carried there):
   * what it held in this window is released, and the gap it leaves closes, as when a pane is removed.
   */
  takeOutLeaf(leaf: ViewLeaf): void {
    disposeLeafParts(leaf);
    this.callbacks.onLeafRemoved(leaf);
    this.closeGap(leaf, true);
  }

  /**
   * `node` (not in the tree) put in the half of `target` on its `edge` side: beside it in its split where that
   * split goes the same way (`target`'s share halved between them), else with it in a split of its own, half
   * each.
   */
  private insertNodeAt(target: ViewLeaf, edge: Edge, node: ViewNode): void {
    const direction = edgeDirection(edge);
    const first = newPaneFirst(edge);
    const parent = target.parent;
    const divider = createDivider(direction);
    if (parent && parent.direction === direction) {
      const idx = parent.children.indexOf(target);
      const size = nth(parent.sizes, idx);
      if (first) target.container.before(node.container, divider);
      else target.container.after(divider, node.container);
      node.parent = parent;
      parent.children.splice(first ? idx : idx + 1, 0, node);
      parent.sizes.splice(idx, 1, size / 2, size / 2);
      if (getSettings().equalizePanes) parent.sizes = equalSizes(parent.children.length);
      parent.shown = undefined;
      parent.dividers.splice(idx, 0, divider);
      applyLayout(parent);
      this.wireDivider(parent, divider);
      return;
    }
    const container = document.createElement('div');
    container.className = `split-container ${direction}`;
    target.container.replaceWith(container);
    container.append(...(first ? [node.container, divider, target.container] : [target.container, divider, node.container]));
    const split: SplitNode = {
      kind: 'split', direction, children: first ? [node, target] : [target, node], sizes: [0.5, 0.5], dividers: [divider], container, parent,
    };
    target.parent = split;
    node.parent = split;
    if (this._root === target) this._root = split;
    else if (parent) {
      replaceChild(parent, target, split);
      applyLayout(parent);
    }
    applyLayout(split);
    this.wireDivider(split, divider);
  }

  /** Restarts of the tree's panes (split-view-restart.ts). */
  private readonly restarts = new PaneRestarts({
    has: (leaf) => this.getAllLeaves().includes(leaf),
    createLeaf: (sessionId, parentContainer, shellPath, opts) => this.createLeaf(sessionId, parentContainer, shellPath, opts),
    replaceLeaf: (leaf, made) => this.replaceLeaf(leaf, made),
  });

  /** Enter in a placeholder pane (its shell failed to start): the default shell started in its place. */
  private startDefaultShell(placeholder: ViewLeaf): Promise<void> {
    return this.restarts.startDefaultShell(placeholder);
  }

  /**
   * Start `shellPath` in the pane in place of its shell (Pane settings' Shell), its history kept
   * (`keepHistory`) or cleared. The new pane, or null if the shell could not start or the pane went meanwhile.
   */
  restartPane(leaf: ViewLeaf, shellPath: string | null, keepHistory: boolean): Promise<ViewLeaf | null> {
    return this.restarts.restartPane(leaf, shellPath, keepHistory);
  }

  /** The pane menu's Restart Pane: its shell started again as a restart of the app would (split-view-restart.ts). */
  restorePane(leaf: ViewLeaf): Promise<ViewLeaf | null> {
    return this.restarts.restorePane(leaf);
  }

  /** `leaf` replaced by `made` (a new leaf of the same pane) in the tree, in its place, and given the keyboard. */
  private replaceLeaf(leaf: ViewLeaf, made: ViewLeaf): void {
    leaf.container.before(made.container);
    made.parent = leaf.parent;
    if (this._root === leaf) this._root = made;
    else if (leaf.parent) replaceChild(leaf.parent, leaf, made);
    disposeLeafParts(leaf);
    this.callbacks.onLeafRemoved(leaf);
    if (made.parent) applyLayout(made.parent);
    this._focusedLeaf = made;
    requestAnimationFrame(() => made.terminal.focus());
  }

  /** Make the pane with this id the focused one, if it is in this tree. */
  focusPane(paneId: string): void {
    const leaf = this.getAllLeaves().find((l) => l.paneId === paneId);
    if (leaf) this._focusedLeaf = leaf;
  }

  /** Close a pane as the user does: remove it, or close the tab if it is the last one. */
  closePane(leaf: ViewLeaf): void {
    if (this._root !== leaf || leaf.parent !== null) {
      this.removeLeaf(leaf);
    } else if (this.onCloseLastPane) {
      this.onCloseLastPane();
    }
  }

  removeLeaf(leaf: ViewLeaf): void {
    this.disposeLeaf(leaf);
    this.closeGap(leaf, true);
  }

  /**
   * The place of `leaf`, gone from the page, closed in the tree: its neighbor takes its share, and a split
   * left with one child gives its place to that child. With `refocus`, the pane next to it takes the keyboard.
   */
  private closeGap(leaf: ViewLeaf, refocus: boolean): void {
    const parent = leaf.parent;
    if (!parent) {
      // Was the only leaf
      this._root = null;
      return;
    }

    const idx = parent.children.indexOf(leaf);
    const N = parent.children.length;

    // The neighbor that takes the leaf's size, and the divider between them.
    const into = idx < N - 1 ? idx + 1 : idx - 1; // not last child: the one to the right; else to the left
    const dividerIdx = Math.min(idx, into);
    nth(parent.dividers, dividerIdx).remove();
    parent.dividers.splice(dividerIdx, 1);
    parent.sizes[into] = nth(parent.sizes, into) + nth(parent.sizes, idx);

    parent.children.splice(idx, 1);
    parent.sizes.splice(idx, 1);
    if (getSettings().equalizePanes) parent.sizes = equalSizes(parent.children.length);

    // The pane that takes the keyboard, found before a collapse.
    let focusNode: ViewNode;

    // Collapse if only 1 child remains
    if (parent.children.length === 1) {
      const survivor = nth(parent.children, 0);
      survivor.parent = parent.parent;

      const survivorContainer = survivor.container;
      survivorContainer.style.flex = '';
      parent.container.replaceWith(survivorContainer);

      if (this._root === parent) {
        this._root = survivor;
      } else if (parent.parent) {
        replaceChild(parent.parent, parent, survivor);
        applyLayout(parent.parent);
      }

      focusNode = survivor;
    } else {
      // Re-layout remaining children
      applyLayout(parent);
      focusNode = nth(parent.children, Math.min(idx, parent.children.length - 1));
    }

    const firstLeaf = refocus ? this.findFirstLeaf(focusNode) : null;
    if (firstLeaf) {
      this._focusedLeaf = firstLeaf;
      requestAnimationFrame(() => firstLeaf.terminal.focus());
    }
  }

  /** Close every pane, and its session: the tab is closing. */
  dispose(): void {
    this.listening.abort();
    if (this._root) {
      this.disposeNode(this._root);
      this._root = null;
    }
    this._focusedLeaf = null;
  }

  /** Release everything the tree holds in this window, keeping every pane's session (they go with the tab). */
  detach(): void {
    this.listening.abort();
    for (const leaf of this.getAllLeaves()) disposeLeafParts(leaf);
  }


  // -------------------------------------------------------------------------
  // Keyboard accelerators (split-view-keys.ts)
  // -------------------------------------------------------------------------

  /** A key in a pane's terminal: true when it was one of the pane's own and goes no further. */
  handleKeyAccelerator(event: KeyboardEvent, leaf: ViewLeaf): boolean {
    return handleKeyAccelerator(this.keyHost, event, leaf);
  }

  /** A key in the mini split while the pane is scrolled back: true when it was handled here. */
  private handleMiniSplitKey(event: KeyboardEvent, leaf: ViewLeaf): boolean {
    return handleMiniSplitKey(this.keyHost, event, leaf);
  }

  /** A key Termpaper's bindings take from a pane's page (the pages' runtime sent it): done for `leaf`. */
  bindingFromPage(leaf: ViewLeaf, iframeId: string | null, chord: string): void {
    bindingFromPage(this.keyHost, leaf, iframeId, chord);
  }


  private handleIframeNavKey(source: Window, key: string, shiftKey?: boolean): void {
    // Find which leaf owns this iframe: every tab's tree hears the message, and only the owner's acts.
    let ownerLeaf: ViewLeaf | null = null;
    let iframeId: string | null = null;
    const leaves = this.getAllLeaves();
    for (const leaf of leaves) {
      iframeId = leaf.segmentManager.findIframeIdByWindow(source);
      if (iframeId) { ownerLeaf = leaf; break; }
    }
    if (!ownerLeaf || !iframeId) return;

    // Alt+F11 in a page: the window's Maximize (main.ts), as the action itself, so it does not depend on
    // Alt+F11 still being its key.
    if (key === 'F11') {
      runAppAction('toggleMaximized');
      return;
    }

    const dir = arrowToDirection(key);
    if (!dir) return;

    if (shiftKey) {
      // Alt+Shift+Arrow in a page: the pane grows that way.
      this.resizeInDirection(ownerLeaf, dir);
      return;
    }
    this.navigator.move(ownerLeaf, iframeId, dir);
  }

  public getAllLeaves(): ViewLeaf[] {
    const result: ViewLeaf[] = [];
    if (this._root) collectLeaves(this._root, result);
    return result;
  }

  /** The pane beside `leaf` toward `direction`, or null at the tab's edge. */
  findNeighbor(leaf: ViewLeaf, direction: NavigationDirection): ViewLeaf | null {
    return findNeighbor(leaf, direction);
  }

  /** `leaf` grown toward `direction` (Alt+Shift+Arrow): false if it cannot grow. */
  resizeInDirection(leaf: ViewLeaf, direction: NavigationDirection): boolean {
    // Locked while Maximize Focused Pane is on: what shows is not the user's sizes.
    if (this._maximize) return false;
    return resizeInDirection(leaf, direction);
  }

  /** The least share of the pane a pull from `edge` gives the new pane (split-view-layout.ts). */
  edgeMinShare(leaf: ViewLeaf, edge: Edge): number {
    return edgeMinShare(leaf, edge);
  }

  /** The first leaf under `node`. */
  findFirstLeaf(node: ViewNode): ViewLeaf | null {
    return findFirstLeaf(node);
  }


  // -------------------------------------------------------------------------
  // Private helpers
  // -------------------------------------------------------------------------

  /** `leaf`'s Pane Settings, slid in at its right under its bar (pane-config.ts). */
  private openPaneSettings(leaf: ViewLeaf): void {
    openPaneConfig(leaf, {
      restart: (shell, keepHistory) => this.restartPane(leaf, shell, keepHistory),
      background: () => leaf.backdrop.background,
      setBackground: (own) => leaf.backdrop.set(own, getSettings()),
    })
      .catch(warnWith('split', 'Could not open the pane settings:'));
  }

  /** The pane menu of `leaf`, at `place`; with the keyboard in it when a key opened it (split-view-menu.ts). */
  private showPaneMenuOf(leaf: ViewLeaf, place: MenuPlace, keyboard = false): void {
    showLeafMenu({
      requestSplit: (l, direction) => this.requestSplit(l, direction),
      removable: (l) => this._root !== l || l.parent !== null,
      removeLeaf: (l) => this.removeLeaf(l),
      restorePane: (l) => this.restorePane(l),
      openPaneSettings: (l) => this.openPaneSettings(l),
      onSaveTemplate: this.onSaveTemplate,
      onSavePreset: this.onSavePreset,
    }, leaf, place, keyboard);
  }

  /** Dragging `divider` resizes the two children of `node` beside it (split-view-layout.ts). */
  private wireDivider(node: SplitNode, divider: HTMLElement): void {
    wireDividerDrag(node, divider, this.listening.signal, (leaf) => this.removeLeaf(leaf), () => this._maximize);
  }


  private disposeLeaf(leaf: ViewLeaf): void {
    invoke('close_session', { sessionId: leaf.sessionId }).catch(warnWith('session', 'close_session failed:'));
    // Closed: its older scrollback on disk goes with it.
    leaf.scrollbackStore?.deleteFile().catch(warnWith('scrollback', 'Could not delete the scrollback store:'));
    disposeLeafParts(leaf);
    this.callbacks.onLeafRemoved(leaf);
  }

  private disposeNode(node: ViewNode): void {
    if (node.kind === 'leaf') {
      this.disposeLeaf(node);
    } else {
      for (const child of node.children) {
        this.disposeNode(child);
      }
    }
  }
}

/** Where a pull from `edge` of `leaf` puts the new pane: on that side, `share` of the pane's place, in the pane's folder. */
function edgePlace(leaf: ViewLeaf, edge: Edge, share: number): SplitPlace {
  return { first: newPaneFirst(edge), share, cwd: leaf.cwd ?? leaf.startCwd };
}
