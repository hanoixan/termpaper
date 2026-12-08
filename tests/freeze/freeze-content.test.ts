import { describe, expect, it, vi } from 'vitest';
import { defaultCapturers, freezeContent, freezesMade } from '../../src/freeze';
import { CAPTURE_TIMEOUT_MS } from '../../src/freeze/policy';
import { CaptureArea, ScreenCapture } from '../../src/freeze/screen-capture';
import type { Still } from '../../src/freeze/still';

describe('freezeContent (spec 4)', () => {
  it('uses the setting\'s order over the given capturers', async () => {
    const page = vi.fn(async () => null);
    const screen = vi.fn(async () => null);
    expect(await freezeContent(document.createElement('iframe'), { width: 1, height: 1 }, 'screen', { page, screen })).toBeNull();
    expect(screen.mock.invocationCallOrder[0]).toBeLessThan(page.mock.invocationCallOrder[0]);
  });

  it('has page render and screen capture by default', () => {
    expect(Object.keys(defaultCapturers).sort()).toEqual(['page', 'screen']);
  });

  it('falls back to page render when a screen capture never answers', async () => {
    vi.useFakeTimers();
    try {
      const hung = new ScreenCapture({
        info: async () => ({ supported: true, offScreen: 'pause' }),
        capture: () => new Promise<CaptureArea>(() => {}),
        pause: async () => {},
        cut: async () => { throw new Error('not reached'); },
      }, { shown: () => true, fits: () => true, whenShown: async () => {} });
      const still = { bitmap: { close: vi.fn() } as unknown as ImageBitmap, width: 1, height: 1 } as Still;
      const page = vi.fn(async () => still);
      const frame = document.body.appendChild(document.createElement('iframe'));
      const pending = freezeContent(frame, { width: 1, height: 1 }, 'screen', { page, screen: (f, s) => hung.capture(f, s) });
      await vi.advanceTimersByTimeAsync(CAPTURE_TIMEOUT_MS);
      expect(await pending).toBe(still);
      frame.remove();
    } finally {
      vi.useRealTimers();
    }
  });

  it('counts each still by the method that made it, and each freeze neither could make', async () => {
    const before = { ...freezesMade };
    const still = { bitmap: { close: vi.fn() } as unknown as ImageBitmap, width: 1, height: 1 } as Still;
    const frame = document.createElement('iframe');
    await freezeContent(frame, { width: 1, height: 1 }, 'screen', { page: async () => null, screen: async () => still });
    await freezeContent(frame, { width: 1, height: 1 }, 'screen', { page: async () => still, screen: async () => null });
    await freezeContent(frame, { width: 1, height: 1 }, 'page', { page: async () => null, screen: async () => null });
    expect(freezesMade).toEqual({ page: before.page + 1, screen: before.screen + 1, none: before.none + 1 });
  });
});
