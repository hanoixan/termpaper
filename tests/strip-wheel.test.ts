/**
 * The tab strip scrolled by the wheel (strip-wheel.ts): deltaX alone, as macOS sends Shift+wheel and a
 * trackpad its sideways swipe, and deltaY with Shift, as Windows and Linux send Shift+wheel; and View tab on
 * hover taking either for a browse (tab-hover.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachStripWheel, stripWheelDelta } from '../src/strip-wheel';
import { SCROLL_SETTLE_MS, TabHover } from '../src/tab-hover';

/** A strip `width` px wide holding `content` px of tabs, its scroll as an engine's: a scroll event after a change. */
function strip(width = 300, content = 1200): HTMLElement {
  const el = document.createElement('div');
  let left = 0;
  Object.defineProperty(el, 'clientWidth', { configurable: true, get: () => width });
  Object.defineProperty(el, 'scrollWidth', { configurable: true, get: () => content });
  Object.defineProperty(el, 'scrollLeft', {
    configurable: true,
    get: () => left,
    set: (v: number) => {
      const to = Math.max(0, Math.min(content - width, v));
      if (to === left) return;
      left = to;
      el.dispatchEvent(new Event('scroll'));
    },
  });
  document.body.appendChild(el);
  return el;
}

const wheel = (init: WheelEventInit) => new WheelEvent('wheel', { bubbles: true, cancelable: true, ...init });

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('the strip\'s wheel', () => {
  it('scrolls on deltaX alone, with Shift or without (macOS\'s Shift+wheel, a trackpad\'s swipe)', () => {
    const el = strip();
    attachStripWheel(el);
    const e = wheel({ deltaX: 120, deltaY: 0 });
    el.dispatchEvent(e);
    expect(el.scrollLeft).toBe(120);
    expect(e.defaultPrevented).toBe(true);
    el.dispatchEvent(wheel({ deltaX: -40, deltaY: 0, shiftKey: true }));
    expect(el.scrollLeft).toBe(80);
  });

  it('scrolls on deltaY with Shift (Windows\' and Linux\'s Shift+wheel), not without', () => {
    const el = strip();
    attachStripWheel(el);
    el.dispatchEvent(wheel({ deltaY: 100, shiftKey: true }));
    expect(el.scrollLeft).toBe(100);
    const plain = wheel({ deltaY: 100 });
    el.dispatchEvent(plain);
    expect(el.scrollLeft).toBe(100);
    expect(plain.defaultPrevented).toBe(false);
  });

  it('takes a line or a page as a wheel\'s unit, and leaves a strip that does not overflow', () => {
    expect(stripWheelDelta({ deltaX: 3, deltaY: 0, deltaMode: 1, shiftKey: false }, 300)).toBe(48);
    expect(stripWheelDelta({ deltaX: 0, deltaY: 1, deltaMode: 2, shiftKey: true }, 300)).toBe(300);
    const el = strip(300, 300);
    attachStripWheel(el);
    const e = wheel({ deltaX: 50 });
    el.dispatchEvent(e);
    expect(el.scrollLeft).toBe(0);
    expect(e.defaultPrevented).toBe(false);
  });

  it('is a browse for View tab on hover, deltaX alone as Shift with deltaY: the tab under the mouse shown once the strip is still', () => {
    vi.useFakeTimers();
    for (const step of [{ deltaX: 60, deltaY: 0 }, { deltaX: 0, deltaY: 60, shiftKey: true }]) {
      const el = strip();
      attachStripWheel(el);
      const view = vi.fn();
      const scrolled = vi.fn();
      let now = 0;
      let under = 't1';
      new TabHover(el, { enabled: () => true, tabAt: () => under, view, scrolled }, () => now);
      el.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
      view.mockClear();
      for (const t of [0, 16, 32]) {
        now = t;
        under = `t${t}`;
        el.dispatchEvent(wheel(step));
        el.dispatchEvent(new MouseEvent('mousemove', { clientX: 5, clientY: 5 }));
        vi.advanceTimersByTime(16);
      }
      expect(scrolled).toHaveBeenCalledTimes(3);
      expect(view).not.toHaveBeenCalled();
      vi.advanceTimersByTime(SCROLL_SETTLE_MS);
      expect(view).toHaveBeenCalledTimes(1);
      expect(view).toHaveBeenLastCalledWith('t32');
      document.body.replaceChildren();
    }
  });
});
