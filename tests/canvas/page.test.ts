import { afterEach, describe, expect, it, vi } from 'vitest';
import { canvasDocument, CANVAS_POLICY, createIframePage } from '../../src/canvas/page';
import { CANVAS_RUNTIME, TERMPAPER_RUNTIME } from '../../src/protocol/page-runtime';

describe('canvas pages', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('wrap the page in the canvas policy and both runtimes', () => {
    const doc = canvasDocument('<p>hi</p>');
    expect(doc).toContain(CANVAS_POLICY);
    expect(CANVAS_POLICY).toContain('media-src data: blob:');
    expect(doc).toContain(CANVAS_RUNTIME);
    expect(doc).toContain('<body><p>hi</p></body>');
  });

  it('is a sandboxed iframe that, without transfer, asks the page to make its own canvas', () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = createIframePage('<p>', 64, 32, layer, false);
    const frame = layer.querySelector('iframe')!;
    expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    frame.dispatchEvent(new Event('load'));
    expect(post).toHaveBeenCalledWith({ name: '_canvas', data: { width: 64, height: 32 } }, '*');
    expect(page.source).toBeNull();
    page.destroy();
    expect(layer.querySelector('iframe')).toBeNull();
  });
});

describe('CANVAS_RUNTIME', () => {
  it('hands the transferred canvas to termpaper.canvas, and reports frames one animation frame later', async () => {
    class OffscreenCanvasStub { width = 4; height = 4; }
    vi.stubGlobal('OffscreenCanvas', OffscreenCanvasStub);
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.push(cb); return frames.length; });
    const post = vi.spyOn(window, 'postMessage');
    new Function(TERMPAPER_RUNTIME + CANVAS_RUNTIME)();
    const api = (window as any).termpaper;
    const canvas = new OffscreenCanvasStub();
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: canvas } }));
    expect(await api.canvas).toBe(canvas);
    window.requestAnimationFrame(() => {});
    frames.shift()!();
    expect(post).not.toHaveBeenCalledWith({ type: 'termpaper', name: '_frame' }, '*');
    frames.shift()!();
    expect(post).toHaveBeenCalledWith({ type: 'termpaper', name: '_frame' }, '*');
    vi.unstubAllGlobals();
  });

  it('reports a frame on every animation frame while the page draws on every one, and stops when it stops', async () => {
    class OffscreenCanvasStub { width = 4; height = 4; }
    vi.stubGlobal('OffscreenCanvas', OffscreenCanvasStub);
    let queue: ((t: number) => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => { queue.push(cb); return queue.length; });
    const tick = () => { const run = queue; queue = []; for (const cb of run) cb(0); };
    const post = vi.spyOn(window, 'postMessage');
    new Function(TERMPAPER_RUNTIME + CANVAS_RUNTIME)();
    const api = (window as any).termpaper;
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: new OffscreenCanvasStub() } }));
    await api.canvas;
    let drawing = true;
    const draw = () => { if (drawing) window.requestAnimationFrame(draw); };
    window.requestAnimationFrame(draw);
    tick();
    const reports = () => post.mock.calls.filter(([m]) => (m as any)?.name === '_frame').length;
    const before = reports();
    for (let i = 0; i < 10; i++) tick();
    expect(reports() - before).toBe(10);
    drawing = false;
    for (let i = 0; i < 3; i++) tick();
    expect(reports() - before).toBe(11);
    expect(queue).toHaveLength(0);
    vi.unstubAllGlobals();
  });
});
