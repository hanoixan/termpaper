import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CAPTURE_CLASS, CAPTURE_TARGET, CaptureArea, CaptureInfo, CaptureRect, FREEZE_ATTR, fitsIn, fullyShown, ScreenBackend, ScreenCapture, ShownHooks,
} from '../../src/freeze/screen-capture';
import type { Still } from '../../src/freeze/still';

const size = { width: 100, height: 40 };

function frameAt(x: number, y: number, width = 100, height = 40): HTMLIFrameElement {
  const f = document.body.appendChild(document.createElement('iframe'));
  f.getBoundingClientRect = () => ({ left: x, top: y, width, height, right: x + width, bottom: y + height, x, y, toJSON() {} }) as DOMRect;
  return f;
}

function backend(info: CaptureInfo = { supported: true, offScreen: 'pause' }) {
  const captured: CaptureRect[] = [];
  const cut: [CaptureArea, CaptureRect][] = [];
  const paused: string[] = [];
  const b: ScreenBackend & { captured: typeof captured; cuts: typeof cut; paused: typeof paused } = {
    captured, cuts: cut, paused,
    info: vi.fn(async () => info),
    capture: vi.fn(async (rect: CaptureRect) => {
      document.documentElement.classList.add(CAPTURE_CLASS); // as Rust does
      captured.push(rect);
      return { png: 'AAAA', ...rect };
    }),
    pause: vi.fn(async (selector: string) => { paused.push(selector); }),
    cut: vi.fn(async (area: CaptureArea, rect: CaptureRect) => {
      cut.push([area, rect]);
      return { bitmap: { close: vi.fn() } as unknown as ImageBitmap, width: rect.width, height: rect.height } as Still;
    }),
  };
  return b;
}

function hooks(shown = true, fits = true): ShownHooks & { show(): void } {
  let resolve: () => void = () => {};
  let visible = shown;
  return {
    shown: () => visible,
    fits: () => fits,
    whenShown: () => new Promise<void>((r) => { resolve = r; }),
    show() { visible = true; resolve(); },
  };
}

const clean = () =>
  !document.documentElement.classList.contains(CAPTURE_CLASS) && document.querySelectorAll(`[${CAPTURE_TARGET}]`).length === 0;

describe('ScreenCapture (spec 2.3)', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = ''; document.documentElement.className = ''; });

  it('captures a frame on screen, marking it as the target only for the call', async () => {
    const b = backend();
    const f = frameAt(10, 20);
    b.capture = vi.fn(async (rect: CaptureRect) => {
      expect(f.hasAttribute(CAPTURE_TARGET)).toBe(true);
      return { png: 'AAAA', ...rect };
    });
    const still = await new ScreenCapture(b, hooks()).capture(f, size);
    expect(still).toMatchObject({ width: 100, height: 40 });
    expect(b.capture).toHaveBeenCalledWith({ x: 10, y: 20, width: 100, height: 40 });
    expect(clean()).toBe(true);
  });

  it('shares one capture between frames that end together, and cuts each out of it', async () => {
    const b = backend();
    const capture = new ScreenCapture(b, hooks());
    const [s1, s2] = await Promise.all([capture.capture(frameAt(0, 0), size), capture.capture(frameAt(0, 100), size)]);
    expect(b.captured).toEqual([{ x: 0, y: 0, width: 100, height: 140 }]);
    expect(b.cuts.map(([, rect]) => rect.y)).toEqual([0, 100]);
    expect([s1, s2].every(Boolean)).toBe(true);
  });

  it('shows the window again when the capture fails or never answers (review focus 5)', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = backend();
    failing.capture = vi.fn(async () => {
      document.documentElement.classList.add(CAPTURE_CLASS);
      throw new Error('DevTools error');
    });
    expect(await new ScreenCapture(failing, hooks()).capture(frameAt(0, 0), size)).toBeNull();
    expect(clean()).toBe(true);

    vi.useFakeTimers();
    const hung = backend();
    hung.capture = vi.fn(() => {
      document.documentElement.classList.add(CAPTURE_CLASS);
      return new Promise<CaptureArea>(() => {});
    });
    const pending = new ScreenCapture(hung, hooks()).capture(frameAt(0, 0), size);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await pending).toBeNull();
    expect(clean()).toBe(true);
  });

  it('pauses a frame off screen, and captures it once it is shown (spec 2.4)', async () => {
    const b = backend();
    const h = hooks(false);
    const f = frameAt(0, 0);
    const pending = new ScreenCapture(b, h).capture(f, size);
    await vi.waitFor(() => expect(b.paused).toEqual([`iframe[${FREEZE_ATTR}="${f.getAttribute(FREEZE_ATTR)}"]`]));
    expect(b.captured).toEqual([]);
    h.show();
    expect(await pending).not.toBeNull();
    expect(b.captured).toHaveLength(1);
  });

  it('fails, without pausing, a frame off screen that is larger than its pane: it would never be shown whole', async () => {
    const b = backend();
    expect(await new ScreenCapture(b, hooks(false, false)).capture(frameAt(0, 0), size)).toBeNull();
    expect(b.pause).not.toHaveBeenCalled();
    expect(b.capture).not.toHaveBeenCalled();
  });

  it('fails, without capturing, when the pause fails, off-screen frames cannot be paused, or capture is unsupported', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const pauseFails = backend();
    pauseFails.pause = vi.fn(async () => { throw new Error('no session'); });
    expect(await new ScreenCapture(pauseFails, hooks(false)).capture(frameAt(0, 0), size)).toBeNull();
    expect(pauseFails.capture).not.toHaveBeenCalled();
    const noPause = backend({ supported: true, offScreen: 'none' });
    expect(await new ScreenCapture(noPause, hooks(false)).capture(frameAt(0, 0), size)).toBeNull();
    const unsupported = backend({ supported: false, offScreen: 'none' });
    expect(await new ScreenCapture(unsupported, hooks()).capture(frameAt(0, 0), size)).toBeNull();
    const noRust = backend();
    noRust.info = vi.fn(async () => { throw new Error('command capture_info not found'); });
    expect(await new ScreenCapture(noRust, hooks()).capture(frameAt(0, 0), size)).toBeNull();
  });

  it('fails when a frame shown again still cannot be captured whole, or has left the pane', async () => {
    const b = backend();
    const tooTall: ShownHooks = { shown: () => false, fits: () => true, whenShown: async () => {} };
    expect(await new ScreenCapture(b, tooTall).capture(frameAt(0, 0), size)).toBeNull();
    const h = hooks(false);
    const f = frameAt(0, 0);
    const pending = new ScreenCapture(b, h).capture(f, size);
    await vi.waitFor(() => expect(b.paused).toHaveLength(2));
    f.remove();
    h.show();
    expect(await pending).toBeNull();
    expect(b.capture).not.toHaveBeenCalled();
  });
});

describe('fullyShown', () => {
  const screen = { x: 0, y: 0, width: 800, height: 400 };
  const view = { width: 1000, height: 600 };
  it('is true only for a frame wholly inside both its pane\'s screen and the window', () => {
    expect(fullyShown({ x: 0, y: 100, width: 800, height: 100 }, screen, view)).toBe(true);
    expect(fullyShown({ x: 0, y: 350, width: 800, height: 100 }, screen, view)).toBe(false);
    expect(fullyShown({ x: 0, y: -10, width: 800, height: 100 }, screen, view)).toBe(false);
    expect(fullyShown({ x: 0, y: 100, width: 800, height: 100 }, { ...screen, y: 550 }, view)).toBe(false);
    expect(fullyShown({ x: 0, y: 0, width: 0, height: 0 }, screen, view)).toBe(false);
  });
});

describe('fitsIn', () => {
  const screen = { x: 0, y: 0, width: 800, height: 400 };
  it('is true only for a frame no larger than its pane\'s screen, wherever it lies', () => {
    expect(fitsIn({ x: 0, y: -1000, width: 800, height: 400 }, screen)).toBe(true);
    expect(fitsIn({ x: 0, y: 0, width: 800, height: 401 }, screen)).toBe(false);
    expect(fitsIn({ x: 0, y: 0, width: 801, height: 100 }, screen)).toBe(false);
  });
});
