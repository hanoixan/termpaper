import { placement, sourcePoint, wrapAxis } from 'xterm-webgl/canvas/Geometry';
import type { CanvasRecord } from './host';
import type { TextureDef, TextureRegistry } from './registry';
import type { CellHit } from './types';

/** What the router needs of the patched terminal (src/canvas/xterm-patch.d.ts). */
export interface InputTerminal {
  cellAt(clientX: number, clientY: number): CellHit | undefined;
  getCellBinding(line: number, col: number): readonly [number, number, number] | undefined;
  focus(): void;
}

/** What the router needs of the canvas host. */
export interface InputHost {
  post(record: CanvasRecord, message: unknown): void;
}

export type InputType = 'pointerdown' | 'pointermove' | 'pointerup' | 'pointercancel' | 'pointerenter' | 'pointerleave' | 'wheel';

/** An `_input` message's data (spec 3.2). x and y are canvas pixels. */
export interface InputMessage {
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
  /** Added to a client point, gives the point in the pressed texture's unwrapped rectangle. */
  base: [number, number];
  cellW: number;
  cellH: number;
}

const ROUTED = ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerenter', 'pointerleave', 'wheel'] as const;

const pointerIdOf = (e: RoutedEvent) => (typeof e.pointerId === 'number' ? e.pointerId : 1);

/**
 * Input to interactive textures for one pane (RFC 9.11, spec 3). It listens on
 * the terminal's screen element in the capture phase, before xterm's own
 * handlers. Events over interactive cells of live canvases go to their pages
 * as `_input` and stop there (preventDefault on pointerdown also stops the
 * mouse events xterm selects and reports with). Everything else, and anything
 * with Shift held (a text selection, spec 3.4), is left to xterm.
 */
export class InputRouter {
  private capture: Capture | null = null;
  private hover: { record: CanvasRecord; point: [number, number] } | null = null;
  private readonly onEvent = (event: Event) => this.route(event as RoutedEvent);

  constructor(
    private readonly terminal: InputTerminal,
    private readonly screen: HTMLElement,
    private readonly registry: TextureRegistry<CanvasRecord>,
    private readonly host: InputHost,
  ) {
    for (const type of ROUTED) screen.addEventListener(type, this.onEvent, { capture: true, passive: false });
  }

  /** A canvas froze: it takes no more input (RFC 9.11). */
  canvasFrozen(record: CanvasRecord): void {
    if (this.capture?.record === record) this.endCapture();
    if (this.hover?.record === record) this.hover = null;
  }

  dispose(): void {
    for (const type of ROUTED) this.screen.removeEventListener(type, this.onEvent, { capture: true });
    this.capture = null;
    this.hover = null;
  }

  private route(e: RoutedEvent): void {
    switch (e.type) {
      case 'pointerdown': return this.down(e);
      case 'pointermove':
      case 'pointerenter': return this.move(e);
      case 'pointerup':
      case 'pointercancel': return this.up(e);
      case 'pointerleave': if (!this.capture) this.leave(e); return;
      case 'wheel': return this.wheel(e);
    }
  }

  private down(e: RoutedEvent): void {
    if (this.capture) {
      // Another pointer while one is captured: the captured page keeps the input.
      this.consume(e);
      return;
    }
    if (e.shiftKey) return; // Shift starts a text selection (spec 3.4)
    const target = this.target(e);
    if (!target) return;
    this.consume(e);
    if (!target.point) return; // a gap left by fit: not delivered
    this.enter(target.record, target.point, e);
    const { hit, binding } = target;
    this.capture = {
      record: target.record,
      def: target.def,
      pointerId: pointerIdOf(e),
      base: [binding[2] * hit.width + hit.x - e.clientX, binding[1] * hit.height + hit.y - e.clientY],
      cellW: hit.width,
      cellH: hit.height,
    };
    try {
      this.screen.setPointerCapture?.(pointerIdOf(e));
    } catch {
      // A synthetic event has no active pointer to capture; the router still routes to the page.
    }
    this.send(target.record, 'pointerdown', target.point, e);
  }

  private move(e: RoutedEvent): void {
    if (this.capture) {
      if (pointerIdOf(e) !== this.capture.pointerId) return;
      this.consume(e);
      this.send(this.capture.record, 'pointermove', this.capturedPoint(e), e);
      return;
    }
    const target = e.shiftKey ? null : this.target(e);
    if (!target?.point) {
      this.leave(e);
      if (target) this.consume(e);
      return;
    }
    this.consume(e);
    this.enter(target.record, target.point, e);
    this.send(target.record, 'pointermove', target.point, e);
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
    if (this.capture) {
      this.consume(e);
      this.send(this.capture.record, 'wheel', this.capturedPoint(e), e);
      return;
    }
    if (e.shiftKey) return;
    const target = this.target(e);
    if (!target) return;
    this.consume(e);
    if (target.point) this.send(target.record, 'wheel', target.point, e);
  }

  /** The interactive cell of a live canvas under the event, if any (spec 3.1). */
  private target(e: { clientX: number; clientY: number }): Target | null {
    const hit = this.terminal.cellAt(e.clientX, e.clientY);
    const binding = hit && this.terminal.getCellBinding(hit.line, hit.col);
    const def = binding && this.registry.get(binding[0]);
    if (!hit || !binding || !def || !def.interactive || def.canvas.state !== 'live') return null;
    const point = canvasPoint(def, binding[2] * hit.width + hit.x, binding[1] * hit.height + hit.y, hit.width, hit.height);
    return { record: def.canvas, def, hit, binding, point };
  }

  /** A captured pointer, through the pressed texture's geometry even outside its cells, clamped to the canvas. */
  private capturedPoint(e: RoutedEvent): [number, number] {
    const c = this.capture!;
    const [x, y] = canvasPoint(c.def, e.clientX + c.base[0], e.clientY + c.base[1], c.cellW, c.cellH, true)!;
    return [clamp(x, 0, c.record.width), clamp(y, 0, c.record.height)];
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

  private send(record: CanvasRecord, type: InputType, point: [number, number], e: RoutedEvent): void {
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
