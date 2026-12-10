/**
 * The dev harness's half of tabs and panes dragged into panes (harness/checks/pane-drag.json), through the
 * page's own mouse events, with no window focused: a press on the tab or the pane's bar, moves, and a release,
 * as a mouse gives them; what follows the release is the app's own (pane-drag.ts, tab-drag.ts, tab-manager.ts).
 * Across windows, Rust's `pane.dropOnWindow` asks the window dropped on where to drop (`pane.dropPoint`), then
 * the window dragged from to drag there (`pane.dragTo` with a screen point).
 */

import type { Tabs } from './bridge';
import type { SplitNode, ViewLeaf } from '../split-view';
import { bufferText, pause } from '../harness/wait';
import { SPRING_MS } from '../tab-manager';

type Params = Record<string, unknown>;

export function strip(): HTMLElement {
  const el = document.getElementById('titlebar-tabs');
  if (!el) throw new Error('no tab strip');
  return el;
}

const index = (v: unknown, name: string): number | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) throw new Error(`${name} is not an index`);
  return v;
};

/** The shown tab's panes, in order. */
function shownLeaves(tabs: Tabs): ViewLeaf[] {
  const id = tabs.activeTab;
  return (id ? tabs.treeOf(id)?.getAllLeaves() : undefined) ?? [];
}

/** Pane `pane` of the shown tab. */
function shownLeaf(tabs: Tabs, pane: number): ViewLeaf {
  const leaf = shownLeaves(tabs)[pane];
  if (!leaf) throw new Error(`the shown tab has no pane ${pane}`);
  return leaf;
}

/** A point of this page for edge `edge` (left, right, top, bottom) of `box`, in the middle of that slice; or its middle. */
function pointIn(box: DOMRect, edge: unknown): { x: number; y: number } {
  const mid = { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  switch (edge) {
    case 'left': return { x: box.left + box.width * 0.08, y: mid.y };
    case 'right': return { x: box.right - box.width * 0.08, y: mid.y };
    case 'top': return { x: mid.x, y: box.top + box.height * 0.08 };
    case 'bottom': return { x: mid.x, y: box.bottom - box.height * 0.08 };
    case 'center': case undefined: return mid;
    default: throw new Error(`edge is left, right, top, bottom or center, not ${String(edge)}`);
  }
}

/**
 * Where `to` is in this page: `{ pane, edge }`, the middle of that slice of pane `pane` of the shown tab (edge
 * `center`, its middle); `{ before }`, the strip over the left quarter of tab `before` (past the last: just past
 * its end); `{ x, y }` as given.
 */
function targetPoint(tabs: Tabs, to: Params): { x: number; y: number } {
  const pane = index(to.pane, 'pane');
  if (pane !== undefined) return pointIn(shownLeaf(tabs, pane).container.getBoundingClientRect(), to.edge);
  const before = index(to.before, 'before');
  if (before !== undefined) return stripPoint(before);
  if (typeof to.x === 'number' && typeof to.y === 'number') return { x: to.x, y: to.y };
  throw new Error('to is { pane, edge }, { before } or { x, y }');
}

/**
 * The strip over the left quarter of tab `before` (so a tab dropped there goes before it), or with `before`
 * past the last tab, just past its end.
 */
export function stripPoint(before: number): { x: number; y: number } {
  const s = strip();
  const all = [...s.querySelectorAll<HTMLElement>('.titlebar-tab')];
  const sr = s.getBoundingClientRect();
  const tab = all[before]?.getBoundingClientRect();
  const last = all[all.length - 1]?.getBoundingClientRect();
  return { x: tab ? tab.left + tab.width / 4 : Math.min(sr.right - 2, (last?.right ?? sr.left) + 8), y: sr.top + sr.height / 2 };
}

/**
 * What this page has shown of a drag from another window since `watchMarks` began: the edge of a pane's half
 * it showed last (null for none), and whether the strip's marker showed. A drag's marks come and go between
 * the harness's calls, so they are watched as they change.
 */
let marks: { edge: string | null; placeholder: boolean } | null = null;
let markWatch: MutationObserver | null = null;

/** Watching what this page shows of a drag (`marks`), from now. */
function watchMarks(): void {
  markWatch?.disconnect();
  const seen = { edge: null as string | null, placeholder: false };
  marks = seen;
  const look = () => {
    const edge = document.querySelector<HTMLElement>('.pane-drop-half')?.dataset.edge;
    if (edge) seen.edge = edge;
    if (strip().querySelector('.tab-drag-placeholder')) seen.placeholder = true;
  };
  markWatch = new MutationObserver(look);
  markWatch.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-edge'] });
}

/**
 * `pane.dropPoint`: where to drop on this window (`to`, as `pane.dragTo` takes it), in the page's CSS px, with
 * the page's width to scale a logical point by, and how many tabs and panes it has. With `watch`, what it
 * shows of a drag is watched from now; `seen`, what it has shown since (`marks`), null with no watch.
 */
export function dropPoint(tabs: Tabs, params: Params) {
  const { x, y } = targetPoint(tabs, (params.to ?? {}) as Params);
  if (params.watch === true) watchMarks();
  return { x, y, innerWidth: window.innerWidth, seen: marks ? { ...marks } : null, ...counts(tabs) };
}

function counts(tabs: Tabs) {
  return { tabs: tabs.tabIds().length, panes: tabs.tabIds().reduce((n, id) => n + (tabs.treeOf(id)?.getAllLeaves().length ?? 0), 0) };
}

/**
 * A tab's layout as a line: each pane by the first match of `marker` in its text (`?` for none), each split in
 * brackets, its panes apart by `|` side by side or `/` one above the other: `(A|(B/C))`.
 */
function layoutLine(node: ViewLeaf | SplitNode | null, marker: RegExp): string {
  if (!node) return '';
  if (node.kind === 'leaf') return bufferText(node.terminal).match(marker)?.[0] ?? '?';
  return `(${node.children.map((c) => layoutLine(c, marker)).join(node.direction === 'vertical' ? '|' : '/')})`;
}

/** Each split's shares of its room, in whole percents of the user's sizes, nested as `layoutLine` nests: `(50|25|25)`. */
function sharesLine(node: ViewLeaf | SplitNode | null): string {
  if (!node || node.kind === 'leaf') return '';
  const total = node.sizes.reduce((a, b) => a + b, 0) || 1;
  const own = node.sizes.map((s) => String(Math.round((s / total) * 100)));
  const inner = node.children.map((c) => sharesLine(c)).filter((t) => t);
  return `(${own.join(node.direction === 'vertical' ? '|' : '/')})${inner.join('')}`;
}

/**
 * `pane.layout`: every tab's layout (`layoutLine`, panes named by `marker`), with `shares` each split's shares of
 * its room (`sharesLine`), which is shown, and which pane has the keyboard.
 */
export function paneLayout(tabs: Tabs, params: Params) {
  const marker = new RegExp(typeof params.marker === 'string' ? params.marker : 'PD-[A-Z]', 'm');
  return {
    tabs: tabs.tabIds().map((id) => {
      const tree = tabs.treeOf(id);
      return {
        active: id === tabs.activeTab,
        layout: layoutLine(tree?.root ?? null, marker),
        ...(params.shares === true ? { shares: sharesLine(tree?.root ?? null) } : {}),
        focused: tree?.focusedLeaf ? layoutLine(tree.focusedLeaf, marker) : null,
      };
    }),
  };
}

/** What the page shows of where the drag would land: the half's edge and box, and the splitter's box. */
function shownMark() {
  const half = document.querySelector<HTMLElement>('.pane-drop-half');
  const splitter = document.querySelector<HTMLElement>('.pane-drop-splitter');
  const placeholder = !!strip().querySelector('.tab-drag-placeholder');
  if (!half || !splitter) return { edge: null, placeholder };
  const r = (el: HTMLElement) => ({ left: parseFloat(el.style.left), top: parseFloat(el.style.top), width: parseFloat(el.style.width), height: parseFloat(el.style.height) });
  return { edge: half.dataset.edge ?? null, half: r(half), splitter: r(splitter), placeholder };
}

const ev = (type: string, x: number, y: number, sx: number, sy: number, buttons: number) =>
  new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, screenX: sx, screenY: sy, button: 0, buttons });

/**
 * `pane.dragTo`: what `drag` names, dragged by the page's own mouse events and let go:
 * - `drag`: `{ tab }`, tab `tab` of the strip by its title; `{ pane }`, pane `pane` of the shown tab by its bar.
 * - Where: `to` in this window (`targetPoint`), or with `screenX`, `screenY`, off this page (the release's
 *   point outside it, the screen point that one), for the window under that point; with `clientX`, `clientY`
 *   too, the point off this page is that (where no window knows its place, the window under it is found by
 *   it: drag-screen.ts).
 * - `springTab`: first rest on tab `springTab` of the strip until it is shown (a pane only); `to` is then in it.
 * - `restMs`: how long the pointer rests there before the release (300 ms off the page, 50 in it).
 * - `esc`: Esc pressed before the release.
 * - `click`: a press and release without moving (a click on the bar is no drag).
 * What the page showed just before the release (`shown`: the half's edge, its box, the splitter's; whether the
 * strip's marker showed), whether a ghost followed the pointer, the tabs and panes after.
 */
export async function dragTo(tabs: Tabs, params: Params) {
  // The drag is the page's own events only: a real pointer over the window (a run that lets windows take the
  // focus, someone's mouse resting there) would otherwise move or end it, or cancel the rest on a tab.
  const real = (e: Event) => {
    if (e.isTrusted) e.stopImmediatePropagation();
  };
  for (const type of REAL_POINTER) window.addEventListener(type, real, true);
  try {
    return await drive(tabs, params);
  } finally {
    for (const type of REAL_POINTER) window.removeEventListener(type, real, true);
  }
}

/** The real pointer's events a harness drag keeps from the page while it lasts. */
const REAL_POINTER = ['mousedown', 'mousemove', 'mouseup', 'mouseover', 'mouseout', 'mouseenter', 'mouseleave', 'pointerdown', 'pointermove', 'pointerup', 'pointerover', 'pointerout', 'pointerenter', 'pointerleave', 'pointercancel'] as const;

async function drive(tabs: Tabs, params: Params) {
  const drag = (params.drag ?? {}) as Params;
  const tabIndex = index(drag.tab, 'tab');
  const paneIndex = index(drag.pane, 'pane');
  let from: HTMLElement;
  if (paneIndex !== undefined) {
    from = shownLeaf(tabs, paneIndex).container.querySelector<HTMLElement>(':scope > .pane-header') ?? (() => { throw new Error('the pane has no bar'); })();
  } else if (tabIndex !== undefined) {
    from = strip().querySelectorAll<HTMLElement>('.titlebar-tab')[tabIndex] ?? (() => { throw new Error(`no tab ${tabIndex}`); })();
  } else {
    throw new Error('drag is { tab } or { pane }');
  }
  const f = from.getBoundingClientRect();
  // The bar's left part: its title, clear of the gear at its right end.
  const x0 = paneIndex !== undefined ? f.left + Math.min(40, f.width / 4) : f.left + f.width / 2;
  const y0 = f.top + f.height / 2;
  from.dispatchEvent(ev('mousedown', x0, y0, x0, y0, 1));
  if (params.click === true) {
    document.dispatchEvent(ev('mouseup', x0, y0, x0, y0, 0));
    await pause(50);
    return { ghost: false, shown: shownMark(), ...counts(tabs) };
  }
  document.dispatchEvent(ev('mousemove', x0 + 12, y0 + 12, x0 + 12, y0 + 12, 1));
  await pause(30);
  const ghost = !!document.querySelector('.pane-drag-ghost, .tab-drag-ghost');
  const springTab = index(params.springTab, 'springTab');
  if (springTab !== undefined) {
    const t = strip().querySelectorAll<HTMLElement>('.titlebar-tab')[springTab]?.getBoundingClientRect();
    if (!t) throw new Error(`no tab ${springTab}`);
    const sx = t.left + t.width / 2;
    const sy = t.top + t.height / 2;
    document.dispatchEvent(ev('mousemove', sx, sy, sx, sy, 1));
    await pause(SPRING_MS + 250);
  }
  let x: number;
  let y: number;
  let sx: number;
  let sy: number;
  const offPage = typeof params.screenX === 'number' && typeof params.screenY === 'number';
  if (offPage) {
    // Off the page, as a real pointer over another window (or none) is.
    x = typeof params.clientX === 'number' ? params.clientX : window.innerWidth + 200;
    y = typeof params.clientY === 'number' ? params.clientY : Math.min(window.innerHeight - 4, f.bottom + 120);
    sx = params.screenX as number;
    sy = params.screenY as number;
  } else {
    ({ x, y } = targetPoint(tabs, (params.to ?? {}) as Params));
    sx = x;
    sy = y;
  }
  // Moves along the way, then rests there; the other windows hear the moves (throttled to 50 ms apart).
  for (let i = 0; i < 4; i++) {
    document.dispatchEvent(ev('mousemove', x, y, sx, sy, 1));
    await pause(60);
  }
  await pause(typeof params.restMs === 'number' ? params.restMs : offPage ? 300 : 50);
  const shown = shownMark();
  if (params.esc === true) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await pause(30);
  }
  document.dispatchEvent(ev('mouseup', x, y, sx, sy, 0));
  // A move within the page is the page's own: give the carry (release, offer, claim) its time.
  if (!offPage) await pause(params.waitMs === undefined ? 1500 : Number(params.waitMs));
  return { ghost, shown, after: shownMark(), ...counts(tabs) };
}
