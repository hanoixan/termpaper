import { describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

// vendor/xterm/PATCHES.md, patch 39: a resize draws the screen at once.
describe('a resized terminal', () => {
  it('is drawn at once, not at the next frame (its canvas is cleared by the resize)', async () => {
    // jsdom has no matchMedia, which xterm's open asks for its pixel ratio.
    window.matchMedia ??= (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const term = new Terminal({ cols: 20, rows: 8 });
    term.open(host);
    const service = (term as unknown as { _core: { _renderService: { onRender(f: (e: { start: number; end: number }) => void): { dispose(): void } } } })._core._renderService;
    const drawn: Array<{ start: number; end: number }> = [];
    const listening = service.onRender((e) => drawn.push(e));
    term.resize(18, 6);
    expect(drawn).toContainEqual({ start: 0, end: 5 });
    listening.dispose();
    // (the viewport's sync after a resize runs first: disposed under it, it reads a renderer gone)
    await new Promise((r) => setTimeout(r, 50));
    term.dispose();
    host.remove();
  });
});
