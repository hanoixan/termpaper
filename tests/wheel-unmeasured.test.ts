import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';

describe('the wheel on a terminal whose row is not measured yet (vendored xterm, patch 24)', () => {
  const opened: Terminal[] = [];
  afterEach(() => {
    for (const t of opened.splice(0)) {
      t.element?.parentElement?.remove();
      t.dispose();
    }
    vi.unstubAllGlobals();
  });

  it('sends no keys, and the next measured wheel still counts', () => {
    // jsdom has no matchMedia, which xterm watches the pixel ratio with; nor layout, so no row is measured.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    // No scrollback: xterm turns the wheel into arrow keys (as on the alternate screen, or in a mini split).
    const terminal = new Terminal({ cols: 20, rows: 4, scrollback: 0 });
    const host = document.createElement('div');
    document.body.append(host);
    terminal.open(host);
    opened.push(terminal);
    const sent: string[] = [];
    terminal.onData((d) => sent.push(d));
    const wheel = () => terminal.element!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, deltaMode: 0, bubbles: true, cancelable: true }));
    wheel();
    expect(sent).toEqual([]);
    // Measured at last (the viewport's first refresh): 100 px over 20 px rows is five lines up.
    (terminal as unknown as { _core: { viewport: { _currentRowHeight: number } } })._core.viewport._currentRowHeight = 20;
    wheel();
    expect(sent).toEqual(['\x1b[A'.repeat(5)]);
  });

  it('sends at most three screens of keys for one event, whatever its delta', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    const terminal = new Terminal({ cols: 20, rows: 4, scrollback: 0 });
    const host = document.createElement('div');
    document.body.append(host);
    terminal.open(host);
    opened.push(terminal);
    (terminal as unknown as { _core: { viewport: { _currentRowHeight: number } } })._core.viewport._currentRowHeight = 20;
    const sent: string[] = [];
    terminal.onData((d) => sent.push(d));
    terminal.element!.dispatchEvent(new WheelEvent('wheel', { deltaY: 1e7, deltaMode: 0, bubbles: true, cancelable: true }));
    expect(sent).toEqual(['\x1b[B'.repeat(12)]);
  });
});
