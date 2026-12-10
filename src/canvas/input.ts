import { trustedInput } from '../trusted';
import { releaseFrameHold } from '../frame-focus';
import { wheelGesture } from '../wheel-gesture';
import { placement, sourcePoint, wrapAxis } from 'xterm-webgl/canvas/Geometry';
import type { Rect } from '../audio/speaker';
import type { CanvasRecord, PageHandle } from './host';
import type { TextureDef, TextureRegistry } from './registry';
import type { CellHit } from './types';
import type { InputKind, Mode, Settle } from '../protocol/page-input';

/** What the router needs of the patched terminal (src/canvas/xterm-patch.d.ts). */
interface InputTerminal {
  cellAt(clientX: number, clientY: number): CellHit | undefined;
  getCellBinding(line: number, col: number): readonly [number, number, number] | undefined;
  focus(): void;
  /** Scroll the viewport (a wheel turn a page left, RFC 7.4). */
  scrollLines?(amount: number): void;
  readonly rows: number;
  readonly cols: number;
  readonly buffer: { readonly active: { readonly viewportY: number; readonly baseY?: number } };
}

/** What the router needs of the canvas host. */
interface InputHost {
  post(record: CanvasRecord, message: unknown): void;
  /** Give the page keyboard focus; its frame, or null. `regrant`: the user's press holds it (frame-focus.ts). */
  focus(record: CanvasRecord, regrant?: () => void): HTMLElement | null;
  /** What happens to an event of `kind` over the page (RFC 7.4); absent, `today` (modal focus). */
  inputMode?(record: CanvasRecord, kind: InputKind): Mode;
  /** Offer the page an event (RFC 7.4); `settle` hears whether it claimed it. */
  offer?(record: CanvasRecord, kind: InputKind, event: Record<string, unknown>, settle: Settle): void;
}

type InputType = 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'pointerenter' | 'pointerleave' | 'wheel';

/** An `_input` message's data (spec 3.2). x and y are canvas pixels. */
interface InputMessage {
  type: InputType;
  x: number;
  y: number;
  button: number;
  buttons: number;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  pointerId: number;
  pointerType: string;
}

type Placed = Pick<TextureDef<CanvasRecord>, 'x' | 'y' | 'w' | 'h' | 'rows' | 'cols' | 'scale' | 'justify' | 'edges'>;

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), hi);

/**
 * RFC 9.11: a point of a texture's unwrapped rectangle (CSS pixels from its
 * top-left corner, the cell's offsets included) to a canvas pixel, through
 * the functions the compositor's shader mirrors (Geometry.ts): the edge mode
 * wraps or clamps the point, and the placement is inverted. Null in a gap
 * left by fit, unless `clamped` (a captured pointer), which takes the nearest
 * source pixel instead.
 * @internal Exported for its tests.
 */
export function canvasPoint(def: Placed, px: number, py: number, cellW: number, cellH: number, clamped = false): [number, number] | null {
  const rectW = def.cols * cellW;
  const rectH = def.rows * cellH;
  const x = wrapAxis(px, rectW, def.edges[0] === 't' ? 't' : 'c');
  const y = wrapAxis(py, rectH, def.edges[1] === 't' ? 't' : 'c');
  const place = placement(rectW, rectH, def.w, def.h, def.scale, def.justify);
  let uv = sourcePoint(x, y, place, def.w, def.h);
  if (!uv && clamped) uv = [clamp((x - place.ox) / place.sx, 0, def.w), clamp((y - place.oy) / place.sy, 0, def.h)];
  return uv && [def.x + uv[0], def.y + uv[1]];
}

type RoutedEvent = MouseEvent & Partial<Pick<PointerEvent, 'pointerId' | 'pointerType'>> & Partial<Pick<WheelEvent, 'deltaX' | 'deltaY' | 'deltaMode'>>;

interface Target {
  record: CanvasRecord;
  def: TextureDef<CanvasRecord>;
  hit: CellHit;
  binding: readonly [number, number, number];
  /** Null in a gap left by fit. */
  point: [number, number] | null;
}

interface Capture {
  record: CanvasRecord;
  def: TextureDef<CanvasRecord>;
  pointerId: number;
  /** Added to a client point, gives the point in the rectangle of the tile pressed (the rectangle itself when not tiled). */
  base: [number, number];
  cellW: number;
  cellH: number;
  /** The last point delivered, for the pointercancel that ends a lost or stale capture. */
  last: [number, number];
}

const ROUTED = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerenter', 'pointerleave', 'wheel', 'lostpointercapture'] as const;

/** The pane's outline while one of its pages has the keyboard (spec 3.3; src/styles/panes.css). */
const PAGE_FOCUSED = 'termpaper-page-focused';
/** The faint outline around a canvas page's cells while it is the key page under first focus (RFC 7.4). */
const KEY_PAGE_BOX = 'termpaper-key-page-box';

/** An `_input` type as an offered event's (RFC 7.4): its kind and its type. */
const OFFERED: Record<InputType, [InputKind, string]> = {
  pointerdown: ['b', 'down'], pointerup: ['b', 'up'], pointercancel: ['b', 'cancel'],
  pointermove: ['m', 'move'], pointerenter: ['m', 'enter'], pointerleave: ['m', 'leave'], wheel: ['w', 'wheel'],
};

/** The mouse events a browser fires alongside pointer events, which xterm selects, reports motion and hovers links with. */
const COMPAT = ['mousemove', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu'] as const;

const pointerIdOf = (e: RoutedEvent) => (typeof e.pointerId === 'number' ? e.pointerId : 1);

/**
 * Input to interactive textures for one pane (RFC 9.11, spec 3). It listens on
 * the terminal's screen element in the capture phase, before xterm's own
 * handlers. Events over interactive cells of live canvases go to their pages
 * as `_input` and stop there, and so do the compatibility mouse events of the
 * same points. Everything else is left to xterm: anything with Shift held (a
 * text selection, spec 3.4), and moves with a button held that began elsewhere.
 */
export class InputRouter {
  private capture: Capture | null = null;
  /** The canvas page that is the key page, and its outline (RFC 7.4). */
  private keyRecord: CanvasRecord | null = null;
  private keyBox: HTMLElement | null = null;
  private hover: { record: CanvasRecord; point: [number, number] } | null = null;
  /** The page with the keyboard, its frame, and what ends it: the frame's blur, the pane hidden. */
  private focused: {
    record: CanvasRecord;
    page: PageHandle | null;
    element: HTMLElement;
    onBlur: () => void;
    shown: IntersectionObserver | null;
  } | null = null;
  /** The last press went to a page (or a gap left by fit): its mouseup and click are not xterm's. */
  private pressed = false;
  /** Lines of wheel turns pages left, not yet scrolled: their fractions add up. */
  private wheelRest = 0;
  /** The wheel gesture under way, and the canvas its first turn was over. */
  private wheelOrigin: {
    id: number;
    record: CanvasRecord | null;
    /** Where the gesture last was over its page: its turns made off the page reach it there. */
    last: { point: [number, number]; t: number; height: number } | null;
  } | null = null;
  private readonly onEvent = (event: Event) => this.route(event as RoutedEvent);
  private readonly onMouse = (event: Event) => {
    if (this.routes(event as MouseEvent)) this.consume(event);
  };
  /**
   * A file dragged over, or dropped on, a live page's interactive cells is the page's: dropped, its files go
   * to the page (`_drop`), which hands each to its program as the shield's drop does for line feed content
   * (the size limit and send-error are the page runtime's). The page's frame takes no pointer itself.
   */
  private readonly onDrag = (event: Event) => {
    const e = event as DragEvent;
    const target = this.target(e);
    if (!target?.point) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.type === 'dragover') {
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      return;
    }
    const files = e.dataTransfer?.files;
    if (files && files.length) this.host.post(target.record, { name: '_drop', data: [...files] });
  };

  constructor(
    private readonly terminal: InputTerminal,
    private readonly screen: HTMLElement,
    private readonly registry: TextureRegistry<CanvasRecord>,
    private readonly host: InputHost,
  ) {
    for (const type of ROUTED) screen.addEventListener(type, this.onEvent, { capture: true, passive: false });
    for (const type of COMPAT) screen.addEventListener(type, this.onMouse, { capture: true });
    for (const type of ['dragover', 'drop']) screen.addEventListener(type, this.onDrag, { capture: true });
  }

  /** Whether a page takes the mouse at (x, y): an interactive cell of a live canvas, or a press it holds. */
  pageAt(x: number, y: number): boolean {
    return this.capture !== null || this.target({ clientX: x, clientY: y }) !== null;
  }

  /** The live canvas whose interactive cell is under the client point, if any (RFC 7.4: the key page under the pointer). */
  recordAt(x: number, y: number): CanvasRecord | null {
    return this.target({ clientX: x, clientY: y })?.record ?? null;
  }

  /** The canvas page that is the pane's key page (RFC 7.4), outlined around its cells; null for none. */
  outline(record: CanvasRecord | null): void {
    this.keyRecord = record;
    this.placeOutline();
  }

  /** Lay the key page's outline around its cells again (the pane rendered, scrolled or resized). */
  placeOutline(): void {
    const area = this.keyRecord ? this.areaOf(this.keyRecord) : null;
    if (!area) {
      this.keyBox?.remove();
      this.keyBox = null;
      return;
    }
    if (!this.keyBox) {
      this.keyBox = document.createElement('div');
      this.keyBox.className = KEY_PAGE_BOX;
      this.screen.appendChild(this.keyBox);
    }
    const s = this.screen.getBoundingClientRect();
    Object.assign(this.keyBox.style, {
      left: `${area.left - s.left}px`, top: `${area.top - s.top}px`,
      width: `${area.right - area.left}px`, height: `${area.bottom - area.top}px`,
    });
  }

  /** The canvas whose page has the keyboard, if any. */
  get focusedCanvas(): CanvasRecord | null {
    return this.focused?.record ?? null;
  }

  /** The page gave the keyboard back (Escape: `_focus_release`). */
  focusReleased(record: CanvasRecord): void {
    if (this.focused?.record !== record) return;
    releaseFrameHold();
    this.endFocus();
    this.terminal.focus();
  }

  /** A canvas page's area for its 🔊 icon (spec 4.4): the client box of the viewport cells bound to the canvas. */
  areaOf(record: CanvasRecord): Rect | null {
    const screen = this.screen.getBoundingClientRect();
    // A pane that shows nothing (a hidden tab) has no visible cells: skip the scan.
    if (!(screen.width > 0 && screen.height > 0)) return null;
    const cell = this.terminal.cellAt(screen.left, screen.top);
    if (!cell) return null;
    const first = this.terminal.buffer.active.viewportY;
    let minRow = Infinity;
    let maxRow = -1;
    let minCol = Infinity;
    let maxCol = -1;
    for (let row = 0; row < this.terminal.rows; row++) {
      for (let col = 0; col < this.terminal.cols; col++) {
        const binding = this.terminal.getCellBinding(first + row, col);
        if (!binding || this.registry.get(binding[0])?.canvas !== record) continue;
        minRow = Math.min(minRow, row);
        maxRow = Math.max(maxRow, row);
        minCol = Math.min(minCol, col);
        maxCol = Math.max(maxCol, col);
      }
    }
    if (maxRow < 0) return null;
    return {
      left: screen.left + minCol * cell.width,
      top: screen.top + minRow * cell.height,
      right: screen.left + (maxCol + 1) * cell.width,
      bottom: screen.top + (maxRow + 1) * cell.height,
    };
  }

  /**
   * A replacement page took over the canvas (RFC 9.2). The old frame is gone,
   * and may never have fired blur: the keyboard moves to the new page.
   */
  pageReplaced(record: CanvasRecord): void {
    if (this.focused?.record !== record) return;
    this.endFocus();
    this.focusPage(record);
  }

  /** A canvas froze or was discarded: it takes no more input (RFC 9.11). */
  canvasFrozen(record: CanvasRecord): void {
    if (this.capture?.record === record) this.endCapture();
    if (this.hover?.record === record) this.hover = null;
    if (this.focused?.record === record) {
      this.endFocus();
      releaseFrameHold();
      this.terminal.focus();
    }
  }

  dispose(): void {
    this.endFocus();
    this.outline(null);
    for (const type of ROUTED) this.screen.removeEventListener(type, this.onEvent, { capture: true });
    for (const type of COMPAT) this.screen.removeEventListener(type, this.onMouse, { capture: true });
    for (const type of ['dragover', 'drop']) this.screen.removeEventListener(type, this.onDrag, { capture: true });
    this.endCapture();
    this.hover = null;
  }

  private route(e: RoutedEvent): void {
    switch (e.type) {
      case 'pointerdown': return this.down(e);
      case 'pointermove': return this.move(e);
      // Enter and leave do not bubble, but a capture listener sees them for every descendant too.
      case 'pointerenter': if (e.target === this.screen) this.move(e); return;
      case 'pointerleave': if (e.target === this.screen && !this.capture) this.leave(e); return;
      case 'pointerup':
      case 'pointercancel': return this.up(e);
      case 'wheel': return this.wheel(e);
      case 'lostpointercapture':
        // Capture taken away without a release (a lost pointerup): end it rather than keep the pane's input.
        if (this.capture && pointerIdOf(e) === this.capture.pointerId) {
          this.cancel(e);
          this.leave(e);
        }
    }
  }

  /** Whether a compatibility mouse event belongs to a point the router routes, or routed. */
  private routes(e: MouseEvent): boolean {
    if (this.capture) return true;
    switch (e.type) {
      case 'mousemove': return e.buttons === 0 && !e.shiftKey && this.target(e, 'm') !== null;
      case 'mousedown': return !e.shiftKey && this.target(e, 'b') !== null;
      case 'contextmenu': return this.pressed || (!e.shiftKey && this.target(e, 'b') !== null);
      default: return this.pressed; // mouseup, click, dblclick, auxclick: they follow the last press
    }
  }

  private down(e: RoutedEvent): void {
    if (this.capture) {
      if (pointerIdOf(e) !== this.capture.pointerId) {
        // Another pointer while one is captured: the captured page keeps the input.
        this.consume(e);
        return;
      }
      // The captured pointer pressed again: its release was lost. End the stale capture, then route the press.
      this.cancel(e);
    }
    const target = e.shiftKey ? null : this.target(e, 'b'); // Shift starts a text selection (spec 3.4)
    this.pressed = target !== null;
    if (!target?.point) this.leave(e);
    if (!target) {
      // A press on other cells: xterm takes the keyboard back itself.
      this.endFocus();
      return;
    }
    this.consume(e);
    // Only the user's own press reaches a page, or gives it the keyboard (RFC 11.3): one a script made is
    // dropped here (consumed: not xterm's either), and so are its compatibility mouse events.
    if (!trustedInput(e)) return;
    if (!target.point) {
      // A gap left by fit: not delivered, and it ends a page's focus as a press on other cells does.
      // The press is consumed, so xterm does not take the keyboard back itself: give it back here.
      if (this.focused) {
        this.endFocus();
        this.terminal.focus();
      }
      return;
    }
    this.enter(target.record, target.point, e);
    const { def, hit, binding } = target;
    // The pressed point in the texture's unwrapped rectangle, moved into the tile pressed on a tiled axis.
    let px = binding[2] * hit.width + hit.x;
    let py = binding[1] * hit.height + hit.y;
    if (def.edges[0] === 't') px = wrapAxis(px, def.cols * hit.width, 't');
    if (def.edges[1] === 't') py = wrapAxis(py, def.rows * hit.height, 't');
    this.capture = {
      record: target.record,
      def,
      pointerId: pointerIdOf(e),
      base: [px - e.clientX, py - e.clientY],
      cellW: hit.width,
      cellH: hit.height,
      last: target.point,
    };
    try {
      this.screen.setPointerCapture?.(pointerIdOf(e));
    } catch {
      // A synthetic event has no active pointer to capture; the router still routes to the page.
    }
    if (this.mode(target.record, 'b') !== 'offer') {
      this.send(target.record, 'pointerdown', target.point, e);
      this.focusPage(target.record, true);
      return;
    }
    // First focus (RFC 7.4): the press is offered, and gives no keyboard. Left, it captures nothing; answered
    // 'focus', it is delivered and gives the page the keyboard, as under modal focus.
    const { record, point } = target;
    const pressed = this.capture;
    // The user's act on this pane: its terminal takes the keyboard (from another pane, or a page with modal
    // focus), as a press on text does; the page gets none unless it answers 'focus'. A press on the page that
    // has the keyboard is no move elsewhere: it keeps it.
    if (this.focused?.record !== record) {
      this.endFocus();
      this.terminal.focus();
    }
    this.offerEvent(record, 'pointerdown', point, e, def.id, (verdict) => {
      if (verdict.focus) {
        this.post(record, 'pointerdown', point, e);
        this.focusPage(record, true);
      } else if (!verdict.claimed && this.capture === pressed) {
        this.endCapture();
      }
    });
  }

  private move(e: RoutedEvent): void {
    if (this.capture) {
      if (pointerIdOf(e) !== this.capture.pointerId) return;
      this.consume(e);
      this.send(this.capture.record, 'pointermove', this.capturedPoint(e), e);
      return;
    }
    // A button held without a press on a page: a selection or drag that began elsewhere is xterm's.
    if (e.buttons) return;
    const target = e.shiftKey ? null : this.target(e, 'm');
    if (!target?.point) {
      this.leave(e);
      if (target) this.consume(e);
      return;
    }
    this.consume(e);
    this.enter(target.record, target.point, e);
    this.send(target.record, 'pointermove', target.point, e, target.def.id);
  }

  private up(e: RoutedEvent): void {
    const capture = this.capture;
    if (!capture || pointerIdOf(e) !== capture.pointerId) return;
    this.consume(e);
    const point = this.capturedPoint(e);
    this.endCapture();
    this.send(capture.record, e.type as InputType, point, e);
    // Released over other cells, or none: the pressed page is left.
    const target = this.target(e);
    if (!target?.point || target.record !== capture.record) this.leave(e);
    if (target?.point) this.enter(target.record, target.point, e);
  }

  private wheel(e: RoutedEvent): void {
    // The gesture this turn belongs to, and the canvas its first turn was over (none: text, another pane's).
    const gesture = wheelGesture(e as unknown as Event);
    if (gesture.first) {
      const first = e.shiftKey ? null : this.target(e, 'w');
      this.wheelOrigin = { id: gesture.id, record: first?.point ? first.record : null, last: first?.point ? { point: first.point, t: first.def.id, height: first.hit.height } : null };
    }
    if (this.capture) {
      this.consume(e);
      this.send(this.capture.record, 'wheel', this.capturedPoint(e), e);
      return;
    }
    if (e.shiftKey) return;
    const origin = this.wheelOrigin?.id === gesture.id ? this.wheelOrigin : null;
    const over = this.target(e, 'w');
    // A wheel gesture belongs to where it began (RFC 7.4), both ways: the last turns of a wheel spun over text go
    // to no page the pointer comes over, and a page's own go on to it when the pointer drifts off it.
    if (!origin?.record) return; // over a page or not, not a page's gesture: the terminal's, as text's
    const target = over?.record === origin.record && over.point
      ? { record: over.record, point: over.point, t: over.def.id, height: over.hit.height }
      : origin.last ? { record: origin.record, ...origin.last } : null;
    if (!target) return;
    if (over?.record === origin.record && over.point) origin.last = { point: over.point, t: over.def.id, height: over.hit.height };
    this.consume(e);
    if (this.mode(target.record, 'w') !== 'offer') {
      this.send(target.record, 'wheel', target.point, e, target.t);
      return;
    }
    // First focus (RFC 7.4): a turn the page leaves scrolls the terminal, as if the page were not there.
    const lines = e.deltaMode === 1 ? e.deltaY ?? 0 : e.deltaMode === 2 ? (e.deltaY ?? 0) * this.terminal.rows : (e.deltaY ?? 0) / target.height;
    // Left, this turn scrolls the terminal by its own lines (turns coalesced for the page each hear the verdict).
    this.offerEvent(target.record, 'wheel', target.point, e, target.t, (verdict) => {
      if (verdict.claimed || verdict.focus || verdict.route === 'd') return;
      this.scroll(lines);
    });
  }

  private scroll(lines: number): void {
    // Past the bottom or the top nothing scrolls: the turn is dropped, not kept for later.
    const view = this.terminal.buffer.active;
    if (view.baseY !== undefined && ((lines > 0 && view.viewportY >= view.baseY) || (lines < 0 && view.viewportY <= 0))) {
      this.wheelRest = 0;
      return;
    }
    this.wheelRest += lines;
    const whole = Math.trunc(this.wheelRest);
    this.wheelRest -= whole;
    if (whole) this.terminal.scrollLines?.(whole);
  }

  /** What happens to an event of `kind` over the canvas's page (RFC 7.4). */
  private mode(record: CanvasRecord, kind: InputKind): Mode {
    return this.host.inputMode?.(record, kind) ?? 'today';
  }

  /**
   * The interactive cell of a live canvas under the event, if any (spec 3.1). With `kind`, none when the page
   * does not accept that kind under first focus: the event is then the terminal's, as over any other cell (RFC 7.4).
   */
  private target(e: { clientX: number; clientY: number }, kind?: InputKind): Target | null {
    const hit = this.terminal.cellAt(e.clientX, e.clientY);
    const binding = hit && this.terminal.getCellBinding(hit.line, hit.col);
    const def = binding && this.registry.get(binding[0]);
    if (!hit || !binding || !def || !def.interactive || def.canvas.state !== 'live') return null;
    if (kind && this.mode(def.canvas, kind) === 'terminal') return null;
    const point = canvasPoint(def, binding[2] * hit.width + hit.x, binding[1] * hit.height + hit.y, hit.width, hit.height);
    return { record: def.canvas, def, hit, binding, point };
  }

  /**
   * A captured pointer. Over the pressed texture's cells it maps as an
   * uncaptured one does (a tiled cell into the tile it repeats; a gap left by
   * fit to the nearest source edge). Outside them the pressed tile's placement
   * is extended without wrapping, and the point clamped to the canvas, so a
   * drag past the texture stops at its edge.
   */
  private capturedPoint(e: RoutedEvent): [number, number] {
    const c = this.capture!;
    const { def } = c;
    const hit = this.terminal.cellAt(e.clientX, e.clientY);
    const binding = hit && this.terminal.getCellBinding(hit.line, hit.col);
    let point: [number, number];
    if (hit && binding && binding[0] === def.handle) {
      point = canvasPoint(def, binding[2] * hit.width + hit.x, binding[1] * hit.height + hit.y, hit.width, hit.height, true)!;
    } else {
      const place = placement(def.cols * c.cellW, def.rows * c.cellH, def.w, def.h, def.scale, def.justify);
      point = [def.x + (e.clientX + c.base[0] - place.ox) / place.sx, def.y + (e.clientY + c.base[1] - place.oy) / place.sy];
    }
    c.last = [clamp(point[0], 0, c.record.width), clamp(point[1], 0, c.record.height)];
    return c.last;
  }

  private endCapture(): void {
    const c = this.capture;
    this.capture = null;
    if (!c) return;
    try {
      this.screen.releasePointerCapture?.(c.pointerId);
    } catch {
      // Not captured (a synthetic event), or already released.
    }
  }

  private focusPage(record: CanvasRecord, press = false): void {
    // The same page: a replaced one is a new frame to focus.
    if (this.focused?.record === record && this.focused.page === record.page) return;
    this.endFocus();
    // The user's press holds the keyboard against a move back by no act of theirs (a press that activates the window).
    const element = this.host.focus(record, press ? () => this.focusPage(record) : undefined);
    if (!element) return;
    // Focus leaving the frame (another pane, the tab bar) ends it, keyboard and all.
    const onBlur = () => {
      if (this.focused?.element === element) this.endFocus();
    };
    element.addEventListener('blur', onBlur);
    // The pages' layer is the document's, so hiding the pane (a tab switch)
    // leaves the frame focused: take the keyboard from a page no one can see.
    let shown: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== 'undefined') {
      shown = new IntersectionObserver((entries) => {
        if (this.focused?.element !== element || entries[entries.length - 1]?.isIntersecting !== false) return;
        this.endFocus();
        element.blur();
      });
      shown.observe(this.screen);
    }
    this.focused = { record, page: record.page, element, onBlur, shown };
    this.screen.classList.add(PAGE_FOCUSED);
  }

  private endFocus(): void {
    const focused = this.focused;
    if (!focused) return;
    this.focused = null;
    focused.element.removeEventListener('blur', focused.onBlur);
    focused.shown?.disconnect();
    this.screen.classList.remove(PAGE_FOCUSED);
  }

  /** End the capture where the page last saw the pointer: a pointercancel at the last point delivered. */
  private cancel(e: RoutedEvent): void {
    const capture = this.capture!;
    this.endCapture();
    this.send(capture.record, 'pointercancel', capture.last, e);
  }

  private enter(record: CanvasRecord, point: [number, number], e: RoutedEvent): void {
    if (this.hover?.record !== record) {
      this.leave(e);
      this.send(record, 'pointerenter', point, e);
    }
    this.hover = { record, point };
  }

  private leave(e: RoutedEvent): void {
    const hover = this.hover;
    this.hover = null;
    if (hover) this.send(hover.record, 'pointerleave', hover.point, e);
  }

  private consume(e: Event): void {
    e.preventDefault();
    e.stopPropagation();
  }

  /**
   * An event to the page: offered under first focus to a page with a handler for its kind (RFC 7.4), else
   * delivered as `_input` (modal focus); nothing for a kind the page does not accept.
   */
  private send(record: CanvasRecord, type: InputType, point: [number, number], e: RoutedEvent, t?: number | null): void {
    const how = this.mode(record, OFFERED[type][0]);
    if (how === 'today') this.post(record, type, point, e);
    // The texture under the pointer, or a captured press's.
    else if (how === 'offer') this.offerEvent(record, type, point, e, t ?? (this.capture?.record === record ? this.capture.def.id : null), () => {});
  }

  private offerEvent(record: CanvasRecord, type: InputType, point: [number, number], e: RoutedEvent, t: number | null, settle: Settle): void {
    const [kind, offered] = OFFERED[type];
    const event: Record<string, unknown> = kind === 'w'
      ? { x: point[0], y: point[1], dx: e.deltaX ?? 0, dy: e.deltaY ?? 0, mode: e.deltaMode ?? 0 }
      : { type: offered, x: point[0], y: point[1], button: e.button ?? 0, buttons: e.buttons ?? 0, pointerType: e.pointerType || 'mouse' };
    Object.assign(event, { alt: e.altKey, ctrl: e.ctrlKey, shift: e.shiftKey, meta: e.metaKey, t });
    if (this.host.offer) this.host.offer(record, kind, event, settle);
    else settle({ claimed: false, focus: false, route: 'p' }, event);
  }

  /** Delivered as `_input` (spec 3.2). */
  private post(record: CanvasRecord, type: InputType, point: [number, number], e: RoutedEvent): void {
    const wheel = type === 'wheel';
    const data: InputMessage = {
      type,
      x: point[0],
      y: point[1],
      button: e.button ?? 0,
      buttons: e.buttons ?? 0,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
      metaKey: e.metaKey,
      deltaX: wheel ? e.deltaX ?? 0 : 0,
      deltaY: wheel ? e.deltaY ?? 0 : 0,
      deltaMode: wheel ? e.deltaMode ?? 0 : 0,
      pointerId: pointerIdOf(e),
      pointerType: e.pointerType || 'mouse',
    };
    this.host.post(record, { name: '_input', data });
  }
}
