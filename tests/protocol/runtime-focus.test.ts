import { afterEach, describe, expect, it, vi } from 'vitest';
import { CANVAS_RUNTIME, LINE_FEED_RUNTIME, TERMPAPER_RUNTIME } from '../../src/protocol/page-runtime';
import { runtimeFrame, RuntimeFrame } from '../canvas/runtime-frame';

describe('the page runtime: input handlers (RFC 7.4)', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  it('tells the terminal which kinds have handlers, as the first comes and the last goes', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const stopKey = rf.api.onKey(() => true);
    const stopKey2 = rf.api.onKey(() => false);
    rf.api.onWheel(() => false);
    stopKey();
    stopKey();
    stopKey2();
    expect(rf.named('_handlers').map((m) => m.data)).toEqual([
      { key: true, pointer: false, wheel: false },
      { key: true, pointer: false, wheel: true },
      { key: false, pointer: false, wheel: true },
    ]);
    expect(() => rf!.api.onPointer('nope')).toThrow(/takes a function/);
  });

  it('answers each offer: claimed if any handler returns true; a throw, false or a Promise leave it', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const seen: unknown[] = [];
    rf.api.onKey((k: any) => { seen.push(k.key); return k.key === 'ArrowUp'; });
    rf.api.onKey((k: any) => { if (k.key === 'x') throw new Error('x'); return k.key === 'y' ? Promise.resolve(true) : undefined; });
    const warn = vi.spyOn(rf.win.console, 'warn').mockImplementation(() => {});
    for (const [n, key] of [[1, 'ArrowUp'], [2, 'x'], [3, 'y'], [4, 'z']] as const) rf.send('_offer', { n, kind: 'k', event: { key } });
    expect(seen).toEqual(['ArrowUp', 'x', 'y', 'z']);
    expect(rf.named('_answer').map((m) => [m.data.n, m.data.claimed])).toEqual([[1, true], [2, false], [3, false], [4, false]]);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('lets a press take modal focus with \'focus\', and nothing else', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    rf.api.onPointer(() => 'focus');
    rf.send('_offer', { n: 1, kind: 'b', event: { type: 'down', x: 1, y: 1 } });
    rf.send('_offer', { n: 2, kind: 'b', event: { type: 'up', x: 1, y: 1 } });
    expect(rf.named('_answer').map((m) => m.data)).toEqual([{ n: 1, claimed: false, focus: true }, { n: 2, claimed: false, focus: false }]);
  });

  it('takes offers only from the terminal', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    rf.api.onKey(() => true);
    rf.win.dispatchEvent(new rf.win.MessageEvent('message', { data: { name: '_offer', data: { n: 1, kind: 'k', event: {} } }, source: rf.win }));
    expect(rf.named('_answer')).toEqual([]);
  });

  it('dispatches a claimed pointer event to the element under it in line feed content, and a left one nowhere', () => {
    let button: HTMLButtonElement | null = null;
    rf = runtimeFrame({
      code: LINE_FEED_RUNTIME,
      before: (win) => {
        button = win.document.createElement('button');
        win.document.body.appendChild(button);
        win.document.elementFromPoint = () => button;
      },
    });
    const clicks = vi.fn();
    button!.addEventListener('click', clicks);
    let claim = false;
    rf.api.onPointer(() => claim);
    rf.send('_offer', { n: 1, kind: 'b', event: { type: 'down', x: 3, y: 4 } });
    rf.send('_offer', { n: 2, kind: 'b', event: { type: 'up', x: 3, y: 4 } });
    expect(clicks).not.toHaveBeenCalled();
    claim = true;
    rf.send('_offer', { n: 3, kind: 'b', event: { type: 'down', x: 3, y: 4 } });
    rf.send('_offer', { n: 4, kind: 'b', event: { type: 'up', x: 3, y: 4 } });
    expect(clicks).toHaveBeenCalledTimes(1);
    expect((clicks.mock.calls[0]![0] as MouseEvent).clientX).toBe(3);
  });

  it('dispatches a claimed pointer event on a canvas page\'s window, at the canvas pixel', () => {
    rf = runtimeFrame({
      code: TERMPAPER_RUNTIME + CANVAS_RUNTIME,
      // jsdom has no PointerEvent: a MouseEvent carrying the pointer fields, in the page's realm.
      before: (win) => {
        win.PointerEvent = class extends win.MouseEvent {
          constructor(type: string, init: any = {}) {
            super(type, init);
            Object.assign(this, { pointerId: init.pointerId, pointerType: init.pointerType, isPrimary: init.isPrimary });
          }
        };
      },
    });
    const downs: number[][] = [];
    rf.win.addEventListener('pointerdown', (e: any) => downs.push([e.offsetX, e.offsetY]));
    const wheels: number[] = [];
    rf.win.addEventListener('wheel', (e: any) => wheels.push(e.deltaY));
    rf.api.onPointer(() => true);
    rf.api.onWheel(() => true);
    rf.send('_offer', { n: 1, kind: 'b', event: { type: 'down', x: 13, y: 25, button: 0, buttons: 1 } });
    rf.send('_offer', { n: 2, kind: 'w', event: { x: 1, y: 2, dx: 0, dy: 120, mode: 0 } });
    expect(downs).toEqual([[13, 25]]);
    expect(wheels).toEqual([120]);
  });

  it('is told its focus mode and kinds once, before the page\'s own scripts', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    expect(rf.api.focusMode).toBe('first');
    rf.api._configureInput({ focusMode: 'modal', accepts: { key: false } });
    rf.api._configureInput({ focusMode: 'first' });
    expect(rf.api.focusMode).toBe('modal');
    expect(rf.api.accepts).toEqual({ key: false, move: true, button: true, wheel: true });
  });
});

describe('the page runtime: Escape in modal focus (RFC 7.4)', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });
  const escape = (r: RuntimeFrame) => r.win.dispatchEvent(new r.win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));

  it('gives the keyboard back, unless the page turns it off with releaseOnEscape or the old trapEscape', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    escape(rf);
    rf.api.releaseOnEscape(false);
    escape(rf);
    rf.api.releaseOnEscape(true);
    rf.api.trapEscape(false);
    escape(rf);
    rf.api.trapEscape(true);
    escape(rf);
    expect(rf.named('_focus_release').length).toBe(2);
    // The old name keeps its old meaning: no value, 0 or null keep Escape for the page (review M6).
    for (const off of [undefined, 0, null]) {
      rf.api.trapEscape(off);
      escape(rf);
    }
    expect(rf.named('_focus_release').length).toBe(2);
  });

  it('lets the page\'s key handlers hear the keys it has natively', () => {
    rf = runtimeFrame({ code: LINE_FEED_RUNTIME });
    const keys: string[] = [];
    rf.api.onKey((k: any) => { keys.push(k.key); return true; });
    escape(rf);
    expect(keys).toEqual(['Escape']);
    expect(rf.named('_focus_release').length).toBe(1); // a claim does not keep Escape: releaseOnEscape does
  });
});
