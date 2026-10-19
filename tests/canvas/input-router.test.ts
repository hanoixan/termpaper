import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CanvasRecord } from '../../src/canvas/host';
import { InputRouter } from '../../src/canvas/input';
import { TextureOptions, TextureRegistry } from '../../src/canvas/registry';
import { FakePage } from './fakes';

const CW = 10;
const CH = 20;

/** A pane whose cells are 10 × 20 CSS pixels from the viewport's origin. */
function setup() {
  const screen = document.createElement('div');
  document.body.appendChild(screen);
  const bindings = new Map<string, [number, number, number]>();
  const terminal = {
    rows: 24,
    cols: 80,
    buffer: { active: { viewportY: 0 } },
    cellAt: (x: number, y: number) => (x < 0 || y < 0 || x >= 800 || y >= 480 ? undefined
      : { line: Math.floor(y / CH), col: Math.floor(x / CW), x: x % CW, y: y % CH, width: CW, height: CH }),
    getCellBinding: (line: number, col: number) => bindings.get(`${line},${col}`),
    focus: vi.fn(),
  };
  const registry = new TextureRegistry<CanvasRecord>();
  const posted: { record: CanvasRecord; data: any }[] = [];
  const host = {
    post: (record: CanvasRecord, m: any) => posted.push({ record, data: m.data }),
    focus: vi.fn((_record: CanvasRecord): HTMLElement | null => null),
  };
  const router = new InputRouter(terminal, screen, registry, host);
  const canvas = (id: number, w: number, h: number) => new CanvasRecord(id, w, h, new FakePage('', w, h));
  const texture = (t: number, record: CanvasRecord, keys: TextureOptions) => registry.define(1, t, { canvas: record, ...keys });
  /** Bind texture t's rows × cols with the top-left at (row0, col0), as a dr does. */
  const draw = (t: number, row0: number, col0: number) => {
    const def = registry.lookup(1, t)!;
    for (let r = 0; r < def.rows; r++) for (let c = 0; c < def.cols; c++) bindings.set(`${row0 + r},${col0 + c}`, [def.handle, r, c]);
  };
  const fire = (type: string, x: number, y: number, init: MouseEventInit = {}) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...init });
    Object.assign(e, { pointerId: 1, pointerType: 'mouse' });
    screen.dispatchEvent(e);
    return e;
  };
  const types = () => posted.map((p) => p.data.type);
  const last = () => posted[posted.length - 1];
  return { screen, terminal, registry, posted, router, canvas, texture, draw, fire, types, last, host, bindings };
}

describe('InputRouter (RFC 9.11, spec 3)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('delivers a press on an interactive cell to its page at the canvas pixel, and stops it there', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    const e = t.fire('pointerdown', 33, 45, { buttons: 1 });
    expect(t.types()).toEqual(['pointerenter', 'pointerdown']);
    expect(t.posted[1].record).toBe(a);
    expect(t.posted[1].data).toEqual({
      type: 'pointerdown', x: 13, y: 25, button: 0, buttons: 1, ctrlKey: false, altKey: false, metaKey: false,
      deltaX: 0, deltaY: 0, deltaMode: 0, pointerId: 1, pointerType: 'mouse',
    });
    expect(e.defaultPrevented).toBe(true);
  });

  it('leaves unbound cells, cells without in, Shift presses and frozen canvases to xterm', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.texture(2, a, { rows: 1, cols: 4 });
    t.draw(1, 1, 2);
    t.draw(2, 5, 0);
    const events = [t.fire('pointerdown', 5, 5), t.fire('pointerdown', 5, 105), t.fire('pointerdown', 33, 45, { shiftKey: true })];
    a.state = 'frozen';
    events.push(t.fire('pointerdown', 33, 45));
    expect(t.posted).toEqual([]);
    expect(events.map((e) => e.defaultPrevented)).toEqual([false, false, false, false]);
  });

  it('does not deliver a point in a gap left by fit, but keeps it from xterm', () => {
    const t = setup();
    const b = t.canvas(2, 80, 20); // fitted into 40 × 40 as 40 × 10, 15 px from the top
    t.texture(3, b, { rows: 2, cols: 4, interactive: true });
    t.draw(3, 4, 0);
    const gap = t.fire('pointerdown', 5, 85);
    expect(t.posted).toEqual([]);
    expect(gap.defaultPrevented).toBe(true);
    t.fire('pointerdown', 20, 100);
    expect(t.last().data).toMatchObject({ type: 'pointerdown', x: 40, y: 10 });
  });

  it('sends moves and the release to the pressed page even outside its cells, clamped to the canvas', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.fire('pointermove', 24, 22, { buttons: 1 });
    t.fire('pointermove', 500, 400, { buttons: 1 });
    t.fire('pointerup', 500, 400);
    t.fire('pointermove', 500, 400);
    expect(t.types()).toEqual(['pointerenter', 'pointerdown', 'pointermove', 'pointermove', 'pointerup', 'pointerleave']);
    expect(t.posted.slice(2, 5).map((p) => [p.data.x, p.data.y])).toEqual([[4, 2], [40, 40], [40, 40]]);
    expect(t.posted.every((p) => p.record === a)).toBe(true);
  });

  it('sends enter and leave as the pointer moves between pages', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    const c = t.canvas(3, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.texture(4, c, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.draw(4, 1, 10);
    t.fire('pointermove', 25, 25);
    t.fire('pointermove', 105, 25);
    t.fire('pointermove', 300, 300);
    expect(t.types()).toEqual(['pointerenter', 'pointermove', 'pointerleave', 'pointerenter', 'pointermove', 'pointerleave']);
    expect(t.posted.map((p) => p.record.id)).toEqual([1, 1, 1, 3, 3, 3]);
  });

  it('sends wheel turns with their deltas', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 33, clientY: 45, deltaY: 120, deltaMode: 0 });
    t.screen.dispatchEvent(e);
    expect(t.last().data).toMatchObject({ type: 'wheel', x: 13, y: 25, deltaX: 0, deltaY: 120, deltaMode: 0 });
    expect(e.defaultPrevented).toBe(true);
  });

  it('ends a capture when its canvas freezes', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    const before = t.posted.length;
    a.state = 'frozen';
    t.router.canvasFrozen(a);
    t.fire('pointermove', 34, 46, { buttons: 1 });
    t.fire('pointerup', 34, 46);
    expect(t.posted.length).toBe(before);
  });

  it('delivers every texture of one canvas to the same page; the pixel tells them apart', () => {
    const t = setup();
    const d = t.canvas(4, 80, 40);
    t.texture(5, d, { x: 0, w: 40, rows: 2, cols: 4, interactive: true });
    t.texture(6, d, { x: 40, w: 40, rows: 2, cols: 4, interactive: true });
    t.draw(6, 6, 0);
    t.fire('pointerdown', 13, 145);
    // toBe, not a deep match: a record's page holds a frame window, which deep equality walks for seconds.
    expect(t.last().record).toBe(d);
    expect(t.last().data).toMatchObject({ type: 'pointerdown', x: 53, y: 25 });
  });

  it('stops listening when disposed', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.router.dispose();
    t.fire('pointerdown', 33, 45);
    expect(t.posted).toEqual([]);
  });

  it('keeps the compatibility mouse events of routed points from xterm', () => {
    const t = setup();
    const parent = document.createElement('div');
    document.body.appendChild(parent);
    parent.appendChild(t.screen);
    const seen: string[] = [];
    for (const type of ['mousemove', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu']) {
      parent.addEventListener(type, (e) => seen.push(`${type} ${(e as MouseEvent).clientX}`));
    }
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('mousemove', 33, 45); // over an interactive cell: routed, so stopped
    t.fire('mousemove', 5, 5); // an ordinary cell
    t.fire('mousemove', 33, 45, { shiftKey: true }); // Shift: a text selection
    t.fire('mousemove', 34, 45, { buttons: 1 }); // a drag that began elsewhere
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    for (const type of ['mousedown', 'mousemove', 'mouseup']) t.fire(type, 500, 400);
    t.fire('pointerup', 500, 400);
    t.fire('mouseup', 500, 400);
    t.fire('click', 500, 400);
    t.fire('dblclick', 500, 400); // after a second click on the page
    t.fire('contextmenu', 33, 45);
    t.fire('pointerdown', 5, 5);
    for (const type of ['mousedown', 'mouseup', 'click']) t.fire(type, 5, 5);
    expect(seen).toEqual(['mousemove 5', 'mousemove 33', 'mousemove 34', 'mousedown 5', 'mouseup 5', 'click 5']);
  });

  it('ends a capture whose pointer capture was lost, cancelling the drag on the page', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.fire('lostpointercapture', 33, 45);
    expect(t.types()).toEqual(['pointerenter', 'pointerdown', 'pointercancel', 'pointerleave']);
    expect(t.fire('pointerdown', 5, 5).defaultPrevented).toBe(false);
    expect(t.posted.length).toBe(4);
  });

  it('ends a stale capture when its pointer is pressed again, then routes the press', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('pointerdown', 33, 45, { buttons: 1 }); // its release was never seen
    expect(t.fire('pointerdown', 5, 5).defaultPrevented).toBe(false);
    expect(t.types()).toEqual(['pointerenter', 'pointerdown', 'pointercancel', 'pointerleave']);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.fire('pointerdown', 34, 45, { buttons: 1 });
    expect(t.types().slice(4)).toEqual(['pointerenter', 'pointerdown', 'pointercancel', 'pointerdown']);
  });

  it('releases the pointer capture when disposed', () => {
    const t = setup();
    Object.assign(t.screen, { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() });
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    expect(t.screen.setPointerCapture).toHaveBeenCalledWith(1);
    t.router.dispose();
    expect(t.screen.releasePointerCapture).toHaveBeenCalledWith(1);
  });

  it('maps a captured drag over the pressed texture\'s tiles into the tile they repeat, and clamps it past them without wrapping', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true, edges: 'tc' });
    const handle = t.registry.lookup(1, 1)!.handle;
    // Two tiles side by side: columns 2–9, offsets 0–7.
    for (let r = 0; r < 2; r++) for (let c = 0; c < 8; c++) t.bindings.set(`${1 + r},${2 + c}`, [handle, r, c]);
    t.fire('pointerdown', 73, 45, { buttons: 1 }); // the second tile: offset 5, (13, 25)
    t.fire('pointermove', 33, 45, { buttons: 1 }); // the first tile, same pixel
    t.fire('pointermove', 150, 45, { buttons: 1 }); // past the right tile: the canvas's right edge
    t.fire('pointermove', 5, 45, { buttons: 1 }); // left of the left tile: its left edge
    t.fire('pointermove', 73, 300, { buttons: 1 }); // below the pressed tile: its bottom edge
    expect(t.posted.slice(1).map((p) => [p.data.type, p.data.x, p.data.y])).toEqual([
      ['pointerdown', 13, 25], ['pointermove', 13, 25], ['pointermove', 40, 25], ['pointermove', 0, 25], ['pointermove', 13, 40],
    ]);
  });

  it('leaves a move with a button held, but no press on a page, to xterm', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    const e = t.fire('pointermove', 33, 45, { buttons: 1 });
    expect(t.types()).toEqual([]);
    expect(e.defaultPrevented).toBe(false);
  });

  it('takes enter and leave only for the screen itself, not its descendants', () => {
    const t = setup();
    const child = document.createElement('div');
    t.screen.appendChild(child);
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    const enter = new MouseEvent('pointerenter', { clientX: 33, clientY: 45 });
    child.dispatchEvent(enter);
    expect(t.types()).toEqual([]);
    t.fire('pointermove', 33, 45);
    child.dispatchEvent(new MouseEvent('pointerleave', { clientX: 300, clientY: 300 }));
    expect(t.types()).toEqual(['pointerenter', 'pointermove']);
  });
});
