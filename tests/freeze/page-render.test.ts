import { afterEach, describe, expect, it, vi } from 'vitest';
import { pageRender } from '../../src/freeze/page-render';

const bitmap = (width = 8, height = 4) => ({ width, height, close: vi.fn() }) as unknown as ImageBitmap;

/** A frame whose "runtime" answers every _render with `reply(id)`. */
function frame(reply: (id: number) => unknown) {
  const f = document.body.appendChild(document.createElement('iframe'));
  const asked: unknown[] = [];
  const done: number[] = [];
  f.contentWindow!.addEventListener('message', (event) => {
    if (event.data?.name === '_render_done') {
      done.push(event.data.data.id);
      return;
    }
    asked.push(event.data);
    const answer = reply(event.data.data.id);
    if (answer === undefined) return;
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_render_result', data: answer }, source: f.contentWindow }));
  });
  return { f, asked, done };
}

describe('pageRender (spec 2.3)', () => {
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.body.innerHTML = ''; });

  it('asks the frame for its size at the window\'s scale, and takes its bitmap as the still', async () => {
    vi.stubGlobal('devicePixelRatio', 2);
    const b = bitmap(16, 8);
    const { f, asked } = frame((id) => ({ id, bitmap: b }));
    const still = await pageRender(f, { width: 8, height: 4 });
    expect(still).toEqual({ bitmap: b, width: 16, height: 8 });
    expect(asked).toEqual([{ name: '_render', data: { id: expect.any(Number), width: 8, height: 4, scale: 2 } }]);
  });

  it('tells the page a still was kept, and only then: a late or refused one keeps the drawing for the screen capture', async () => {
    const kept = frame((id) => ({ id, bitmap: bitmap() }));
    await pageRender(kept.f, { width: 8, height: 4 });
    await vi.waitFor(() => expect(kept.done).toHaveLength(1));
    const big = frame((id) => ({ id, bitmap: bitmap(4000, 4000) }));
    expect(await pageRender(big.f, { width: 8, height: 4 })).toBeNull();
    vi.useFakeTimers();
    const late = frame((id) => {
      setTimeout(() => window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'termpaper', name: '_render_result', data: { id, bitmap: bitmap() } }, source: late.f.contentWindow,
      })), 2500);
      return undefined;
    });
    const pending = pageRender(late.f, { width: 8, height: 4 });
    await vi.advanceTimersByTimeAsync(3000);
    expect(await pending).toBeNull();
    vi.useRealTimers();
    await new Promise((r) => setTimeout(r, 20));
    expect(big.done).toEqual([]);
    expect(late.done).toEqual([]);
  });

  it('refuses a bitmap larger than it asked for (beyond a pixel of rounding): it is closed and the policy falls back', async () => {
    vi.stubGlobal('devicePixelRatio', 1.5);
    const fits = bitmap(13, 7); // 8.5 x 1.5 = 12.75 and 4.25 x 1.5 = 6.375: rounded up, plus a pixel
    const { f } = frame((id) => ({ id, bitmap: fits }));
    expect(await pageRender(f, { width: 8.5, height: 4.25 })).toEqual({ bitmap: fits, width: 13, height: 7 });
    for (const [w, h] of [[15, 7], [13, 9], [4000, 4000]]) {
      const big = bitmap(w, h);
      const { f: g } = frame((id) => ({ id, bitmap: big }));
      expect(await pageRender(g, { width: 8.5, height: 4.25 })).toBeNull();
      expect(big.close).toHaveBeenCalledTimes(1);
    }
    expect(fits.close).not.toHaveBeenCalled();
  });

  it('is null when the runtime cannot draw, and ignores answers to other requests or from other frames', async () => {
    const { f } = frame((id) => ({ id, bitmap: null }));
    expect(await pageRender(f, { width: 8, height: 4 })).toBeNull();
    const other = document.body.appendChild(document.createElement('iframe'));
    const { f: g } = frame((id) => {
      window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_render_result', data: { id, bitmap: bitmap() } }, source: other.contentWindow }));
      return { id: id + 1000, bitmap: bitmap() };
    });
    vi.useFakeTimers();
    const pending = pageRender(g, { width: 8, height: 4 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toBeNull();
  });

  it('gives up after 2 s when the runtime does not answer (a wedged script)', async () => {
    vi.useFakeTimers();
    const { f } = frame(() => undefined);
    const pending = pageRender(f, { width: 8, height: 4 });
    await vi.advanceTimersByTimeAsync(1999);
    let done = false;
    void pending.then(() => { done = true; });
    await Promise.resolve();
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toBeNull();
  });

  it('closes a bitmap that comes after it gave up, so freezeWith falls back and nothing leaks', async () => {
    vi.useFakeTimers();
    const b = bitmap();
    const { f } = frame((id) => {
      setTimeout(() => window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'termpaper', name: '_render_result', data: { id, bitmap: b } }, source: f.contentWindow,
      })), 2500);
      return undefined;
    });
    const pending = pageRender(f, { width: 8, height: 4 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toBeNull();
    expect(b.close).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it('is null at once for a frame without a window, or of no size', async () => {
    expect(await pageRender(document.createElement('iframe'), { width: 8, height: 4 })).toBeNull();
    const { f } = frame((id) => ({ id, bitmap: bitmap() }));
    expect(await pageRender(f, { width: 0, height: 4 })).toBeNull();
  });
});
