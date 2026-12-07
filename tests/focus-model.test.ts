/**
 * First focus over line feed content (the shield) and canvas cells (the input router), RFC 7.4: what each
 * mode does with a press, a move and the wheel, and what the page's verdict does after.
 */
import { resetWheelGestures, watchWheelGestures, wheelGesture } from '../src/wheel-gesture';
import { describe, expect, it, vi } from 'vitest';

// The presses here are made by the test, standing in for the user's own (src/trusted.ts).
vi.mock('../src/trusted', () => ({ trustedInput: () => true }));
import { SegmentManager, type ContentInput } from '../src/segment-manager';
import { CanvasRecord } from '../src/canvas/host';
import { InputRouter } from '../src/canvas/input';
import { TextureRegistry } from '../src/canvas/registry';
import type { InputKind, Mode, Settle, Verdict } from '../src/protocol/page-input';
import { FakePage } from './canvas/fakes';
import { createMockTerminal, createRoot } from './protocol/mock-terminal';

const LEFT: Verdict = { claimed: false, focus: false, route: 'p' };
const CLAIMED: Verdict = { claimed: true, focus: false, route: 'p' };
const FOCUS: Verdict = { claimed: false, focus: true, route: 'p' };

function stubInput(modes: Partial<Record<InputKind, Mode>>) {
  const offers: { kind: InputKind; event: Record<string, unknown>; settle: Settle }[] = [];
  const input: ContentInput = {
    mode: (kind) => modes[kind] ?? 'today',
    offer: (kind, event, settle) => offers.push({ kind, event, settle }),
  };
  return { input, offers };
}

function content(modes: Partial<Record<InputKind, Mode>>) {
  document.body.innerHTML = '';
  resetWheelGestures();
  const term = createMockTerminal();
  term.scrollLines = vi.fn();
  const root = createRoot();
  const segments = new SegmentManager(root);
  segments.init(term);
  const { input, offers } = stubInput(modes);
  const frame = document.createElement('iframe');
  segments.insertIframe('1', frame, 2, input);
  const shield = frame.parentElement!.querySelector('[data-termpaper-shield]') as HTMLElement;
  const post = vi.spyOn(frame.contentWindow!, 'postMessage');
  const below = vi.fn();
  root.querySelector('.xterm-screen')!.addEventListener('pointerdown', below);
  const fire = (type: string, init: MouseEventInit = {}) => {
    const Ctor = type === 'wheel' ? WheelEvent : MouseEvent;
    const e = new Ctor(type, { bubbles: true, cancelable: true, button: 0, clientX: 5, clientY: 6, ...init });
    shield.dispatchEvent(e);
    return e;
  };
  return { term, segments, shield, post, below, offers, fire, frame };
}

describe('first focus over line feed content (the shield)', () => {
  it('offers a press to a page with a pointer handler, and gives it no keyboard', () => {
    const t = content({ b: 'offer' });
    const e = t.fire('pointerdown');
    expect(e.defaultPrevented).toBe(true);
    expect(t.below).not.toHaveBeenCalled();
    expect(t.offers.map((o) => [o.kind, o.event.type])).toEqual([['b', 'down']]);
    t.offers[0]!.settle(CLAIMED, t.offers[0]!.event);
    expect(t.shield.style.display).not.toBe('none');
    expect(t.post).not.toHaveBeenCalled();
    t.fire('pointerup');
    expect(t.offers.map((o) => o.event.type)).toEqual(['down', 'up']);
  });

  it('gives the pane\'s terminal the keyboard on an offered press, taking it from a page with modal focus (review I1)', () => {
    const t = content({ b: 'offer' });
    t.fire('pointerdown');
    expect(t.term.focus).toHaveBeenCalled();
  });

  it('captures nothing with a press the page leaves: its release is not offered (review M3)', () => {
    const t = content({ b: 'offer' });
    t.fire('pointerdown');
    t.offers[0]!.settle(LEFT, t.offers[0]!.event);
    t.fire('pointerup');
    expect(t.offers.map((o) => o.event.type)).toEqual(['down']);
  });

  it('gives the keyboard, and the press as _click, when the page answers focus', () => {
    const t = content({ b: 'offer' });
    t.fire('pointerdown');
    t.offers[0]!.settle(FOCUS, t.offers[0]!.event);
    // Under the text the shield keeps the press's release and click, which would reach the terminal under it.
    expect(t.shield.style.display).not.toBe('none');
    expect(t.fire('pointerup').defaultPrevented).toBe(true);
    t.fire('click');
    expect(t.shield.style.display).toBe('none');
    expect(t.post).toHaveBeenCalledWith({ name: '_click', data: expect.objectContaining({}) }, '*');
  });

  it('works as before for a page with no pointer handler: the press gives it the keyboard', () => {
    const t = content({ b: 'today' });
    t.fire('pointerdown');
    expect(t.offers).toEqual([]);
    const up = t.fire('mouseup');
    expect(up.defaultPrevented).toBe(true);
    t.fire('click');
    expect(t.shield.style.display).toBe('none');
  });

  it('leaves a press to the terminal when the page does not accept buttons', () => {
    const t = content({ b: 'terminal' });
    const e = t.fire('pointerdown');
    expect(e.defaultPrevented).toBe(false);
    expect(t.below).toHaveBeenCalled();
    expect(t.offers).toEqual([]);
  });

  it('keeps Shift and the right button the terminal\'s', () => {
    const t = content({ b: 'offer', m: 'offer', w: 'offer' });
    t.fire('pointerdown', { button: 2 });
    t.fire('pointermove', { shiftKey: true });
    t.fire('wheel', { shiftKey: true, deltaY: 10 } as WheelEventInit);
    expect(t.offers).toEqual([]);
  });

  it('offers moves, enter and leave to a page with a pointer handler, in the frame\'s own pixels', () => {
    const t = content({ m: 'offer' });
    t.fire('pointerenter');
    t.fire('pointermove');
    t.fire('pointerleave');
    expect(t.offers.map((o) => o.event.type)).toEqual(['enter', 'move', 'leave']);
    expect(t.offers[1]!.event).toMatchObject({ x: 5, y: 6 });
  });

  it('scrolls the terminal by a wheel turn the page leaves, and not by one it claims', () => {
    const t = content({ w: 'offer' });
    t.term.buffer.active.baseY = 10; // scrolled back: there is room to scroll
    const e = t.fire('wheel', { deltaY: 3, deltaMode: 1 } as WheelEventInit);
    expect(e.defaultPrevented).toBe(true);
    t.offers[0]!.settle(CLAIMED, t.offers[0]!.event);
    expect(t.term.scrollLines).not.toHaveBeenCalled();
    t.fire('wheel', { deltaY: 3, deltaMode: 1 } as WheelEventInit);
    t.offers[1]!.settle(LEFT, t.offers[1]!.event);
    expect(t.term.scrollLines).toHaveBeenCalledWith(3);
  });

  it('offers the page its own gesture to its end, wherever the pointer drifts in the pane (final review F4)', () => {
    const t = content({ w: 'offer' });
    watchWheelGestures();
    t.fire('wheel', { clientX: 5, clientY: 20, deltaY: 30 } as WheelEventInit); // begun on the page
    const text = t.shield.closest('.xterm-screen')!.parentElement!; // the pane's text, off the page
    const off = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: 5, clientY: 200, deltaY: 20 });
    text.dispatchEvent(off);
    expect(t.offers.map((o) => o.kind)).toEqual(['w', 'w']);
    expect(off.defaultPrevented).toBe(true); // not xterm's to scroll by
  });

  it('drops a left turn that cannot scroll, at the bottom, rather than keep it (retest bug 3)', () => {
    const t = content({ w: 'offer' });
    t.fire('wheel', { deltaY: 3, deltaMode: 1 } as WheelEventInit);
    t.offers[0]!.settle(LEFT, t.offers[0]!.event);
    expect(t.term.scrollLines).not.toHaveBeenCalled();
    t.term.buffer.active.baseY = 10;
    t.fire('wheel', { deltaY: 0.5, deltaMode: 1 } as WheelEventInit);
    t.offers[1]!.settle(LEFT, t.offers[1]!.event);
    expect(t.term.scrollLines).not.toHaveBeenCalled(); // half a line: nothing kept from the turn at the bottom
  });

  it('offers no turn of a wheel gesture that began off the page: the last turns of a spun wheel (retest bug 3)', () => {
    const t = content({ w: 'offer' });
    const text = document.createElement('div');
    document.body.appendChild(text);
    watchWheelGestures();
    text.dispatchEvent(new WheelEvent('wheel', { bubbles: true, deltaY: 120 })); // over text, at the bottom
    const late = t.fire('wheel', { deltaY: 120 } as WheelEventInit); // the spin goes on, the pointer now on the page
    expect(t.offers).toEqual([]);
    expect(late.defaultPrevented).toBe(false);
    resetWheelGestures(); // a pause: a new gesture, begun on the page
    t.fire('wheel', { deltaY: 120 } as WheelEventInit);
    expect(t.offers.map((o) => o.kind)).toEqual(['w']);
  });

  it('lets the wheel through to xterm, as before, for a page with no wheel handler', () => {
    const t = content({ w: 'today' });
    const e = t.fire('wheel', { deltaY: 3 } as WheelEventInit);
    expect(e.defaultPrevented).toBe(false);
    expect(t.offers).toEqual([]);
  });

  it('marks the key page with a faint outline, and finds it under the pointer', () => {
    const t = content({});
    const wrapper = t.frame.parentElement!;
    t.segments.outline('1', true);
    expect(wrapper.classList.contains('termpaper-key-page')).toBe(true);
    expect(t.segments.onScreen('1')).toBe(true);
    t.frame.parentElement!.getBoundingClientRect = () => ({ left: 0, top: 0, right: 100, bottom: 40, width: 100, height: 40, x: 0, y: 0 }) as DOMRect;
    expect(t.segments.under('1', 50, 20)).toBe(true);
    expect(t.segments.under('1', 150, 20)).toBe(false);
    t.segments.outline('1', false);
    expect(wrapper.classList.contains('termpaper-key-page')).toBe(false);
  });
});

function canvasSetup(modes: Partial<Record<InputKind, Mode>>) {
  document.body.innerHTML = '';
  resetWheelGestures();
  const screen = document.createElement('div');
  document.body.appendChild(screen);
  const terminal = {
    rows: 24, cols: 80, buffer: { active: { viewportY: 0 } },
    cellAt: (x: number, y: number) => ({ line: Math.floor(y / 20), col: Math.floor(x / 10), x: x % 10, y: y % 20, width: 10, height: 20 }),
    getCellBinding: (_line: number, _col: number): readonly [number, number, number] | undefined => undefined,
    focus: vi.fn(),
    scrollLines: vi.fn(),
  };
  const registry = new TextureRegistry<CanvasRecord>();
  const posted: any[] = [];
  const offers: { kind: InputKind; event: Record<string, unknown>; settle: Settle }[] = [];
  const host = {
    post: (_r: CanvasRecord, m: any) => posted.push(m),
    focus: vi.fn((): HTMLElement | null => null),
    inputMode: (_r: CanvasRecord, kind: InputKind) => modes[kind] ?? 'today',
    offer: (_r: CanvasRecord, kind: InputKind, event: Record<string, unknown>, settle: Settle) => offers.push({ kind, event, settle }),
  };
  const router = new InputRouter(terminal, screen, registry, host);
  const record = new CanvasRecord(1, 40, 40, new FakePage('', 40, 40));
  registry.define(1, 7, { canvas: record, rows: 2, cols: 4, interactive: true });
  const def = registry.lookup(1, 7)!;
  terminal.getCellBinding = (line: number, col: number) => (line < 2 && col < 4 ? [def.handle, line, col] as const : undefined);
  const fire = (type: string, x: number, y: number, init: MouseEventInit = {}) => {
    const Ctor = type === 'wheel' ? WheelEvent : MouseEvent;
    const e = new Ctor(type, { bubbles: true, cancelable: true, clientX: x, clientY: y, ...init });
    Object.assign(e, { pointerId: 1, pointerType: 'mouse' });
    screen.dispatchEvent(e);
    return e;
  };
  return { router, host, posted, offers, fire, terminal, record };
}

describe('first focus over canvas cells (the input router)', () => {
  it('offers a press with its texture, gives no keyboard, and ends the capture when the page leaves it', () => {
    const t = canvasSetup({ b: 'offer', m: 'offer' });
    t.fire('pointerdown', 15, 5, { buttons: 1 });
    const press = t.offers.find((o) => o.kind === 'b')!;
    expect(press.event).toMatchObject({ type: 'down', x: 15, y: 5, t: 7 });
    expect(t.host.focus).not.toHaveBeenCalled();
    expect(t.terminal.focus).toHaveBeenCalled(); // the pane's terminal takes the keyboard (review I1)
    expect(t.router.pageAt(500, 400)).toBe(true); // captured meanwhile
    press.settle(LEFT, press.event);
    expect(t.router.pageAt(500, 400)).toBe(false);
    expect(t.posted).toEqual([]); // nothing as _input: the page claims and its runtime dispatches
  });

  it('delivers the press and gives the keyboard when the page answers focus', () => {
    const t = canvasSetup({ b: 'offer' });
    t.fire('pointerdown', 15, 5, { buttons: 1 });
    const press = t.offers.find((o) => o.kind === 'b')!;
    press.settle(FOCUS, press.event);
    expect(t.host.focus).toHaveBeenCalledWith(t.record, expect.any(Function));
    expect(t.posted.map((m) => m.data.type)).toContain('pointerdown');
  });

  it('offers no turn of a wheel gesture that began over text, though the pointer is now on the page (retest bug 3)', () => {
    const t = canvasSetup({ w: 'offer' });
    const late = [t.fire('wheel', 500, 400, { deltaY: 120 } as WheelEventInit), t.fire('wheel', 15, 5, { deltaY: 120 } as WheelEventInit)];
    expect(t.offers).toEqual([]);
    expect(late.map((e) => e.defaultPrevented)).toEqual([false, false]); // xterm's, as over text
    resetWheelGestures(); // a pause: a new gesture, begun on the page
    t.fire('wheel', 15, 5, { deltaY: 120 } as WheelEventInit);
    expect(t.offers.map((o) => o.kind)).toEqual(['w']);
  });

  it('offers a canvas page its own gesture to its end, at its last point, when the pointer drifts off it (final review F4)', () => {
    const t = canvasSetup({ w: 'offer' });
    t.fire('wheel', 15, 5, { deltaY: 30 } as WheelEventInit);
    const off = t.fire('wheel', 500, 400, { deltaY: 20 } as WheelEventInit);
    expect(t.offers.map((o) => [o.kind, o.event.x, o.event.y])).toEqual([['w', 15, 5], ['w', 15, 5]]);
    expect(off.defaultPrevented).toBe(true);
  });

  it('works as before for a page with no handlers: _input, and the keyboard on a press', () => {
    const t = canvasSetup({});
    t.fire('pointerdown', 15, 5, { buttons: 1 });
    expect(t.posted.map((m) => m.data.type)).toEqual(['pointerenter', 'pointerdown']);
    expect(t.host.focus).toHaveBeenCalled();
  });

  it('leaves kinds the page does not accept to the terminal, as over any other cell', () => {
    const t = canvasSetup({ b: 'terminal', m: 'terminal', w: 'terminal' });
    const events = [t.fire('pointerdown', 15, 5), t.fire('pointermove', 15, 5), t.fire('wheel', 15, 5, { deltaY: 1 } as WheelEventInit)];
    expect(events.map((e) => e.defaultPrevented)).toEqual([false, false, false]);
    expect(t.posted).toEqual([]);
    expect(t.offers).toEqual([]);
  });

  it('scrolls the terminal by a wheel turn the page leaves', () => {
    const t = canvasSetup({ w: 'offer' });
    t.fire('wheel', 15, 5, { deltaY: 40, deltaMode: 0 } as WheelEventInit);
    const turn = t.offers[0]!;
    expect(turn.event).toMatchObject({ dy: 40, t: 7 });
    turn.settle(LEFT, turn.event);
    expect(t.terminal.scrollLines).toHaveBeenCalledWith(2); // 40 px over 20 px rows
  });

  it('keeps the keyboard with the canvas page that has it when the user presses on it again (re-review N2)', () => {
    const modes: Partial<Record<InputKind, Mode>> = {};
    const t = canvasSetup(modes);
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    t.host.focus.mockImplementation(() => frame);
    t.fire('pointerdown', 15, 5, { buttons: 1 }); // no handler yet: modal focus, as before
    t.fire('pointerup', 15, 5);
    expect(t.router.focusedCanvas).toBe(t.record);
    modes.b = 'offer'; // its handler is registered now
    t.terminal.focus.mockClear();
    t.fire('pointerdown', 15, 5, { buttons: 1 });
    expect(t.terminal.focus).not.toHaveBeenCalled();
    expect(t.router.focusedCanvas).toBe(t.record);
  });

  it('finds the canvas under a point, for the key page', () => {
    const t = canvasSetup({});
    expect(t.router.recordAt(15, 5)).toBe(t.record);
    expect(t.router.recordAt(500, 400)).toBeNull();
  });
});

describe('wheel gestures: a new swipe during the last one\'s momentum (final review F4)', () => {
  const turn = (target: EventTarget, deltaY: number) => {
    const e = new WheelEvent('wheel', { deltaY });
    Object.defineProperty(e, 'target', { value: target });
    return wheelGesture(e);
  };
  it('starts a new gesture on a turn the other way, or one that rises after dying away; not on steady turns', () => {
    resetWheelGestures();
    const a = document.createElement('div');
    const b = document.createElement('div');
    expect(turn(a, 120).first).toBe(true);
    expect(turn(b, 120).first).toBe(false); // a wheel's steady notches: one gesture
    expect(turn(b, 60).first).toBe(false); // momentum dying away
    expect(turn(b, 20).first).toBe(false);
    const swipe = turn(b, 90); // a new swipe: rises again
    expect(swipe.first).toBe(true);
    expect(swipe.origin).toBe(b);
    expect(turn(a, -40).first).toBe(true); // the other way
  });
});
