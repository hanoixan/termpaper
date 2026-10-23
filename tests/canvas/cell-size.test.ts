import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { cellMetrics } from '../../src/cell-metrics';

describe('Terminal.cellSize (vendored xterm, patch 20)', () => {
  const opened: Terminal[] = [];
  afterEach(() => {
    for (const t of opened.splice(0)) {
      t.element?.parentElement?.remove();
      t.dispose();
    }
    vi.unstubAllGlobals();
  });

  function open(): Terminal {
    // jsdom has no matchMedia, which xterm watches the pixel ratio with.
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    const terminal = new Terminal({ cols: 20, rows: 4 });
    const host = document.createElement('div');
    document.body.append(host);
    terminal.open(host);
    opened.push(terminal);
    return terminal;
  }

  it('is undefined before the terminal is opened', () => {
    const terminal = new Terminal();
    expect(terminal.cellSize()).toBeUndefined();
    expect(cellMetrics(terminal)).toBeNull();
    terminal.dispose();
  });

  it("gives the renderer's cell size in CSS and device pixels, as copies", () => {
    const terminal = open();
    const size = terminal.cellSize()!;
    const dimension = { width: expect.any(Number), height: expect.any(Number) };
    expect(size).toEqual({ css: dimension, device: dimension });
    size.css.width = 99;
    size.device.height = 99;
    expect(terminal.cellSize()!.css.width).not.toBe(99);
    expect(terminal.cellSize()!.device.height).not.toBe(99);
  });

  it('is no cell metrics until measured: jsdom lays nothing out, so the size is 0', () => {
    const terminal = open();
    expect(terminal.cellSize()!.css).toEqual({ width: 0, height: 0 });
    expect(cellMetrics(terminal)).toBeNull();
  });
});
