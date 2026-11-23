/**
 * The vendored xterm's cursor patches (vendor/xterm/PATCHES.md): the blink interval (26).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { CursorBlinkStateManager } from 'browser/renderer/shared/CursorBlinkStateManager';

/** The browser service the blink needs: focused, its window this one. */
const browser = (focused = true) => ({ isFocused: focused, window }) as unknown as ConstructorParameters<typeof CursorBlinkStateManager>[1];

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** A terminal opened in the page (jsdom has no matchMedia, which xterm's pixel ratio monitor asks). */
function opened(options: ConstructorParameters<typeof Terminal>[0]): { term: Terminal; host: HTMLElement } {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const term = new Terminal(options);
  term.open(host);
  return { term, host };
}

describe('patch 26, the blink interval', () => {
  it('is an option, 600 ms by default, a whole number of ms at least 1', () => {
    expect(new Terminal().options.cursorBlinkInterval).toBe(600);
    expect(new Terminal({ cursorBlinkInterval: 500 }).options.cursorBlinkInterval).toBe(500);
    expect(new Terminal({ cursorBlinkInterval: 0 }).options.cursorBlinkInterval).toBe(1);
    expect(new Terminal({ cursorBlinkInterval: 250.7 }).options.cursorBlinkInterval).toBe(250);
  });

  it('hides and shows the cursor every interval', () => {
    vi.useFakeTimers();
    const blink = new CursorBlinkStateManager(() => {}, browser(), 500);
    let now = 0;
    const at = (ms: number) => {
      vi.advanceTimersByTime(ms - now);
      now = ms;
      return blink.isCursorVisible;
    };
    expect([at(499), at(501), at(999), at(1001), at(1499), at(1501)]).toEqual([true, false, false, true, true, false]);
    blink.dispose();
  });

  it('keeps upstream\'s 600 ms without one', () => {
    vi.useFakeTimers();
    const blink = new CursorBlinkStateManager(() => {}, browser());
    vi.advanceTimersByTime(590);
    expect(blink.isCursorVisible).toBe(true);
    vi.advanceTimersByTime(30);
    expect(blink.isCursorVisible).toBe(false);
    blink.dispose();
  });

  it('sets the DOM renderer\'s blink period to twice it', () => {
    const { term } = opened({ cursorBlink: true, cursorBlinkInterval: 500 });
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    expect(css).toMatch(/animation: blink_bar_\S+ 1000ms step-end infinite;/);
    term.dispose();
  });
});
