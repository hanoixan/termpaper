/**
 * The vendored xterm's patch 30: the DOM renderer's cells on the WebGL renderer's device pixel grid, so a pane
 * drawn by either has the same cells (a tab viewed on hover is drawn by the DOM renderer before its WebGL).
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

afterEach(() => document.body.replaceChildren());

type Dims = { device: { char: { width: number }; cell: { width: number } }; css: { cell: { width: number } } };
type Internals = { _core: { _charSizeService: object; _renderService: { _renderer: { value: { dimensions: Dims; _updateDimensions(): void } } } } };

describe('patch 30, the DOM renderer\'s cells', () => {
  it('are the font\'s width floored to device pixels, as the WebGL renderer\'s', () => {
    if (!window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
    }
    const host = document.createElement('div');
    document.body.appendChild(host);
    const term = new Terminal({ cols: 80, rows: 24 });
    term.open(host);
    const core = (term as unknown as Internals)._core;
    // A font 8.2 px wide, as Cascadia Code at 14 px measures.
    Object.defineProperty(core._charSizeService, 'width', { configurable: true, get: () => 8.2 });
    Object.defineProperty(core._charSizeService, 'height', { configurable: true, get: () => 17 });
    const renderer = core._renderService._renderer.value;
    renderer._updateDimensions();
    expect(renderer.dimensions.device.char.width).toBe(8);
    expect(renderer.dimensions.device.cell.width).toBe(8);
    expect(renderer.dimensions.css.cell.width).toBe(8);
    term.dispose();
  });
});
