import { afterEach, describe, expect, it } from 'vitest';
import { flush, runtimeFrame, RuntimeFrame } from './runtime-frame';

const PREFIX = 'data:image/svg+xml;charset=utf-8,';

/** An Image that loads (or fails) as soon as its src is set, recording each src. */
function images(srcs: string[], fail = false) {
  return (win: any) => {
    win.Image = class {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(value: string) {
        srcs.push(value);
        queueMicrotask(() => (fail ? this.onerror?.() : this.onload?.()));
      }
    };
  };
}

describe('termpaper.drawHTML (spec 4.2)', () => {
  let r: RuntimeFrame;
  afterEach(() => r.dispose());

  it('draws an SVG foreignObject snapshot from a data: URL, then resolves once the frame is sent', async () => {
    const srcs: string[] = [];
    r = runtimeFrame({ before: images(srcs) });
    r.send('_canvas', { width: 64, height: 32 });
    let done = false;
    r.api.drawHTML('<p>Hi<br>there</p><script>bad()</script>', { x: 2, y: 3, width: 20, height: 10, css: 'p { color: red }' })
      .then(() => { done = true; });
    await flush();
    expect(srcs).toHaveLength(1);
    expect(srcs[0].startsWith(PREFIX)).toBe(true);
    const svg = decodeURIComponent(srcs[0].slice(PREFIX.length));
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    const fo = doc.querySelector('foreignObject')!;
    expect([fo.getAttribute('width'), fo.getAttribute('height')]).toEqual(['20', '10']);
    expect(svg).toContain('<br />');
    expect(svg).toContain('p { color: red }');
    expect(svg).not.toContain('<script');
    expect(r.drawn.find((c) => c[0] === 'drawImage')?.slice(2)).toEqual([2, 3, 20, 10]);
    expect(done).toBe(false);
    r.tick();
    await flush();
    expect(r.named('_frame')).toHaveLength(1);
    expect(done).toBe(true);
  });

  it('defaults to the whole canvas', async () => {
    r = runtimeFrame({ before: images([]) });
    r.send('_canvas', { width: 64, height: 32 });
    r.api.drawHTML('<b>x</b>');
    await flush();
    expect(r.drawn.find((c) => c[0] === 'drawImage')?.slice(2)).toEqual([0, 0, 64, 32]);
  });

  it('rejects HTML the browser cannot draw, and a canvas without a 2D context', async () => {
    r = runtimeFrame({ before: images([], true) });
    r.send('_canvas', { width: 8, height: 8 });
    await expect(r.api.drawHTML('<p>')).rejects.toThrow(/could not be drawn/);
    r.dispose();
    r = runtimeFrame({ before: images([]), twoD: false });
    r.send('_canvas', { width: 8, height: 8 });
    await expect(r.api.drawHTML('<p>')).rejects.toThrow(/2D canvas/);
  });
});
