/**
 * Splitting a pane by pulling from its edge. The mouse held for a quarter of a
 * second within 6 px inside a pane's edge (not on a divider: that is outside the
 * pane) shows a handle along that edge; pressed and pulled, it opens a new
 * pane on that side, like a drawer, as big as the pull. The top edge is the
 * bottom of the pane's bar (its title area), and the right edge the inner edge
 * of its scroll bar: between a handle and the pane's own edge (over the bar, or
 * over the scroll bar) the handle shows at half its opacity, and those keep
 * their mouse. A side edge makes a
 * vertical splitter (panes side by side), the top or bottom edge a horizontal
 * one. The handle is in the page only while it shows or fades: hidden, it
 * takes no events, so a program reading the mouse gets every one.
 *
 * The handle shows only over the pane's own surface (its bar and its
 * terminal): never over a control in the pane (a button, the consent bar, a
 * dialog), a program's page (a content item, an interactive canvas cell, a
 * frame that has the mouse), or the terminal's scroll bar (the right edge's
 * zone is measured from the scroll bar's inner edge). There the mouse is
 * theirs, as if there were no handle; with Shift held there is none at all.
 * A press on the handle is a pull only once the mouse moves 4 px inward,
 * the left button alone held; any other press is handed on to what is under
 * the handle, as a program reading the mouse expects.
 */
import { holdDragCursor } from './drag-cursor';

/**
 * How far inside a pane's edge the mouse is near it, in px: the handle's width (--tp-edge-pull-width).
 * @internal Exported for its tests.
 */
export const NEAR_PX = 6;
/**
 * How long the mouse stays near an edge before its handle shows.
 * @internal Exported for its tests.
 */
export const DWELL_MS = 250;
/**
 * How long the handle takes to appear, and to disappear (the transitions on .edge-pull in panes.css).
 * @internal Exported for its tests.
 */
export const APPEAR_MS = 250;
/** @internal Exported for its tests. */
export const DISAPPEAR_MS = 125;
/**
 * How far the mouse moves inward, the button held, before a press on the handle is a pull.
 * @internal Exported for its tests.
 */
export const PULL_START_PX = 4;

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
  /**
   * The least share of the pane the new pane may have, and the pane keep, for a pull from `edge`. Over
   * a half, the pane is too small to split that way, and no handle shows on that edge.
   */
  minShare(edge: Edge): number;
  /** The pull was released: split the pane on `edge`'s side, the new pane `share` of it. */
  pull(edge: Edge, share: number): void;
  /** Whether a program's page takes the mouse at (x, y) (an interactive canvas cell). */
  pageAt?(x: number, y: number): boolean;
  /** Give the pane the keyboard (a pull starting while a page has it, which would take the Esc that cancels). */
  focus?(): void;
  /** The pane's life: once aborted, nothing shows and a pull under way ends. */
  signal: AbortSignal;
}

/** Where the mouse is a control's, or a program's content's: no handle over these, nor anything inside them. */
const CONTROLS = 'button, a, input, select, textarea, iframe, [role], [contenteditable], [tabindex], .termpaper-content-item';
/**
 * The pane's own surface, where a handle may show: each element named here, as the element under the
 * mouse (not what is put inside it). The pane itself; its bar and the bar's title and glyph; the
 * segment around its terminal and its mini split; and the terminal's own layers (its screen and
 * canvases, the rows and cells of its DOM renderer, its selection, its viewport). A new overlay in a
 * pane gets no handle over it: it must be named here to opt in.
 */
const SURFACE = [
  '.split-view-leaf',
  '.pane-header', '.pane-header-title', '.pane-header-time',
  '.term-segment', '.mini-split', '.mini-split-inner',
  '.xterm', '.xterm-screen', '.xterm-screen > canvas', '.xterm-viewport', '.xterm-scroll-area',
  '.xterm-rows', '.xterm-rows > div', '.xterm-rows > div > span', '.xterm-selection', '.xterm-selection > div',
].join(', ');

/**
 * The box a pane's edges are measured in: the pane's, its top edge at the bottom of the pane's bar
 * (pane-header.ts: its title area, as high as Settings has it; the pane's top where it is hidden or 0
 * high), its right edge at the inner edge of the terminal's scroll bar (scroll-bar.ts) when it has one.
 * The bar and the scroll bar keep the mouse.
 * @internal Exported for its tests and the app suite's scenes.
 */
export function edgeBox(container: HTMLElement): Box {
  const r = container.getBoundingClientRect();
  const box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  const header = container.querySelector<HTMLElement>(':scope > .pane-header');
  if (header && header.getClientRects().length > 0) {
    const h = header.getBoundingClientRect();
    if (h.height > 0) box.top = Math.max(box.top, Math.min(h.bottom, box.bottom));
  }
  const bar = container.querySelector<HTMLElement>('.pane-scroll-bar');
  if (bar && bar.getClientRects().length > 0) box.right = Math.min(box.right, bar.getBoundingClientRect().left);
  return box;
}

/**
 * The edge whose handle the mouse at (x, y) is beyond, between the handle and the pane's own edge: over
 * the pane's bar above the top handle, over the scroll bar right of the right handle. None elsewhere.
 * @internal Exported for its tests.
 */
export function gapEdgeAt(pane: Box, box: Box, x: number, y: number): Edge | null {
  if (x < pane.left || x >= pane.right || y < pane.top || y >= pane.bottom) return null;
  if (y < box.top) return 'top';
  if (x >= box.right) return 'right';
  return null;
}

/** What is under the point below the elements in `skip`: what an event there would go to without them. */
function elementUnder(x: number, y: number, skip: Element[], fallback: Element): Element {
  const stack = typeof document.elementsFromPoint === 'function' ? document.elementsFromPoint(x, y) : [];
  return stack.find((el) => !skip.includes(el)) ?? fallback;
}

/** Whether `el` is the pane's own surface (SURFACE), and in no control between it and the pane (`container`). */
function onSurface(el: Element, container: HTMLElement): boolean {
  if (el !== container && !el.matches(SURFACE)) return false;
  for (let at: Element | null = el; at && at !== container; at = at.parentElement) {
    if (at.matches(CONTROLS)) return false;
  }
  return container.contains(el);
}

/** How far a move from `from` to `to` goes into the pane from `edge`. */
function inward(edge: Edge, from: { x: number; y: number }, to: { x: number; y: number }): number {
  switch (edge) {
    case 'left': return to.x - from.x;
    case 'right': return from.x - to.x;
    case 'top': return to.y - from.y;
    case 'bottom': return from.y - to.y;
  }
}

/** A copy of the mouse event `e` as `type`, to replay on the element under the handle. Never a pointer event (RFC 11.3). */
function replay(e: MouseEvent, type: 'mousemove' | 'mousedown' | 'mouseup' | 'click', buttons = e.buttons): MouseEvent {
  return new MouseEvent(type, {
    bubbles: true, cancelable: true, composed: true, view: e.view, detail: e.detail,
    clientX: e.clientX, clientY: e.clientY, screenX: e.screenX, screenY: e.screenY,
    button: e.button, buttons, relatedTarget: null,
    ctrlKey: e.ctrlKey, shiftKey: e.shiftKey, altKey: e.altKey, metaKey: e.metaKey,
  });
}

/** Stops the next trusted event of each of `types` at the window, if one comes within `ms`. */
function swallowNext(types: string[], ms: number): void {
  const done = new AbortController();
  for (const type of types) {
    window.addEventListener(type, (e) => {
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopImmediatePropagation();
    }, { capture: true, once: true, signal: done.signal });
  }
  setTimeout(() => done.abort(), ms);
}

/** How long after a press handed on (or a pull cancelled by another button) its own click or menu may still come. */
const FOLLOW_MS = 1000;

/**
 * The edge handles of a pane whose element is `container`: shown after the
 * dwell, gone when the mouse moves off, and the pull from one, previewed
 * as it goes, released to split (`pull`), or cancelled: by Esc, by another
 * button, by a release before the new pane is big enough, or by losing the
 * mouse (the window's focus, the page hidden, the pointer cancelled or its
 * capture lost, a move with no button held). A press that does not become a
 * pull is handed on, with its release and click.
 */
export function wireEdgePull(container: HTMLElement, opts: EdgePullOptions): void {
  const { signal } = opts;
  let handle: HTMLElement | null = null;
  let removal: ReturnType<typeof setTimeout> | null = null;
  /** A press on the handle, until it is released, handed on or lost: its listeners. */
  let gesture: AbortController | null = null;
  /** The pointer that last pressed the handle (captured during the pull). */
  let pointerId: number | null = null;
  /** Where the mouse was last seen over the pane, and over what. */
  let last: { x: number; y: number; target: Element } | null = null;
  let shiftHeld = false;
  /** The elements the mouse left for the handle, not told so (see below), innermost first. */
  let unleft: Element[] = [];

  const removeHandle = () => {
    if (removal !== null) clearTimeout(removal);
    removal = null;
    handle?.remove();
    handle = null;
    unleft = [];
  };

  /**
   * Whether the mouse at (x, y) is beyond a handle, between it and the pane's own edge (`gapEdgeAt`), on
   * the bar or the scroll bar itself and on no control of theirs: the handle shows there at half its
   * opacity, and they keep the mouse.
   */
  const gapFor = (el: Element | null, x: number, y: number): Edge | null => {
    if (!el || shiftHeld || container.getClientRects().length === 0) return null;
    const r = container.getBoundingClientRect();
    const edge = gapEdgeAt({ left: r.left, top: r.top, right: r.right, bottom: r.bottom }, edgeBox(container), x, y);
    if (!edge || !container.contains(el)) return null;
    for (let at: Element | null = el; at && at !== container; at = at.parentElement) {
      if (at.matches(CONTROLS)) return null;
    }
    return opts.minShare(edge) <= 0.5 ? edge : null;
  };

  /** The edge whose handle may show for the mouse at (x, y) over `target` (over the handle: what is under it), or none. */
  const edgeFor = (target: EventTarget | null, x: number, y: number): Edge | null => {
    let el = target instanceof Element ? target : null;
    if (el && el === handle) el = elementUnder(x, y, [el], container);
    const gap = gapFor(el, x, y);
    if (gap) return gap;
    if (!el || shiftHeld || !onSurface(el, container) || container.getClientRects().length === 0) return null;
    if (opts.pageAt?.(x, y)) return null;
    const edge = edgeAt(edgeBox(container), x, y);
    return edge && opts.minShare(edge) <= 0.5 ? edge : null;
  };

  /** The handle at half its opacity while the mouse is beyond it (`gapFor`), at its own over it or inside. */
  const dimFor = (target: EventTarget | null, x: number, y: number) => {
    if (!handle) return;
    const el = target === handle ? null : target instanceof Element ? target : null;
    handle.classList.toggle('edge-pull-dim', gapFor(el, x, y) !== null);
  };

  const dwell = new EdgeDwell((edge) => {
    // Everything again, at the end of the dwell: the pane may be hidden (its tab switched), Shift held,
    // or a page, a frame or a control come under the resting mouse (or the mouse gone into a frame).
    const at = last;
    const under = at && elementUnder(at.x, at.y, handle ? [handle] : [], at.target);
    if (!at || !under || edgeFor(under, at.x, at.y) !== edge) {
      dwell.cancel();
      return;
    }
    removeHandle();
    const el = document.createElement('div');
    el.className = `edge-pull ${edge} ${edgeDirection(edge)}`;
    // Drawn where its zone is: the right handle at the scroll bar's inner edge, the top one below the bar.
    const pane = container.getBoundingClientRect();
    const box = edgeBox(container);
    if (edge === 'right' && pane.right - box.right > 0) el.style.right = `${pane.right - box.right}px`;
    if (edge === 'top' && box.top - pane.top > 0) el.style.top = `${box.top - pane.top}px`;
    container.appendChild(el);
    // Laid out hidden first, so the change to shown is a transition.
    void el.offsetWidth;
    el.classList.add('edge-pull-shown');
    if (gapFor(under, at.x, at.y) === edge) el.classList.add('edge-pull-dim');
    el.addEventListener('pointerdown', (e) => { pointerId = e.pointerId; });
    el.addEventListener('mousedown', (e) => press(e, edge, el));
    el.addEventListener('mouseleave', (e) => leaveFor(e.relatedTarget));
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

  /** No handle, and no dwell (unless a press on the handle is under way: it ends on its own terms). */
  const hide = () => { if (!gesture) dwell.cancel(); };

  // Every move (and every entry into an element: a frame takes the moves after it) checks everything again.
  const onMove = (e: MouseEvent) => {
    if (gesture || !(e.target instanceof Element)) return;
    last = { x: e.clientX, y: e.clientY, target: e.target };
    shiftHeld = e.shiftKey;
    if (e.buttons !== 0) {
      dwell.cancel();
      return;
    }
    const over = e.target === handle ? handle : null;
    dwell.at(edgeFor(e.target, e.clientX, e.clientY));
    dimFor(e.target, e.clientX, e.clientY);
    // Over the handle, the terminal under it still follows the mouse (its links, a program's any-motion reports).
    if (over && e.type === 'mousemove') elementUnder(e.clientX, e.clientY, [over], container).dispatchEvent(replay(e, 'mousemove'));
  };
  container.addEventListener('mousemove', onMove, { capture: true, signal });
  container.addEventListener('mouseover', onMove, { capture: true, signal });
  // The mouse onto the handle does not leave the terminal under it: its hovered link stays (a click on the
  // handle opens it). The leave it was not told of comes when the mouse leaves the handle for elsewhere.
  container.addEventListener('mouseleave', (e) => {
    if (!handle || e.relatedTarget !== handle || e.target === container || !(e.target instanceof Element)) return;
    e.stopPropagation();
    if (!unleft.includes(e.target)) unleft.push(e.target);
  }, { capture: true, signal });
  const leaveFor = (to: EventTarget | null) => {
    const left = unleft.filter((el) => !(to instanceof Node && el.contains(to)));
    unleft = [];
    for (const el of left) el.dispatchEvent(new MouseEvent('mouseleave', { relatedTarget: to instanceof EventTarget ? to : null }));
  };
  container.addEventListener('mouseleave', hide, { signal });
  // A press anywhere but on the handle is the pane's: no handle comes from it.
  container.addEventListener('mousedown', (e) => { if (e.target !== handle) hide(); }, { capture: true, signal });
  // The wheel over the handle would scroll nothing: the handle goes, and the next turn scrolls the pane.
  container.addEventListener('wheel', (e) => { if (e.target === handle) hide(); }, { capture: true, passive: true, signal });
  // Shift held: no handle (Shift is the terminal's, to select under a program that reads the mouse).
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Shift') return;
    shiftHeld = true;
    hide();
  }, { capture: true, signal });
  window.addEventListener('keyup', (e) => { if (e.key === 'Shift') shiftHeld = false; }, { capture: true, signal });
  // The window or the pane out of sight: no handle waits there for the mouse to come back.
  window.addEventListener('blur', hide, { signal });
  document.addEventListener('visibilitychange', hide, { signal });
  if (typeof IntersectionObserver === 'function') {
    const shown = new IntersectionObserver((entries) => {
      if (entries.some((entry) => !entry.isIntersecting)) {
        gesture?.abort();
        dwell.cancel();
      }
    });
    shown.observe(container);
    signal.addEventListener('abort', () => shown.disconnect());
  }
  signal.addEventListener('abort', () => {
    gesture?.abort();
    dwell.cancel();
    removeHandle();
  });

  /**
   * The press `down` on the handle `el`, handed on to what is under it, as it would have gone without
   * the handle; with its release and click when `release` is given (a click). Only mouse events are
   * replayed, never pointer events: a page is given the keyboard only by a real press (RFC 11.3).
   */
  function handOn(down: MouseEvent, el: HTMLElement, release?: MouseEvent): void {
    const under = elementUnder(down.clientX, down.clientY, [el], container);
    dwell.cancel();
    removeHandle();
    under.dispatchEvent(replay(down, 'mousedown'));
    if (!release) return;
    // The real release and click went to the handle: the ones under it are replayed instead.
    swallowNext(['click', 'dblclick', 'auxclick'], FOLLOW_MS);
    under.dispatchEvent(replay(release, 'mouseup', release.buttons));
    under.dispatchEvent(replay(release, 'click', release.buttons));
  }

  /**
   * A press on the handle: a pull once the mouse moves PULL_START_PX inward with the left button
   * alone held. Released before, moved another way first, or pressed otherwise, it is the pane's.
   * Another button meanwhile cancels it: nothing is made, and that button's press, release and menu
   * go nowhere.
   */
  function press(down: MouseEvent, edge: Edge, el: HTMLElement): void {
    down.preventDefault();
    down.stopPropagation();
    if (gesture) return;
    const plain = down.button === 0 && !down.shiftKey && !down.ctrlKey && !down.altKey && !down.metaKey;
    if (!plain || edgeFor(el, down.clientX, down.clientY) !== edge) {
      handOn(down, el);
      return;
    }
    const g = new AbortController();
    gesture = g;
    const listen = { signal: g.signal };
    const capture = { capture: true, signal: g.signal };
    g.signal.addEventListener('abort', () => {
      if (gesture === g) gesture = null;
      dwell.cancel();
      removeHandle();
    });
    const lost = () => g.abort();
    const start = { x: down.clientX, y: down.clientY };
    let pull: Pull | null = null;
    window.addEventListener('blur', lost, listen);
    document.addEventListener('visibilitychange', lost, listen);
    el.addEventListener('pointercancel', lost, listen);
    window.addEventListener('mousedown', (ev) => {
      if (ev.button === 0) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      lost();
      swallowNext(['mouseup', 'contextmenu', 'auxclick'], FOLLOW_MS);
    }, capture);
    // No right click over a press or a pull: it reaches neither the terminal nor its program.
    window.addEventListener('contextmenu', (ev) => {
      ev.preventDefault();
      ev.stopImmediatePropagation();
    }, capture);
    document.addEventListener('mousemove', (ev) => {
      if ((ev.buttons & 1) === 0) {
        lost();
      } else if (pull) {
        pull.place(ev.clientX, ev.clientY);
      } else if (inward(edge, start, { x: ev.clientX, y: ev.clientY }) >= PULL_START_PX) {
        pull = beginPull(edge, el, g);
        pull.place(ev.clientX, ev.clientY);
      } else if (Math.max(Math.abs(ev.clientX - start.x), Math.abs(ev.clientY - start.y)) >= PULL_START_PX) {
        lost();
        handOn(down, el);
      }
    }, listen);
    // The pointer's release comes before its capture is let go (lostpointercapture), the mouse's after.
    // Only the left button's release ends the press (another's chorded release fires no pointerup).
    window.addEventListener('pointerup', (ev) => { if (ev.button === 0) pull?.commit(ev.clientX, ev.clientY); }, capture);
    window.addEventListener('mouseup', (ev) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      if (pull) {
        pull.commit(ev.clientX, ev.clientY);
        return;
      }
      // Released where it was pressed: a click on what is under the handle.
      lost();
      handOn(down, el, ev);
    }, capture);
  }

  interface Pull {
    place(x: number, y: number): void;
    commit(x: number, y: number): void;
  }

  /** The pull of the press `g` on the handle `el`: its preview and cursor, until it is released or `g` ends. */
  function beginPull(edge: Edge, el: HTMLElement, g: AbortController): Pull {
    const vertical = edgeDirection(edge) === 'vertical';
    const preview = document.createElement('div');
    preview.className = `edge-pull-preview ${edge} ${edgeDirection(edge)}`;
    container.appendChild(preview);
    const releaseCursor = holdDragCursor(vertical ? 'col-resize' : 'row-resize');
    g.signal.addEventListener('abort', () => {
      preview.remove();
      releaseCursor();
    });
    if (document.activeElement instanceof HTMLIFrameElement) opts.focus?.();
    if (pointerId !== null) {
      try {
        el.setPointerCapture(pointerId);
      } catch {
        // The pointer is gone (or the engine has no capture): the document still gets the moves.
      }
    }
    el.addEventListener('lostpointercapture', () => g.abort(), { signal: g.signal });
    // Esc cancels the pull, and goes no further (capture: before the terminal has it).
    window.addEventListener('keydown', (ev) => {
      if (ev.key !== 'Escape') return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      g.abort();
    }, { capture: true, signal: g.signal });

    let share = 0;
    let min = opts.minShare(edge);
    return {
      // Measured at each move: the pane may change size during the pull.
      place(x, y) {
        const box = container.getBoundingClientRect();
        const extent = vertical ? box.right - box.left : box.bottom - box.top;
        min = opts.minShare(edge);
        share = Math.min(pulledShare(edge, box, x, y), 1 - min);
        preview.style[vertical ? 'width' : 'height'] = `${Math.round(share * extent)}px`;
      },
      commit(x, y) {
        this.place(x, y);
        const pulled = share;
        const enough = pulled >= min;
        g.abort();
        if (enough) opts.pull(edge, pulled);
      },
    };
  }
}
