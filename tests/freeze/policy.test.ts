import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureOrder, freezeWith, parseCaptureMethod, withTimeout } from '../../src/freeze/policy';
import type { Still } from '../../src/freeze/still';

const still = (name: string) => ({ bitmap: { close: vi.fn(), name } as unknown as ImageBitmap, width: 4, height: 2 }) as Still;
const frame = document.createElement('iframe');
const size = { width: 40, height: 20 };

describe('the capture setting (spec 2.6)', () => {
  it('is page render unless it says screen capture', () => {
    expect(parseCaptureMethod('screen')).toBe('screen');
    for (const v of ['page', undefined, 'Screen', 3, null]) expect(parseCaptureMethod(v)).toBe('page');
  });

  it('tries its own method first, then the other (spec 2.5)', () => {
    expect(captureOrder('page')).toEqual(['page', 'screen']);
    expect(captureOrder('screen')).toEqual(['screen', 'page']);
  });
});

describe('freezeWith (spec 2.5)', () => {
  it('takes the first method\'s still', async () => {
    const page = vi.fn(async () => still('page'));
    const screen = vi.fn(async () => still('screen'));
    expect((await freezeWith(frame, size, 'page', { page, screen }))!.bitmap).toMatchObject({ name: 'page' });
    expect(screen).not.toHaveBeenCalled();
  });

  it('falls back to the other method when the first fails or throws', async () => {
    const page = vi.fn(async () => still('page'));
    const screen = vi.fn(async () => { throw new Error('no webview'); });
    expect((await freezeWith(frame, size, 'screen', { page, screen }))!.bitmap).toMatchObject({ name: 'page' });
    const none = vi.fn(async () => null);
    expect((await freezeWith(frame, size, 'page', { page: none, screen: async () => still('screen') }))!.bitmap)
      .toMatchObject({ name: 'screen' });
  });

  it('is null when both fail: the content becomes an empty box', async () => {
    expect(await freezeWith(frame, size, 'page', { page: async () => null, screen: async () => null })).toBeNull();
  });
});

describe('withTimeout', () => {
  afterEach(() => vi.useRealTimers());

  it('gives the value in time, or null after the time, and hands a late value to late()', async () => {
    vi.useFakeTimers();
    expect(await withTimeout(Promise.resolve(5), 2000)).toBe(5);
    let resolve!: (v: number) => void;
    const late = vi.fn();
    const pending = withTimeout(new Promise<number>((r) => { resolve = r; }), 2000, late);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toBeNull();
    resolve(7);
    await Promise.resolve();
    await Promise.resolve();
    expect(late).toHaveBeenCalledWith(7);
  });

  it('is null for a rejection', async () => {
    expect(await withTimeout(Promise.reject(new Error('x')), 2000)).toBeNull();
  });
});
