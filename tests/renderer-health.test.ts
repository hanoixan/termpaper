import { describe, expect, it } from 'vitest';
import type { Terminal } from '@xterm/xterm';
import { noteContextLoss, notePageMade, rendererHealth } from '../src/renderer-health';

/** A terminal whose WebGL renderer has `atlas` (xterm's internals, as renderer-health.ts reads them). */
const withAtlas = (atlas: object | undefined) =>
  ({ _core: { _renderService: { _renderer: { value: atlas ? { _charAtlas: atlas } : undefined } } } }) as unknown as Terminal;

describe('the renderer counted (renderer.health)', () => {
  const window = { webglContexts: 4, livePages: 3, blobBytes: 1000 };

  it('adds up the panes: textures, the canvases they show, the pages that still run', () => {
    const atlas = { pages: [{ canvas: { width: 512, height: 512 } }] };
    const h = rendererHealth([
      { terminal: withAtlas(atlas), textures: 2, canvases: [
        { width: 10, height: 20, page: {}, state: 'live' },
        { width: 5, height: 5, page: null, state: 'frozen' },
        { width: 100, height: 100, page: null, state: 'discarded' },
      ] },
      { terminal: withAtlas(undefined), textures: 1, canvases: [{ width: 1, height: 1, page: {}, state: 'live' }] },
      { terminal: withAtlas(undefined) },
    ], window);
    expect(h).toMatchObject({ textures: 3, textureBytes: (200 + 25 + 1) * 4, canvasPages: 2, webglContexts: 4, livePages: 3, blobBytes: 1000 });
  });

  it('counts a glyph atlas once, however many panes share it', () => {
    const atlas = { pages: [{ canvas: { width: 256, height: 256 } }, { canvas: { width: 128, height: 128 } }] };
    const h = rendererHealth([{ terminal: withAtlas(atlas) }, { terminal: withAtlas(atlas) }], window);
    expect([h.atlasPages, h.atlasBytes]).toEqual([2, (256 * 256 + 128 * 128) * 4]);
  });

  it('keeps the pages made and the contexts lost since the page started', () => {
    const before = rendererHealth([], window);
    notePageMade();
    notePageMade();
    noteContextLoss();
    const after = rendererHealth([], window);
    expect(after.pagesMade - before.pagesMade).toBe(2);
    expect(after.contextLosses - before.contextLosses).toBe(1);
  });
});
