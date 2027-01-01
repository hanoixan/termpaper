import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { canvasDocument, CANVAS_POLICY, createIframePage } from '../../src/canvas/page';
import type { PageHandle } from '../../src/canvas/host';
import { FRAME_ALLOW } from '../../src/audio/policy';
import { CANVAS_RUNTIME, TERMPAPER_RUNTIME } from '../../src/protocol/page-runtime';

describe('canvas pages', () => {
  // Every page a test makes is destroyed after it, as the host would.
  const made: PageHandle[] = [];
  const newPage = (...args: Parameters<typeof createIframePage>) => {
    const page = createIframePage(...args);
    made.push(page);
    return page;
  };
  afterEach(() => {
    for (const page of made.splice(0)) page.destroy();
    document.body.innerHTML = '';
  });

  it('is silent until the user unlocks it: allow="autoplay \'none\'", set before the frame is inserted', () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    let atInsert: string | null = null;
    const append = layer.appendChild.bind(layer);
    vi.spyOn(layer, 'appendChild').mockImplementation(<T extends Node>(node: T): T => {
      atInsert = (node as unknown as Element).getAttribute('allow');
      return append(node);
    });
    newPage('<p>', 8, 8, layer);
    expect(atInsert).toBe(FRAME_ALLOW);
  });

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
    newPage('<p>', 8, 8, layer);
    expect(atInsert).toBe(CANVAS_POLICY);
    expect(layer.querySelector('iframe')!.getAttribute('csp')).toBe(CANVAS_POLICY);
  });

  it('is a sandboxed iframe that asks the page to make its own canvas, and never transfers one', () => {
    // Out-of-process sandboxed iframes (WebView2 IsolateSandboxedIframes) kill the
    // page's renderer when handed a transferred OffscreenCanvas.
    const transfer = vi.fn();
    (HTMLCanvasElement.prototype as any).transferControlToOffscreen = transfer;
    try {
      const layer = document.createElement('div');
      document.body.appendChild(layer);
      const page = newPage('<p>', 64, 32, layer);
      const frame = layer.querySelector('iframe')!;
      expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
      const post = vi.spyOn(frame.contentWindow!, 'postMessage');
      frame.dispatchEvent(new Event('load'));
      expect(transfer).not.toHaveBeenCalled();
      expect(post).toHaveBeenCalledTimes(1);
      expect(post).toHaveBeenCalledWith({ name: '_canvas', data: { width: 64, height: 32 } }, '*');
      expect(page.source).toBeNull();
      page.destroy();
      expect(layer.querySelector('iframe')).toBeNull();
    } finally {
      delete (HTMLCanvasElement.prototype as any).transferControlToOffscreen;
    }
  });

  it('queues messages posted before the page has loaded, and sends them after _canvas, in order', () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    const frame = layer.querySelector('iframe')!;
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    page.post({ name: 'a' });
    page.post({ name: 'b' });
    expect(post).not.toHaveBeenCalled();
    frame.dispatchEvent(new Event('load'));
    expect(post.mock.calls.map((c) => (c[0] as { name: string }).name)).toEqual(['_canvas', 'a', 'b']);
    page.post({ name: 'c' });
    expect(post).toHaveBeenLastCalledWith({ name: 'c' }, '*');
  });

  it('counts what it holds before loading, blobs left out, and settles loaded at the load (RFC 3.8)', async () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    const frame = layer.querySelector('iframe')!;
    let loaded = false;
    void page.loaded!.then(() => { loaded = true; });
    page.post({ name: 'a' }, 10);
    page.post({ name: 'b' }, 5);
    page.post({ name: '_blob', data: { name: 'v', blob: new Blob(['x']), type: '' } });
    expect(page.backlog).toEqual({ messages: 2, bytes: 15 });
    frame.dispatchEvent(new Event('load'));
    await Promise.resolve();
    expect(loaded).toBe(true);
    expect(page.backlog).toEqual({ messages: 0, bytes: 0 });
  });

  it('lets go of what it held when destroyed before loading', () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    page.post({ name: 'a' }, 10);
    page.destroy();
    expect(page.backlog).toEqual({ messages: 0, bytes: 0 });
  });

  /** 2D contexts that record what was drawn (jsdom has no canvas). */
  function recordingContexts() {
    const drawn = new Map<HTMLCanvasElement, unknown[][]>();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
      const canvas = this;
      const calls = drawn.get(canvas) ?? [];
      drawn.set(canvas, calls);
      return {
        clearRect: (...a: unknown[]) => calls.push(['clearRect', ...a]),
        drawImage: (...a: unknown[]) => calls.push(['drawImage', ...a]),
      } as unknown as RenderingContext;
    } as any);
    return drawn;
  }

  it('copies each frame bitmap into a canvas the compositor samples, closing the bitmap, so alpha is uploaded unpremultiplied', () => {
    // WebGL ignores UNPACK_PREMULTIPLY_ALPHA_WEBGL for an ImageBitmap, and
    // Chromium's are premultiplied: uploaded as is, half-transparent pixels darken.
    class BitmapStub { close = vi.fn(); constructor(public width: number, public height: number) {} }
    vi.stubGlobal('ImageBitmap', BitmapStub);
    const drawn = recordingContexts();
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    expect(page.source).toBeNull();
    const first = new BitmapStub(8, 8);
    page.frame(first);
    const surface = page.source as HTMLCanvasElement;
    expect(surface).toBeInstanceOf(HTMLCanvasElement);
    expect([surface.width, surface.height]).toEqual([8, 8]);
    expect(drawn.get(surface)).toEqual([['clearRect', 0, 0, 8, 8], ['drawImage', first, 0, 0]]);
    expect(first.close).toHaveBeenCalled();
    // A page that resizes its canvas resizes what is sampled (texel clamping past it). After the first,
    // frames are copied at the next animation frame, the last of them only.
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    const skipped = new BitmapStub(6, 6);
    page.frame(skipped);
    const second = new BitmapStub(4, 2);
    page.frame(second);
    expect(skipped.close).toHaveBeenCalled();
    expect([surface.width, surface.height]).toEqual([8, 8]);
    expect(frames).toHaveLength(1);
    frames[0]!(0);
    expect(page.source).toBe(surface);
    expect([surface.width, surface.height]).toEqual([4, 2]);
    expect(second.close).toHaveBeenCalled();
    expect(drawn.get(surface)!.filter((c) => c[0] === 'drawImage').map((c) => c[1])).toEqual([first, second]);
    page.frame(undefined);
    expect(page.source).toBe(surface);
    page.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // The renderer uploads a texture when its canvas's frame count moves (TextureRenderer). Counted at the
  // message, before the copy, a render between the two uploaded the old picture as the new frame's, and the
  // new one never showed (self-test drawHtml, pointerInput on CI).
  it("says when a frame is in the sampled canvas: the first at once, a later one at its copy, a replaced one never", () => {
    class BitmapStub { close = vi.fn(); constructor(public width: number, public height: number) {} }
    vi.stubGlobal('ImageBitmap', BitmapStub);
    recordingContexts();
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    const shown: string[] = [];
    page.frame(new BitmapStub(8, 8), () => shown.push('first'));
    expect(shown).toEqual(['first']);
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
    page.frame(new BitmapStub(8, 8), () => shown.push('replaced'));
    page.frame(new BitmapStub(8, 8), () => shown.push('second'));
    expect(shown).toEqual(['first']);
    frames[0]!(0);
    expect(shown).toEqual(['first', 'second']);
    page.frame(new BitmapStub(8, 8), () => shown.push('destroyed'));
    page.destroy();
    frames[1]!(0);
    expect(shown).toEqual(['first', 'second']);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('freezes to a canvas copy of the last frame, which later frames do not change', async () => {
    class BitmapStub { close = vi.fn(); constructor(public width: number, public height: number) {} }
    vi.stubGlobal('ImageBitmap', BitmapStub);
    const drawn = recordingContexts();
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    expect(await page.snapshot()).toBeNull();
    page.frame(new BitmapStub(8, 6));
    const surface = page.source as HTMLCanvasElement;
    const still = (await page.snapshot()) as HTMLCanvasElement;
    expect(still).toBeInstanceOf(HTMLCanvasElement);
    expect(still).not.toBe(surface);
    expect([still.width, still.height]).toEqual([8, 6]);
    expect(drawn.get(still)).toEqual([['drawImage', surface, 0, 0]]);
    page.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('frees the sampled canvas when destroyed', () => {
    class BitmapStub { close = vi.fn(); constructor(public width: number, public height: number) {} }
    vi.stubGlobal('ImageBitmap', BitmapStub);
    recordingContexts();
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    page.frame(new BitmapStub(8, 6));
    const surface = page.source as HTMLCanvasElement;
    page.destroy();
    expect([surface.width, surface.height]).toEqual([0, 0]);
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('arming puts the invisible frame under the icon without moving it in the DOM; disarming restores it', () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    const frame = layer.querySelector('iframe')!;
    frame.dispatchEvent(new Event('load'));
    const post = vi.spyOn(frame.contentWindow!, 'postMessage');
    const before = frame.style.cssText;
    page.arm({ left: 10, top: 20, right: 34, bottom: 44 });
    expect(frame.parentElement).toBe(layer);
    const s = frame.style;
    expect([s.position, s.left, s.top, s.width, s.height, s.pointerEvents]).toEqual(['fixed', '10px', '20px', '24px', '24px', 'auto']);
    expect(layer.style.zIndex).toBe('2147483647');
    page.arm({ left: 12, top: 20, right: 36, bottom: 44 });
    expect(s.left).toBe('12px');
    expect(post.mock.calls.filter((c) => (c[0] as { name: string }).name === '_audio_arm')).toEqual([[{ name: '_audio_arm', data: { fill: true } }, '*']]);
    page.disarm();
    expect(frame.style.cssText).toBe(before);
    expect(layer.style.zIndex).toBe('');
    expect(post).toHaveBeenLastCalledWith({ name: '_audio_disarm' }, '*');
  });

  it('disarming shows the pages\' layer at a near-zero opacity for two animation frames, so the webview does not throttle the page', () => {
    // Measured on the GPU (WebView2): a frame restyled under the layer's opacity 0 is
    // then counted hidden and drops to 0-1 animation frames a second; two frames at a
    // near-zero opacity leave it counted visible, as a frame inserted at full size is.
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb));
    onTestFinished(() => raf.mockRestore());
    const layer = document.createElement('div');
    layer.style.opacity = '0';
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    page.arm({ left: 0, top: 0, right: 24, bottom: 24 });
    expect(layer.style.opacity).toBe('0');
    page.disarm();
    expect(layer.style.opacity).toBe('0.004');
    frames.splice(0).forEach((cb) => cb(0));
    expect(layer.style.opacity).toBe('0.004');
    frames.splice(0).forEach((cb) => cb(0));
    expect(layer.style.opacity).toBe('0');
    expect(frames).toEqual([]);
  });

  it('an armed page that is destroyed leaves the layer under the terminal again', () => {
    const layer = document.createElement('div');
    document.body.appendChild(layer);
    const page = newPage('<p>', 8, 8, layer);
    page.arm({ left: 0, top: 0, right: 24, bottom: 24 });
    page.destroy();
    expect(layer.style.zIndex).toBe('');
  });
});

/** jsdom's own requestAnimationFrame, as the file found it. */
const nativeRaf = window.requestAnimationFrame;

/**
 * The runtime in this window, as a canvas page: OffscreenCanvas and createImageBitmap are stubs, and so
 * is requestAnimationFrame unless the test stubbed it: on jsdom's own, a report the runtime scheduled
 * ran after the test, its createImageBitmap stub gone (an unhandled ReferenceError, seen on the Mac).
 */
function canvasRuntime() {
  if (window.requestAnimationFrame === nativeRaf) vi.stubGlobal('requestAnimationFrame', () => 0);
  class OffscreenCanvasStub { constructor(public width: number, public height: number) {} }
  vi.stubGlobal('OffscreenCanvas', OffscreenCanvasStub);
  const bitmaps: { from: unknown }[] = [];
  vi.stubGlobal('createImageBitmap', (from: unknown) => {
    const bitmap = { from };
    bitmaps.push(bitmap);
    return Promise.resolve(bitmap);
  });
  new Function(TERMPAPER_RUNTIME + CANVAS_RUNTIME)();
  return { api: (window as any).termpaper, OffscreenCanvasStub, bitmaps };
}

describe('CANVAS_RUNTIME', () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

  it('leaves jsdom its own animation frames once the stubs go: no report of the runtime runs after a test', () => {
    canvasRuntime();
    vi.unstubAllGlobals();
    expect(window.requestAnimationFrame).toBe(nativeRaf);
  });

  it('makes the page its own OffscreenCanvas of the size the terminal sends, as termpaper.canvas', async () => {
    const { api, OffscreenCanvasStub } = canvasRuntime();
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: { width: 64, height: 32 } }, source: window }));
    const canvas = await api.canvas;
    expect(canvas).toBeInstanceOf(OffscreenCanvasStub);
    expect([canvas.width, canvas.height]).toEqual([64, 32]);
  });

  it('posts each frame as a transferred ImageBitmap, one animation frame after it was drawn', async () => {
    const frames: (() => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: () => void) => { frames.push(cb); return frames.length; });
    const post = vi.spyOn(window, 'postMessage');
    const { api, bitmaps } = canvasRuntime();
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: { width: 4, height: 4 } }, source: window }));
    const canvas = await api.canvas;
    window.requestAnimationFrame(() => {});
    frames.shift()!();
    await Promise.resolve();
    expect(bitmaps).toHaveLength(0);
    frames.shift()!();
    await Promise.resolve();
    expect(bitmaps).toEqual([{ from: canvas }]);
    expect(post).toHaveBeenCalledWith({ type: 'termpaper', name: '_frame', data: bitmaps[0] }, '*', [bitmaps[0]]);
  });

  it('reports a frame on every animation frame while the page draws on every one, and stops when it stops', async () => {
    let queue: ((t: number) => void)[] = [];
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => { queue.push(cb); return queue.length; });
    const tick = () => { const run = queue; queue = []; for (const cb of run) cb(0); };
    const { api, bitmaps } = canvasRuntime();
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: { width: 4, height: 4 } }, source: window }));
    const canvas = await api.canvas;
    let drawing = true;
    const draw = () => { if (drawing) window.requestAnimationFrame(draw); };
    window.requestAnimationFrame(draw);
    tick();
    const reports = () => bitmaps.filter((b) => b.from === canvas).length;
    const before = reports();
    for (let i = 0; i < 10; i++) tick();
    expect(reports() - before).toBe(10);
    drawing = false;
    for (let i = 0; i < 3; i++) tick();
    expect(reports() - before).toBe(11);
    expect(queue).toHaveLength(0);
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
    class OffscreenCanvasStub { constructor(public width: number, public height: number) {} }
    vi.stubGlobal('OffscreenCanvas', OffscreenCanvasStub);
    new Function(TERMPAPER_RUNTIME + CANVAS_RUNTIME)();
    const api = (window as any).termpaper;
    let got: unknown = null;
    api.canvas.then((c: unknown) => { got = c; });
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: { width: 1, height: 1 } }, source: sibling() }));
    await Promise.resolve();
    expect(got).toBeNull();
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_canvas', data: { width: 8, height: 6 } }, source: window.parent }));
    const canvas = await api.canvas;
    expect([canvas.width, canvas.height]).toEqual([8, 6]);
  });

  it('deliver host messages only from the parent window', () => {
    new Function(TERMPAPER_RUNTIME)();
    const api = (window as any).termpaper;
    const heard: unknown[] = [];
    api.on('update', (data: unknown) => heard.push(data));
    window.dispatchEvent(new MessageEvent('message', { data: { name: 'update', data: 1 }, source: sibling() }));
    expect(heard).toEqual([]);
    window.dispatchEvent(new MessageEvent('message', { data: { name: 'update', data: 2 }, source: window.parent }));
    expect(heard).toEqual([2]);
  });
});
