import { afterEach, describe, expect, it, vi } from 'vitest';
import { LINE_FEED_RUNTIME, RENDER_RUNTIME, TERMPAPER_RUNTIME } from '../../src/protocol/page-runtime';

const original = HTMLCanvasElement.prototype.getContext;
afterEach(() => { HTMLCanvasElement.prototype.getContext = original; });

describe('RENDER_RUNTIME (spec 2.3)', () => {
  it('is part of every line feed frame\'s runtime', () => {
    expect(LINE_FEED_RUNTIME).toBe(TERMPAPER_RUNTIME + RENDER_RUNTIME);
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
});
