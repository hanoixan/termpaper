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

  it('makes malformed HTML well-formed: unclosed tags, a stray < and &, entities, quotes in attributes', async () => {
    const srcs: string[] = [];
    r = runtimeFrame({ before: images(srcs) });
    r.send('_canvas', { width: 64, height: 32 });
    r.api.drawHTML('<div title=\'say "hi"\'><p>one <b>bold<i>both</p> a < b && c &nbsp; &copy; <img src="data:,x"><hr>');
    await flush();
    const svg = decodeURIComponent(srcs[0].slice(PREFIX.length));
    const doc = new DOMParser().parseFromString(svg, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.querySelector('foreignObject div')?.getAttribute('title')).toBe('say "hi"');
    expect(doc.querySelector('foreignObject')!.textContent).toContain('a < b && c');
  });

  it('rejects a non-finite position and a size that is not a positive finite number, drawing nothing', async () => {
    r = runtimeFrame({ before: images([]) });
    r.send('_canvas', { width: 64, height: 32 });
    for (const options of [{ x: NaN }, { y: Infinity }, { x: '3' }, { width: 0 }, { height: -5 }, { width: Infinity }, { height: NaN }]) {
      // A drawn call stays pending until its frame is sent: 'pending' is what it gives without the check.
      const settled = Promise.race([r.api.drawHTML('<p>', options), flush().then(() => flush()).then(() => 'pending')]);
      await expect(settled, JSON.stringify(options)).rejects.toThrow(/x, y, width and height/);
    }
    expect(r.drawn.filter((c) => c[0] === 'drawImage')).toEqual([]);
    r.api.drawHTML('<p>', { x: -4, y: 2.5, width: 0.5, height: 100 });
    await flush();
    expect(r.drawn.find((c) => c[0] === 'drawImage')?.slice(2)).toEqual([-4, 2.5, 0.5, 100]);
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
