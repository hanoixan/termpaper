import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE_FEED_CLICK, LINE_FEED_SIZE, LINE_FEED_RUNTIME, RENDER_RUNTIME, TERMPAPER_RUNTIME } from '../../src/protocol/page-runtime';

const original = HTMLCanvasElement.prototype.getContext;
afterEach(() => { HTMLCanvasElement.prototype.getContext = original; });

describe('RENDER_RUNTIME (spec 2.3)', () => {
  it('is part of every line feed frame\'s runtime', () => {
    expect(LINE_FEED_RUNTIME).toBe(TERMPAPER_RUNTIME + RENDER_RUNTIME + LINE_FEED_CLICK + LINE_FEED_SIZE);
    expect(TERMPAPER_RUNTIME).not.toContain('_capture');
  });

  it('makes every WebGL context keep its drawing buffer, and leaves 2D contexts alone', () => {
    const getContext = vi.fn(() => null);
    HTMLCanvasElement.prototype.getContext = getContext as never;
    new Function(RENDER_RUNTIME)();
    const c = document.createElement('canvas');
    c.getContext('webgl2', { alpha: true });
    c.getContext('webgl');
    c.getContext('2d');
    expect(getContext.mock.calls).toEqual([
      ['webgl2', { alpha: true, preserveDrawingBuffer: true }],
      ['webgl', { preserveDrawingBuffer: true }],
      ['2d', undefined],
    ]);
  });

  it('answers a render from the terminal, with no bitmap when it cannot draw one, and ignores other senders', async () => {
    new Function(RENDER_RUNTIME)();
    const answers: unknown[] = [];
    const listen = (event: MessageEvent) => { if (event.data?.name === '_render_result') answers.push(event.data.data); };
    window.addEventListener('message', listen);
    const other = document.body.appendChild(document.createElement('iframe')).contentWindow!;
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_render', data: { id: 1, width: 10, height: 10, scale: 1 } }, source: other }));
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_render', data: { id: 2, width: 10, height: 10, scale: 1 } }, source: window.parent }));
    await vi.waitFor(() => expect(answers).toContainEqual({ id: 2, bitmap: null })); // jsdom draws nothing
    expect(answers.some((a) => (a as { id: number }).id === 1)).toBe(false);
    window.removeEventListener('message', listen);
  });

  it('lets go of its drawing only once the terminal says it kept the still (_render_done)', async () => {
    const RealImage = window.Image;
    window.Image = class { src = ''; removeAttribute() {} decode() { return Promise.resolve(); } } as never;
    vi.stubGlobal('OffscreenCanvas', class {
      constructor(public width: number, public height: number) {}
      getContext() { return { drawImage: () => {} }; }
      transferToImageBitmap() { return { width: this.width, height: this.height, close: () => {} }; }
    });
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
    const drawn = document.body.appendChild(document.createElement('canvas'));
    drawn.width = 50;
    new Function(RENDER_RUNTIME)();
    const answers: unknown[] = [];
    const listen = (event: MessageEvent) => { if (event.data?.name === '_render_result') answers.push(event.data.data); };
    window.addEventListener('message', listen);
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_render', data: { id: 7, width: 10, height: 10, scale: 1 } }, source: window.parent }));
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 20));
    // Answered, not yet kept: the drawing stays, for a screen capture should the terminal fall back to one.
    expect(drawn.width).toBe(50);
    window.dispatchEvent(new MessageEvent('message', { data: { name: '_render_done', data: { id: 7 } }, source: window.parent }));
    await vi.waitFor(() => expect(drawn.width).toBe(0));
    window.removeEventListener('message', listen);
    window.Image = RealImage;
    toDataURL.mockRestore();
    vi.unstubAllGlobals();
    drawn.remove();
  });

  it('draws a canvas as an image that keeps the box the page\'s styles gave the canvas', async () => {
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,AAAA');
    const sources: string[] = [];
    const RealImage = window.Image;
    window.Image = class { src = ''; decode() { sources.push(this.src); return Promise.reject(new Error('stub')); } } as never;
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = 'canvas { margin: 2px 3px; vertical-align: top; display: inline-block; object-fit: contain; ' +
      'image-rendering: pixelated; transform-origin: 0px 0px; mix-blend-mode: multiply; }';
    const canvas = document.body.appendChild(document.createElement('canvas'));
    canvas.width = 120;
    canvas.height = 60;
    try {
      new Function(RENDER_RUNTIME)();
      window.dispatchEvent(new MessageEvent('message', { data: { name: '_render', data: { id: 3, width: 10, height: 10, scale: 1 } }, source: window.parent }));
      await vi.waitFor(() => expect(sources.length).toBeGreaterThan(0));
      const svg = decodeURIComponent(sources[0].replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
      const img = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('img')!;
      expect(img.getAttribute('src')).toBe('data:image/png;base64,AAAA');
      expect(img.style.marginTop).toBe('2px');
      expect(img.style.marginLeft).toBe('3px');
      expect(img.style.verticalAlign).toBe('top');
      expect(img.style.display).toBe('inline-block');
      expect(img.style.objectFit).toBe('contain');
      // Pixel-art canvases stay crisp; transforms pivot and blend as before.
      expect(img.style.getPropertyValue('image-rendering')).toBe('pixelated');
      expect(img.style.getPropertyValue('transform-origin')).toBe('0px 0px');
      expect(img.style.getPropertyValue('mix-blend-mode')).toBe('multiply');
    } finally {
      window.Image = RealImage;
      toDataURL.mockRestore();
      style.remove();
      canvas.remove();
    }
  });

  it('draws a video\'s frame as the page shows it: at its box\'s device size, fitted, at whole pixels, shown unscaled', async () => {
    const toDataURL = vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/png;base64,BBBB');
    const drawn: { size: [number, number]; quality: string; args: unknown[] }[] = [];
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement) {
      const canvas = this;
      const g = { imageSmoothingQuality: 'high', drawImage: (...args: unknown[]) => drawn.push({ size: [canvas.width, canvas.height], quality: g.imageSmoothingQuality, args }) };
      return g;
    } as never;
    const sources: string[] = [];
    const RealImage = window.Image;
    window.Image = class { src = ''; decode() { sources.push(this.src); return Promise.reject(new Error('stub')); } } as never;
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = 'video { object-fit: contain; }';
    const video = document.body.appendChild(document.createElement('video'));
    for (const [key, value] of Object.entries({ videoWidth: 64, videoHeight: 48, offsetWidth: 120, offsetHeight: 68 })) {
      Object.defineProperty(video, key, { value });
    }
    try {
      new Function(RENDER_RUNTIME)();
      window.dispatchEvent(new MessageEvent('message', { data: { name: '_render', data: { id: 4, width: 10, height: 10, scale: 2 } }, source: window.parent }));
      await vi.waitFor(() => expect(sources.length).toBeGreaterThan(0));
      // 64 x 48 contained in 240 x 136 device pixels: 181.33 x 136, centered at x 29.33, put at x 29.
      // Every runtime an earlier test installed answers too: all draw the same.
      expect(drawn.length).toBeGreaterThan(0);
      for (const d of drawn) expect(d).toEqual(drawn[0]);
      expect(drawn[0].size).toEqual([240, 136]);
      expect(drawn[0].quality).toBe('low');
      const [source, x, y, w, h] = drawn[0].args as [unknown, number, number, number, number];
      expect(source).toBe(video);
      expect([x, y, h]).toEqual([29, 0, 136]);
      expect(w).toBeCloseTo(181.33, 2);
      const svg = decodeURIComponent(sources[0].replace(/^data:image\/svg\+xml;charset=utf-8,/, ''));
      const img = new DOMParser().parseFromString(svg, 'image/svg+xml').querySelector('img')!;
      expect(img.getAttribute('src')).toBe('data:image/png;base64,BBBB');
      expect(img.style.objectFit).toBe('fill');
    } finally {
      HTMLCanvasElement.prototype.getContext = getContext;
      window.Image = RealImage;
      toDataURL.mockRestore();
      style.remove();
      video.remove();
    }
  });
});
