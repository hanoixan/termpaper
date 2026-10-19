import { afterEach, describe, expect, it } from 'vitest';
import { flush, runtimeFrame, RuntimeFrame } from './runtime-frame';

describe('termpaper.blob (spec 4.1)', () => {
  let r: RuntimeFrame;
  afterEach(() => r.dispose());

  it('waits for a blob\'s first delivery, then gives the current one, and tells on("blob") every time', async () => {
    r = runtimeFrame();
    const heard: string[] = [];
    r.api.on('blob', ({ name }: { name: string }) => heard.push(name));
    const waiting = r.api.blob('img');
    const one = new Blob(['one']);
    r.send('_blob', { name: 'img', blob: one, type: 'text/plain' });
    expect(await waiting).toBe(one);
    const two = new Blob(['two']);
    r.send('_blob', { name: 'img', blob: two, type: 'text/plain' });
    expect(await r.api.blob('img')).toBe(two);
    expect(heard).toEqual(['img', 'img']);
  });

  it('rejects a wait when the canvas freezes first, and every later call', async () => {
    r = runtimeFrame();
    const waiting = r.api.blob('movie');
    r.send('_frozen');
    await expect(waiting).rejects.toThrow(/froze/);
    await expect(r.api.blob('other')).rejects.toThrow(/frozen/);
  });

  it('takes blobs only from the terminal', async () => {
    r = runtimeFrame();
    let got = false;
    r.api.blob('img').then(() => { got = true; });
    r.win.dispatchEvent(new r.win.MessageEvent('message', { data: { name: '_blob', data: { name: 'img', blob: new Blob(['x']) } }, source: r.win }));
    await flush();
    expect(got).toBe(false);
  });
});

describe('frame errors (spec 4.3)', () => {
  it('reports a frame it cannot send, once per distinct error', async () => {
    const r = runtimeFrame();
    try {
      r.failPosts((d) => (d?.name === '_frame' ? new DOMException('tainted', 'DataCloneError') : null));
      r.send('_canvas', { width: 4, height: 4 });
      await r.api.canvas;
      for (let i = 0; i < 2; i++) {
        r.api.invalidate();
        r.tick();
        await flush();
      }
      expect(r.named('_frame_error').map((m) => m.data)).toEqual([{ name: 'DataCloneError', message: 'tainted' }]);
    } finally {
      r.dispose();
    }
  });

  it('reports a canvas it cannot turn into a bitmap', async () => {
    const r = runtimeFrame({ before: (win) => { win.createImageBitmap = () => Promise.reject(new DOMException('tainted', 'SecurityError')); } });
    try {
      r.send('_canvas', { width: 4, height: 4 });
      await r.api.canvas;
      r.api.invalidate();
      r.tick();
      await flush();
      expect(r.named('_frame_error').map((m) => m.data)).toEqual([{ name: 'SecurityError', message: 'tainted' }]);
    } finally {
      r.dispose();
    }
  });
});
