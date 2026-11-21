import { beforeEach, describe, expect, it, vi } from 'vitest';

// The presses here are made by the test, standing in for the user's own (src/trusted.ts).
vi.mock('../../src/trusted', () => ({ trustedInput: () => true, relayFromUser: (_source: Event, made: Event) => made }));
import { CanvasRecord } from '../../src/canvas/host';
import { InputRouter } from '../../src/canvas/input';
import { wirePaneRightClick } from '../../src/pane-right-click';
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

  it('says where a page takes the mouse: its interactive cells, and anywhere while it holds a press', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.texture(2, a, { rows: 1, cols: 4 });
    t.draw(1, 1, 2);
    t.draw(2, 5, 0);
    expect(t.router.pageAt(33, 45)).toBe(true);
    expect(t.router.pageAt(5, 5)).toBe(false);
    expect(t.router.pageAt(5, 105)).toBe(false);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    expect(t.router.pageAt(500, 400)).toBe(true);
    t.fire('pointerup', 33, 45);
    expect(t.router.pageAt(500, 400)).toBe(false);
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

  it('gives a canvas\'s area: the bounding box of the viewport cells bound to it', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    const other = t.canvas(2, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.screen.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 480, width: 800, height: 480 }) as DOMRect;
    expect(t.router.areaOf(a)).toEqual({ left: 20, top: 20, right: 60, bottom: 60 });
    expect(t.router.areaOf(other)).toBeNull();
  });

  it('outlines the key page around its own cells, follows them, and takes the outline off (retest bug 1)', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.screen.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 480, width: 800, height: 480 }) as DOMRect;
    t.router.outline(a);
    const box = t.screen.querySelector<HTMLElement>('.termpaper-key-page-box')!;
    expect([box.style.left, box.style.top, box.style.width, box.style.height]).toEqual(['20px', '20px', '40px', '40px']);
    expect(t.screen.classList.contains('termpaper-key-page')).toBe(false); // not the pane's whole screen
    t.screen.getBoundingClientRect = () => ({ left: 0, top: -10, right: 800, bottom: 470, width: 800, height: 480 }) as DOMRect;
    t.router.placeOutline(); // the cells stay where they are in the screen
    expect(box.style.top).toBe('20px');
    t.router.outline(null);
    expect(t.screen.querySelector('.termpaper-key-page-box')).toBeNull();
  });

  it('delivers a browser pointercancel during a capture to the pressed page, and ends the capture', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    const cancel = t.fire('pointercancel', 500, 400);
    expect(cancel.defaultPrevented).toBe(true);
    expect(t.posted.slice(2).map((p) => [p.data.type, p.data.x, p.data.y])).toEqual([['pointercancel', 40, 40], ['pointerleave', 13, 25]]);
    expect(t.fire('pointermove', 500, 400, { buttons: 1 }).defaultPrevented).toBe(false); // no longer captured
    expect(t.posted).toHaveLength(4);
  });

  it('sends a wheel turn during a capture to the pressed page, wherever the pointer is', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    const e = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 500, clientY: 400, deltaY: -120 });
    t.screen.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(t.last().record).toBe(a);
    expect(t.last().data).toMatchObject({ type: 'wheel', x: 40, y: 40, deltaY: -120 });
  });

  it('released over another page: the release goes to the pressed page, which is left, and the other is entered', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    const c = t.canvas(3, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.texture(4, c, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.draw(4, 1, 10);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.fire('pointerup', 105, 25);
    expect(t.posted.map((p) => [p.record.id, p.data.type])).toEqual([
      [1, 'pointerenter'], [1, 'pointerdown'], [1, 'pointerup'], [1, 'pointerleave'], [3, 'pointerenter'],
    ]);
    expect([t.posted[2].data.x, t.posted[2].data.y]).toEqual([40, 5]); // clamped to a's canvas, at the pointer's row
    expect([t.posted[4].data.x, t.posted[4].data.y]).toEqual([5, 5]); // c's own pixel
  });

  it('maps a cell bound at an offset into the texture (a draw run with o=) from that offset', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    const handle = t.registry.lookup(1, 1)!.handle;
    // o=2,1: the run starts at the texture's column 2, row 1; drawn at the screen's row 5, column 0.
    t.bindings.set('5,0', [handle, 1, 2]);
    t.bindings.set('5,1', [handle, 1, 3]);
    t.fire('pointerdown', 3, 105);
    expect(t.last().data).toMatchObject({ type: 'pointerdown', x: 23, y: 25 }); // column 2 × 10 + 3, row 1 × 20 + 5
    t.fire('pointerup', 3, 105);
    t.fire('pointerdown', 17, 119);
    expect(t.last().data).toMatchObject({ type: 'pointerdown', x: 37, y: 39 });
  });

  it('maps through stretch, fill and a source rectangle, by numbers worked out by hand', () => {
    // Each texture is 2 × 4 cells (a 40 × 40 rectangle), drawn at row 1, column 2; the press is at (13, 25) in it.
    const cases: [string, number, number, TextureOptions, [number, number]][] = [
      // stretch 100 × 50 into 40 × 40: x / 0.4, y / 0.8
      ['stretch', 100, 50, { scale: 'stretch' }, [32.5, 31.25]],
      // fill 80 × 20 into 40 × 40: scale 2, the image 160 wide, centred 60 px left of the rectangle
      ['fill', 80, 20, { scale: 'fill' }, [36.5, 12.5]],
      // fit the source rectangle (10, 5) 20 × 20 into 40 × 40: scale 2, from its corner
      ['source rectangle', 40, 40, { x: 10, y: 5, w: 20, h: 20 }, [16.5, 17.5]],
    ];
    for (const [label, w, h, keys, expected] of cases) {
      const t = setup();
      const a = t.canvas(1, w, h);
      t.texture(1, a, { rows: 2, cols: 4, interactive: true, ...keys });
      t.draw(1, 1, 2);
      t.fire('pointerdown', 33, 45);
      expect([label, t.last().data.x, t.last().data.y]).toEqual([label, ...expected]);
      t.router.dispose();
      document.body.innerHTML = '';
    }
  });

  it('does not scan the cells of a pane that shows nothing (a hidden tab or pane)', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    const scan = vi.spyOn(t.terminal, 'getCellBinding');
    expect(t.router.areaOf(a)).toBeNull();
    expect(scan).not.toHaveBeenCalled();
  });
});

describe('keyboard focus (RFC 9.11, spec 3.3)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  function focusSetup() {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    const element = document.createElement('iframe');
    document.body.appendChild(element);
    t.host.focus.mockImplementation(() => element);
    return { ...t, a, element };
  }

  it('a press on an interactive cell focuses its page and outlines the pane; a press elsewhere ends it', () => {
    const t = focusSetup();
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.fire('pointerup', 33, 45);
    expect(t.host.focus).toHaveBeenCalledWith(t.a, expect.any(Function));
    expect(t.router.focusedCanvas).toBe(t.a);
    expect(t.screen.classList.contains('termpaper-page-focused')).toBe(true);
    t.fire('pointerdown', 5, 5);
    expect(t.router.focusedCanvas).toBeNull();
    expect(t.screen.classList.contains('termpaper-page-focused')).toBe(false);
  });

  it('a press in a gap left by fit ends the page\'s focus and gives the keyboard back to the terminal', () => {
    const t = focusSetup();
    const b = t.canvas(2, 80, 20); // fitted into 40 × 40 as 40 × 10, 15 px from the top
    t.texture(3, b, { rows: 2, cols: 4, interactive: true });
    t.draw(3, 4, 0);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.fire('pointerup', 33, 45);
    expect(t.router.focusedCanvas).toBe(t.a);
    const gap = t.fire('pointerdown', 5, 85); // consumed, so xterm does not take the keyboard itself
    expect(gap.defaultPrevented).toBe(true);
    expect(t.router.focusedCanvas?.id ?? null).toBeNull(); // an id: a failing match must not print the record's frame
    expect(t.screen.classList.contains('termpaper-page-focused')).toBe(false);
    expect(t.terminal.focus).toHaveBeenCalledTimes(1);
  });

  it('a router disposed while a page has the keyboard takes the pane\'s outline off', () => {
    const t = focusSetup();
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    expect(t.screen.classList.contains('termpaper-page-focused')).toBe(true);
    t.router.dispose();
    expect(t.screen.classList.contains('termpaper-page-focused')).toBe(false);
    expect(t.router.focusedCanvas).toBeNull();
  });

  it('Escape in the page (_focus_release) gives the keyboard back to the terminal', () => {
    const t = focusSetup();
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.router.focusReleased(t.canvas(9, 1, 1));
    expect(t.terminal.focus).not.toHaveBeenCalled();
    t.router.focusReleased(t.a);
    expect(t.terminal.focus).toHaveBeenCalledTimes(1);
    expect(t.router.focusedCanvas).toBeNull();
  });

  it('a canvas that freezes gives the keyboard back to the terminal', () => {
    const t = focusSetup();
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.a.state = 'frozen';
    t.router.canvasFrozen(t.a);
    expect(t.terminal.focus).toHaveBeenCalledTimes(1);
    expect(t.screen.classList.contains('termpaper-page-focused')).toBe(false);
  });

  it('focus moving to another pane ends it, without taking the keyboard back', () => {
    const t = focusSetup();
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.element.dispatchEvent(new FocusEvent('blur'));
    expect(t.router.focusedCanvas).toBeNull();
    expect(t.terminal.focus).not.toHaveBeenCalled();
  });

  it('a press focuses the canvas again once its page was replaced, even unannounced', () => {
    const t = focusSetup();
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    t.fire('pointerup', 33, 45);
    t.a.page = new FakePage('', 40, 40);
    t.fire('pointerdown', 33, 45, { buttons: 1 });
    expect(t.host.focus).toHaveBeenCalledTimes(2);
    expect(t.router.focusedCanvas).toBe(t.a);
  });

  it('a pane that is hidden (a tab switch) takes the keyboard from its page, without taking it back', () => {
    const observers: { callback: IntersectionObserverCallback; observed: Element[]; disconnected: boolean }[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      readonly entry: (typeof observers)[number];
      constructor(callback: IntersectionObserverCallback) {
        this.entry = { callback, observed: [], disconnected: false };
        observers.push(this.entry);
      }
      observe(el: Element) { this.entry.observed.push(el); }
      disconnect() { this.entry.disconnected = true; }
    });
    try {
      const t = focusSetup();
      const blur = vi.spyOn(t.element, 'blur');
      t.fire('pointerdown', 33, 45, { buttons: 1 });
      expect(observers).toHaveLength(1);
      expect(observers[0].observed).toEqual([t.screen]);
      const report = (isIntersecting: boolean) =>
        observers[0].callback([{ isIntersecting } as IntersectionObserverEntry], {} as IntersectionObserver);
      report(true); // the first report: still shown
      expect(t.router.focusedCanvas).toBe(t.a);
      report(false);
      expect(t.router.focusedCanvas).toBeNull();
      expect(t.screen.classList.contains('termpaper-page-focused')).toBe(false);
      expect(blur).toHaveBeenCalled();
      expect(observers[0].disconnected).toBe(true);
      expect(t.terminal.focus).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('attachCanvasMode', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  const io = {
    writeTerminal: () => {},
    writePty: () => {},
    requestFrame: (fn: () => void) => fn(),
    promptConsent: () => {},
    metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
  };

  /** A fake terminal opened in the document: its element holds an .xterm-screen. */
  async function openedTerminal(cellAt: () => unknown = () => undefined, getCellBinding: () => unknown = () => undefined) {
    const { fakeTerminal } = await import('./fakes');
    const element = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    element.appendChild(screen);
    document.body.appendChild(element);
    const opened = Object.assign(fakeTerminal(), { element, cellAt, getCellBinding, focus: vi.fn() });
    return { opened, screen };
  }

  it('gives the window\'s audio pages a resolver for its live canvas pages only, removed with the pane', async () => {
    const { attachCanvasMode } = await import('../../src/canvas/attach');
    const { PaneProtocol } = await import('../../src/protocol/pane-protocol');
    const { fakeFactory } = await import('./fakes');
    const { opened, screen } = await openedTerminal();
    screen.getBoundingClientRect = () => ({ left: 1, top: 2, right: 3, bottom: 4, width: 2, height: 2 }) as DOMRect;
    let resolver: ((source: MessageEventSource) => any) | null = null;
    const removed = vi.fn();
    const audio = { addResolver: (r: typeof resolver) => { resolver = r; return { dispose: removed }; } };
    const { factory, pages } = fakeFactory();
    const protocol = new PaneProtocol(io);
    const mode = attachCanvasMode(opened as never, protocol, factory, audio as never);
    const record = mode.handler.host.create('', 10, 20);
    const page = resolver!(pages[0].window);
    expect(page).toBeDefined();
    expect(page.viewport()).toMatchObject({ left: 1, top: 2, right: 3, bottom: 4 });
    expect(page.area()).toBeNull(); // no cell is bound to it
    page.arm({ left: 5, top: 6, right: 29, bottom: 30 });
    page.disarm();
    expect([pages[0].armed, pages[0].disarmed]).toEqual([[{ left: 5, top: 6, right: 29, bottom: 30 }], 1]);
    expect(resolver!(window)).toBeUndefined(); // a source that is none of its pages
    mode.handler.host.freeze(record, 'released');
    expect(resolver!(pages[0].window)).toBeUndefined(); // a frozen canvas's page is skipped
    protocol.dispose();
    expect(removed).toHaveBeenCalled();
  });

  it('gives an opened terminal a router, disposed with the pane, and an unopened one none', async () => {
    const { attachCanvasMode } = await import('../../src/canvas/attach');
    const { PaneProtocol } = await import('../../src/protocol/pane-protocol');
    const { fakeFactory, fakeTerminal } = await import('./fakes');
    const { opened, screen } = await openedTerminal();
    const protocol = new PaneProtocol(io);
    const mode = attachCanvasMode(opened as never, protocol, fakeFactory().factory);
    expect(mode.router).not.toBeNull();
    const removed = vi.spyOn(screen, 'removeEventListener');
    protocol.dispose();
    expect(removed).toHaveBeenCalled();
    const unopened = attachCanvasMode(fakeTerminal() as never, new PaneProtocol(io), fakeFactory().factory);
    expect(unopened.router).toBeNull();
  });

  it('a freeze ends the capture and the keyboard, and _focus_release gives the keyboard back, through the host', async () => {
    const { attachCanvasMode } = await import('../../src/canvas/attach');
    const { PaneProtocol } = await import('../../src/protocol/pane-protocol');
    const { fakeFactory, fromPage } = await import('./fakes');
    let handle = 0;
    const { opened, screen } = await openedTerminal(
      () => ({ line: 0, col: 0, x: 5, y: 5, width: 10, height: 20 }),
      () => [handle, 0, 0],
    );
    const released = vi.fn();
    Object.assign(screen, { setPointerCapture: () => {}, releasePointerCapture: released });
    const { factory, pages } = fakeFactory();
    const mode = attachCanvasMode(opened as never, new PaneProtocol(io), factory);
    const fire = (type: string) => {
      const e = Object.assign(
        new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 5, clientY: 5, buttons: 1 }),
        { pointerId: 1, pointerType: 'mouse' },
      );
      screen.dispatchEvent(e);
      return e.defaultPrevented;
    };

    const a = mode.handler.host.create('', 10, 20);
    mode.handler.registry.define(1, 1, { canvas: a, rows: 1, cols: 1, interactive: true });
    handle = mode.handler.registry.lookup(1, 1)!.handle;
    fire('pointerdown');
    expect(pages[0].focused).toBe(1);
    expect(mode.router!.focusedCanvas).toBe(a);
    expect(fire('pointermove')).toBe(true); // captured
    mode.handler.host.freeze(a, 'released');
    expect(released).toHaveBeenCalledWith(1);
    expect(fire('pointermove')).toBe(false); // the capture ended: a drag is xterm's again
    expect(opened.focus).toHaveBeenCalledTimes(1);
    expect(mode.router!.focusedCanvas).toBeNull();

    const b = mode.handler.host.create('', 10, 20);
    mode.handler.registry.define(1, 2, { canvas: b, rows: 1, cols: 1, interactive: true });
    handle = mode.handler.registry.lookup(1, 2)!.handle;
    fire('pointerdown');
    expect(mode.router!.focusedCanvas).toBe(b);
    fromPage(pages[1], '_focus_release');
    expect(opened.focus).toHaveBeenCalledTimes(2);
    expect(mode.router!.focusedCanvas).toBeNull();

    // A live canvas discarded without freezing takes no more input, nor the keyboard.
    fire('pointerdown');
    expect(mode.router!.focusedCanvas).toBe(b);
    mode.handler.host.discard(b);
    expect(mode.router!.focusedCanvas).toBeNull();
    expect(opened.focus).toHaveBeenCalledTimes(3);
  });

  it('moves the keyboard to the replacement of a focused page (RFC 9.2), and the outline stays', async () => {
    const { attachCanvasMode } = await import('../../src/canvas/attach');
    const { PaneProtocol } = await import('../../src/protocol/pane-protocol');
    const { fakeFactory, fromPage } = await import('./fakes');
    let handle = 0;
    const { opened, screen } = await openedTerminal(
      () => ({ line: 0, col: 0, x: 5, y: 5, width: 10, height: 20 }),
      () => [handle, 0, 0],
    );
    const { factory, pages } = fakeFactory();
    const mode = attachCanvasMode(opened as never, new PaneProtocol(io), factory);
    const fire = (type: string) => screen.dispatchEvent(Object.assign(
      new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 5, clientY: 5, buttons: 1 }),
      { pointerId: 1, pointerType: 'mouse' },
    ));
    const a = mode.handler.host.create('', 10, 20);
    mode.handler.registry.define(1, 1, { canvas: a, rows: 1, cols: 1, interactive: true });
    handle = mode.handler.registry.lookup(1, 1)!.handle;
    fire('pointerdown');
    fire('pointerup');
    expect(pages[0].focused).toBe(1);

    // Should the browser fire blur on the old frame as it is removed, the keyboard still moves.
    const old = pages[0];
    old.destroy = () => {
      old.iframe.dispatchEvent(new FocusEvent('blur'));
      old.destroyed = true;
    };
    mode.handler.host.replace(a, '<p>');
    fromPage(pages[1], '_frame');
    expect(old.destroyed).toBe(true);
    expect(a.page).toBe(pages[1]);
    expect(pages[1].focused).toBe(1);
    expect(mode.router!.focusedCanvas).toBe(a);
    expect(screen.classList.contains('termpaper-page-focused')).toBe(true);
    pages[0].iframe.dispatchEvent(new FocusEvent('blur')); // the old frame's blur no longer counts
    expect(mode.router!.focusedCanvas).toBe(a);
    fire('pointerdown');
    expect(pages[1].focused).toBe(1);
    expect(mode.router!.focusedCanvas).toBe(a);
    pages[1].iframe.dispatchEvent(new FocusEvent('blur'));
    expect(mode.router!.focusedCanvas).toBeNull();
  });

  it('keeps the canvas pages layer and its frames from taking the pointer hits meant for the screen', async () => {
    const { attachCanvasMode } = await import('../../src/canvas/attach');
    const { PaneProtocol } = await import('../../src/protocol/pane-protocol');
    const { createIframePage } = await import('../../src/canvas/page');
    const { opened } = await openedTerminal();
    const mode = attachCanvasMode(opened as never, new PaneProtocol(io), createIframePage);
    const layer = document.querySelector<HTMLElement>('.canvas-pages')!;
    expect(layer.style.pointerEvents).toBe('none');
    const record = mode.handler.host.create('', 10, 20);
    const frame = layer.querySelector('iframe')!;
    expect(record.page!.element).toBe(frame);
    expect(frame.style.pointerEvents).toBe('none');
  });
});

describe('InputRouter: a file dropped on a canvas page (RFC appendix B.3, drop)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  const dragEvent = (type: string, x: number, y: number, files: File[]) => {
    const e = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y }) as MouseEvent & { dataTransfer: unknown };
    Object.defineProperty(e, 'dataTransfer', { value: { files, dropEffect: 'none' } });
    return e;
  };

  it('goes to the page whose interactive cells it lands on, as the shield hands one to line feed content', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    const file = new File(['hi'], 'a.txt', { type: 'text/plain' });
    const over = dragEvent('dragover', 33, 45, [file]);
    t.screen.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    const drop = dragEvent('drop', 33, 45, [file]);
    t.screen.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
    const sent = t.posted.filter((p) => Array.isArray(p.data));
    expect(sent).toHaveLength(1);
    expect(sent[0].record).toBe(a);
    expect(sent[0].data).toEqual([file]);
  });

  it('is left alone on plain cells (the document refuses it) and on a page that takes no input', () => {
    const t = setup();
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4 });
    t.draw(1, 1, 2);
    const file = new File(['hi'], 'a.txt');
    for (const [x, y] of [[33, 45], [400, 300]]) {
      const drop = dragEvent('drop', x, y, [file]);
      t.screen.dispatchEvent(drop);
      expect(drop.defaultPrevented).toBe(false);
    }
    expect(t.posted).toEqual([]);
  });
});

describe('a Mac Ctrl+click over a canvas page (pane-right-click.ts)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('is a right press, drag and release for the page: no left press, nothing held', () => {
    const t = setup();
    const pane = document.createElement('div');
    t.screen.replaceWith(pane);
    pane.appendChild(t.screen);
    const ac = new AbortController();
    wirePaneRightClick(pane, { openMenu: () => {}, mac: () => true, signal: ac.signal });
    const a = t.canvas(1, 40, 40);
    t.texture(1, a, { rows: 2, cols: 4, interactive: true });
    t.draw(1, 1, 2);
    t.fire('pointerdown', 33, 45, { button: 0, buttons: 1, ctrlKey: true });
    t.fire('mousedown', 33, 45, { button: 0, buttons: 1, ctrlKey: true });
    t.fire('pointermove', 35, 45, { buttons: 1, ctrlKey: true });
    t.fire('pointerup', 35, 45, { button: 0, buttons: 0, ctrlKey: true });
    t.fire('mouseup', 35, 45, { button: 0, buttons: 0, ctrlKey: true });
    const presses = t.posted.filter((p) => ['pointerdown', 'pointermove', 'pointerup'].includes(p.data.type))
      .map((p) => `${p.data.type} ${p.data.button} ${p.data.buttons} ${p.data.ctrlKey ? 'ctrl' : ''}`.trim());
    expect(presses).toEqual(['pointerdown 2 2', 'pointermove -1 2', 'pointerup 2 0']);
    ac.abort();
  });
});
