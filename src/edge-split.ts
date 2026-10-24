/**
 * Splitting a pane by pulling from its edge. The mouse held for half a second
 * within 8 px inside a pane's edge (not on a divider: that is outside the
 * pane) shows a handle along that edge; pressed and pulled, it opens a new
 * pane on that side, like a drawer, as big as the pull. A side edge makes a
 * vertical splitter (panes side by side), the top or bottom edge a horizontal
 * one. The handle is in the page only while it shows or fades: hidden, it
 * takes no events, so a program reading the mouse gets every one.
 *
 * Only where the pane's document gets the mouse: over a program's page (a
 * content or canvas frame) the moves go to the page, and no handle shows.
 */

/**
 * How far inside a pane's edge the mouse is near it, in px: the handle's width (--tp-edge-pull-width).
 * @internal Exported for its tests.
 */
export const NEAR_PX = 8;
/**
 * How long the mouse stays near an edge before its handle shows.
 * @internal Exported for its tests.
 */
export const DWELL_MS = 500;
/**
 * How long the handle takes to appear, and to disappear (the transitions on .edge-pull in panes.css).
 * @internal Exported for its tests.
 */
export const APPEAR_MS = 250;
/** @internal Exported for its tests. */
export const DISAPPEAR_MS = 125;

export type Edge = 'top' | 'bottom' | 'left' | 'right';

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** In order of preference when the mouse is as near two edges (a corner): the sides first. */
const EDGES: Edge[] = ['left', 'right', 'top', 'bottom'];

/** How far the pixel at (x, y) is inside `edge` of `box` (0 on the edge's own row or column of pixels). */
function inset(edge: Edge, box: Box, x: number, y: number): number {
  switch (edge) {
    case 'left': return x - box.left;
    case 'right': return box.right - 1 - x;
    case 'top': return y - box.top;
    case 'bottom': return box.bottom - 1 - y;
  }
}

/**
 * The edge of `box` the mouse at (x, y) is near: within NEAR_PX inside it, the nearest of two. None outside the box.
 * @internal Exported for its tests.
 */
export function edgeAt(box: Box, x: number, y: number): Edge | null {
  if (x < box.left || x >= box.right || y < box.top || y >= box.bottom) return null;
  let best: Edge | null = null;
  let bestInset = NEAR_PX;
  for (const edge of EDGES) {
    const d = inset(edge, box, x, y);
    if (d < bestInset) {
      best = edge;
      bestInset = d;
    }
  }
  return best;
}

/** The splitter a pull from `edge` makes: vertical (panes side by side) from a side, horizontal from the top or bottom. */
export function edgeDirection(edge: Edge): 'horizontal' | 'vertical' {
  return edge === 'left' || edge === 'right' ? 'vertical' : 'horizontal';
}

/** Whether the new pane comes before the pane it splits (left of it, or above). */
export function newPaneFirst(edge: Edge): boolean {
  return edge === 'left' || edge === 'top';
}

/**
 * The share of `box` from `edge` to the mouse at (x, y): the new pane's, between none and all of it.
 * @internal Exported for its tests.
 */
export function pulledShare(edge: Edge, box: Box, x: number, y: number): number {
  const extent = edgeDirection(edge) === 'vertical' ? box.right - box.left : box.bottom - box.top;
  if (extent <= 0) return 0;
  const pulled = edge === 'left' ? x - box.left : edge === 'right' ? box.right - x : edge === 'top' ? y - box.top : box.bottom - y;
  return Math.max(0, Math.min(1, pulled / extent));
}

/**
 * Which edge's handle shows: the edge the mouse has stayed near for DWELL_MS.
 * Moving near another edge starts again; moving off hides it.
 * @internal Exported for its tests.
 */
export class EdgeDwell {
  private near: Edge | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private _shown: Edge | null = null;

  constructor(private show: (edge: Edge) => void, private hide: () => void, private delay = DWELL_MS) {}

  get shown(): Edge | null {
    return this._shown;
  }

  /** The mouse moved: near `edge`, or near none. */
  at(edge: Edge | null): void {
    if (edge === this.near) return;
    this.cancel();
    this.near = edge;
    if (edge === null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      this._shown = edge;
      this.show(edge);
    }, this.delay);
  }

  /** No dwell, and no handle. */
  cancel(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.near = null;
    if (this._shown !== null) {
      this._shown = null;
      this.hide();
    }
  }
}

interface EdgePullOptions {
  /** The least share of the pane the new pane may have, and the pane keep, for a pull from `edge`. */
  minShare(edge: Edge): number;
  /** The pull was released: split the pane on `edge`'s side, the new pane `share` of it. */
  pull(edge: Edge, share: number): void;
  /** Elements over the pane (its own dialogs) where no handle shows. */
  ignore?: string;
  /** The pane's life: once aborted, nothing shows and a pull under way ends. */
  signal: AbortSignal;
}

/** The handle of `edge` in the page, made to show. */
function makeHandle(edge: Edge): HTMLElement {
  const el = document.createElement('div');
  el.className = `edge-pull ${edge} ${edgeDirection(edge)}`;
  return el;
}

/**
 * The edge handles of a pane whose element is `container`: shown after the
 * dwell, gone when the mouse moves off, and the pull from one, previewed
 * as it goes, released to split (`pull`), or cancelled by Esc or by a
 * release before the new pane is big enough.
 */
export function wireEdgePull(container: HTMLElement, opts: EdgePullOptions): void {
  const { signal } = opts;
  let handle: HTMLElement | null = null;
  let removal: ReturnType<typeof setTimeout> | null = null;
  /** A pull under way: its listeners. */
  let pulling: AbortController | null = null;

  const removeHandle = () => {
    if (removal !== null) clearTimeout(removal);
    removal = null;
    handle?.remove();
    handle = null;
  };

  const dwell = new EdgeDwell((edge) => {
    removeHandle();
    const el = makeHandle(edge);
    container.appendChild(el);
    // Laid out hidden first, so the change to shown is a transition.
    void el.offsetWidth;
    el.classList.add('edge-pull-shown');
    el.addEventListener('mousedown', (e) => startPull(e, edge));
    handle = el;
  }, () => {
    const el = handle;
    if (!el) return;
    el.classList.remove('edge-pull-shown');
    if (removal !== null) clearTimeout(removal);
    removal = setTimeout(() => {
      removal = null;
      el.remove();
      if (handle === el) handle = null;
    }, DISAPPEAR_MS);
  });

  const onMove = (e: MouseEvent) => {
    if (pulling) return;
    const ignored = opts.ignore && e.target instanceof Element && e.target.closest(opts.ignore);
    if (e.buttons !== 0 || ignored) {
      dwell.cancel();
      return;
    }
    dwell.at(edgeAt(container.getBoundingClientRect(), e.clientX, e.clientY));
  };
  container.addEventListener('mousemove', onMove, { capture: true, signal });
  container.addEventListener('mouseleave', () => { if (!pulling) dwell.cancel(); }, { signal });
  // A press anywhere but on the handle is the pane's: no handle comes from it.
  container.addEventListener('mousedown', (e) => { if (!pulling && e.target !== handle) dwell.cancel(); }, { capture: true, signal });
  // The wheel over the handle would scroll nothing: the handle goes, and the next turn scrolls the pane.
  container.addEventListener('wheel', (e) => { if (e.target === handle) dwell.cancel(); }, { capture: true, passive: true, signal });
  signal.addEventListener('abort', () => {
    pulling?.abort();
    dwell.cancel();
    removeHandle();
  });

  function startPull(e: MouseEvent, edge: Edge): void {
    if (e.button !== 0 || pulling) return;
    e.preventDefault();
    e.stopPropagation();
    const box = container.getBoundingClientRect();
    const vertical = edgeDirection(edge) === 'vertical';
    const extent = vertical ? box.right - box.left : box.bottom - box.top;
    const min = opts.minShare(edge);
    const preview = document.createElement('div');
    preview.className = `edge-pull-preview ${edge} ${edgeDirection(edge)}`;
    let share = 0;
    const place = (x: number, y: number) => {
      share = Math.min(pulledShare(edge, box, x, y), 1 - min);
      preview.style[vertical ? 'width' : 'height'] = `${Math.round(share * extent)}px`;
    };
    place(e.clientX, e.clientY);
    container.appendChild(preview);
    document.body.style.cursor = vertical ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';

    const pull = new AbortController();
    pulling = pull;
    pull.signal.addEventListener('abort', () => {
      if (pulling === pull) pulling = null;
      preview.remove();
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      dwell.cancel();
      removeHandle();
    });
    const end = () => pull.abort();
    const listen = { signal: pull.signal };
    document.addEventListener('mousemove', (ev) => place(ev.clientX, ev.clientY), listen);
    document.addEventListener('mouseup', (ev) => {
      place(ev.clientX, ev.clientY);
      const pulled = share;
      end();
      if (pulled >= min) opts.pull(edge, pulled);
    }, listen);
    // Esc cancels the pull, and goes no further (capture: before the terminal has it).
    window.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      end();
    }, { capture: true, signal: pull.signal });
  }
}
