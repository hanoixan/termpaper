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

  it('enforces the canvas policy on every document the frame loads, set before the frame is inserted', () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    let atInsert: string | null = null;
    const append = layer.appendChild.bind(layer);
    vi.spyOn(layer, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
      atInsert = (node as unknown as Element).getAttribute('csp');
      return append(node);
    });
    createIframePage('<p>', 8, 8, layer, false);
    expect(atInsert).toBe(CANVAS_POLICY);
    expect(layer.querySelector('iframe')!.getAttribute('csp')).toBe(CANVAS_POLICY);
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
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: canvas }, source: window }));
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
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: new OffscreenCanvasStub() }, source: window }));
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

describe('page runtimes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  /** Another frame's window: in jsdom the test window is its own parent, so this one is not the page's parent. */
  function sibling(): Window {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    return frame.contentWindow!;
  }

  it('take _canvas only from the parent window, never from a sibling page', async () => {
    class OffscreenCanvasStub { width = 4; height = 4; }
    vi.stubGlobal('OffscreenCanvas', OffscreenCanvasStub);
    new Function(TERMPAPER_RUNTIME + CANVAS_RUNTIME)();
    const api = (window as any).termpaper;
    let got: unknown = null;
    api.canvas.then((c: unknown) => { got = c; });
    const spoof = new OffscreenCanvasStub();
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: spoof }, source: sibling() }));
    await Promise.resolve();
    expect(got).toBeNull();
    const real = new OffscreenCanvasStub();
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: real }, source: window.parent }));
    expect(await api.canvas).toBe(real);
  });

  it('deliver host messages and _capture only from the parent window', () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.push(cb); return frames.length; });
    new Function(TERMPAPER_RUNTIME)();
    const api = (window as any).termpaper;
    const heard: unknown[] = [];
    api.on('update', (data: unknown) => heard.push(data));
    const other = sibling();
    window.dispatchEvent(new MessageEvent('message', { data: { name: 'update', data: 1 }, source: other }));
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_capture' }, source: other }));
    expect(heard).toEqual([]);
    expect(frames).toHaveLength(0);
    window.dispatchEvent(new MessageEvent('message', { data: { name: 'update', data: 2 }, source: window.parent }));
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_capture' }, source: window.parent }));
    expect(heard).toEqual([2]);
    // Runtimes from earlier tests listen on this window too; each answers _capture.
    expect(frames.length).toBeGreaterThan(0);
  });
});
