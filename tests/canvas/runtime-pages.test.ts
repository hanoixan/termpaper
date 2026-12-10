import { afterEach, describe, expect, it } from 'vitest';
import { MAX_DROP_BYTES } from '../../src/protocol/page-runtime';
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

  it('keeps runtime events apart from program messages: a program\'s "blob" reaches no on("blob") listener', () => {
    r = runtimeFrame();
    const heard: unknown[] = [];
    const program: unknown[] = [];
    r.api.on('blob', (d: unknown) => heard.push(d));
    r.api.on('score', (d: unknown) => program.push(d));
    r.send('blob', { name: 'forged', blob: 'not a blob' }); // an x named blob from the program
    r.send('score', 7);
    expect([heard, program]).toEqual([[], [7]]);
    const real = new Blob(['x']);
    r.send('_blob', { name: 'img', blob: real, type: 'text/plain' });
    expect(heard).toEqual([{ name: 'img', blob: real }]);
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

  it('reports at most 16 distinct errors, so a page cannot flood the terminal', async () => {
    const r = runtimeFrame();
    try {
      let n = 0;
      r.failPosts((d) => (d?.name === '_frame' ? new DOMException(`tainted ${n++}`, 'DataCloneError') : null));
      r.send('_canvas', { width: 4, height: 4 });
      await r.api.canvas;
      for (let i = 0; i < 20; i++) {
        r.api.invalidate();
        r.tick();
        await flush();
      }
      expect(n).toBe(20);
      expect(r.named('_frame_error')).toHaveLength(16);
    } finally {
      r.dispose();
    }
  });

  it('sends the next frame after one that failed', async () => {
    const r = runtimeFrame();
    try {
      let failing = true;
      r.failPosts((d) => (failing && d?.name === '_frame' ? new DOMException('tainted', 'DataCloneError') : null));
      r.send('_canvas', { width: 4, height: 4 });
      await r.api.canvas;
      r.api.invalidate();
      r.tick();
      await flush();
      failing = false;
      r.api.invalidate();
      r.tick();
      r.tick(); // the report scheduled while drawing ends on an animation frame with nothing drawn
      await flush();
      expect([r.named('_frame_error').length, r.named('_frame').length]).toEqual([1, 1]);
    } finally {
      r.dispose();
    }
  });

  it('runs _afterFrame callbacks once the next frame is posted, or has failed', async () => {
    const r = runtimeFrame();
    try {
      const calls: string[] = [];
      r.send('_canvas', { width: 4, height: 4 });
      await r.api.canvas;
      r.api._afterFrame(() => calls.push('posted'));
      expect(calls).toEqual([]);
      r.api.invalidate();
      r.tick();
      await flush();
      expect(calls).toEqual(['posted']);
      r.failPosts((d) => (d?.name === '_frame' ? new DOMException('tainted', 'DataCloneError') : null));
      r.api._afterFrame(() => calls.push('failed'));
      r.api._afterFrame(() => { throw new Error('a bad callback'); });
      r.api._afterFrame(() => calls.push('after the bad one'));
      r.api.invalidate();
      r.tick();
      r.tick();
      await flush();
      expect(calls).toEqual(['posted', 'failed', 'after the bad one']);
      r.api.invalidate();
      r.tick();
      r.tick();
      await flush();
      expect(calls).toHaveLength(3); // each callback runs once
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

describe('termpaper.on("send-error") (RFC 7.2)', () => {
  let r: RuntimeFrame;
  afterEach(() => r.dispose());

  it('tells the page a message it sent could not reach its program; a program cannot forge it', () => {
    r = runtimeFrame();
    const heard: unknown[] = [];
    r.api.on('send-error', (d: unknown) => heard.push(d));
    r.send('send-error', { name: 'forged' }); // an x of that name from the program
    r.send('_send_error', { name: 'drop', error: 'too large' });
    expect(heard).toEqual([{ name: 'drop', error: 'too large' }]);
  });

  it('tells the page at once when a dropped file is too large to send, and sends nothing', () => {
    r = runtimeFrame();
    const heard: any[] = [];
    r.api.on('send-error', (d: unknown) => heard.push(d));
    const big = new r.win.Blob([new Uint8Array(MAX_DROP_BYTES + 1)]);
    r.send('_drop', [big]);
    expect(heard).toEqual([{ name: '@drop', error: expect.stringContaining('too large') }]);
    expect(r.named('drop')).toEqual([]);
  });
});
