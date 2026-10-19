import { afterEach, describe, expect, it } from 'vitest';
import { runtimeFrame, RuntimeFrame } from './runtime-frame';

/** jsdom has no PointerEvent: a MouseEvent carrying the pointer fields, in the page's realm. */
const pointerEvents = (win: any) => {
  win.PointerEvent = class extends win.MouseEvent {
    pointerId: number;
    pointerType: string;
    isPrimary: boolean;
    constructor(type: string, init: any) {
      super(type, init);
      this.pointerId = init.pointerId;
      this.pointerType = init.pointerType;
      this.isPrimary = init.isPrimary;
    }
  };
};

const input = (type: string, extra: object = {}) => ({
  type, x: 12, y: 30, button: 0, buttons: 1, ctrlKey: true, altKey: false, metaKey: false,
  deltaX: 0, deltaY: 0, deltaMode: 0, pointerId: 3, pointerType: 'mouse', ...extra,
});

describe('input in the page runtime (spec 3.2)', () => {
  let r: RuntimeFrame;
  afterEach(() => r.dispose());

  it('dispatches real PointerEvents and WheelEvents on the page window, at the canvas pixel', () => {
    r = runtimeFrame({ before: pointerEvents });
    const got: any[] = [];
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointerenter', 'pointerleave', 'wheel']) {
      r.win.addEventListener(type, (e: Event) => got.push(e));
    }
    r.send('_input', input('pointerdown'));
    r.send('_input', input('wheel', { deltaY: -120, x: 1, y: 2 }));
    const [down, wheel] = got;
    expect(down).toBeInstanceOf(r.win.PointerEvent);
    expect([down.type, down.clientX, down.clientY, down.offsetX, down.offsetY, down.buttons, down.ctrlKey, down.pointerId, down.pointerType])
      .toEqual(['pointerdown', 12, 30, 12, 30, 1, true, 3, 'mouse']);
    expect(wheel).toBeInstanceOf(r.win.WheelEvent);
    expect([wheel.deltaY, wheel.clientX, wheel.offsetY]).toEqual([-120, 1, 2]);
  });

  it('ignores unknown types, and input from anything but the terminal', () => {
    r = runtimeFrame({ before: pointerEvents });
    const got: Event[] = [];
    r.win.addEventListener('click', (e: Event) => got.push(e));
    r.win.addEventListener('pointerdown', (e: Event) => got.push(e));
    r.send('_input', input('click'));
    r.win.dispatchEvent(new r.win.MessageEvent('message', { data: { name: '_input', data: input('pointerdown') }, source: r.win }));
    expect(got).toEqual([]);
  });
});
