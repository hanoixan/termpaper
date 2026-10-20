import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CAPTURE_CLASS, CAPTURE_TARGET, CaptureArea, CaptureInfo, CaptureRect, domHooks, FREEZE_ATTR, fitsIn, fullyShown, ScreenBackend, ScreenCapture,
  ShownHooks, tauriBackend,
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

describe('ScreenCapture: fix round 1', () => {
  afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); document.body.innerHTML = ''; document.documentElement.className = ''; });

  /** A capture call held open until released; records whether the window was still hidden when it answered. */
  function gated(b: ReturnType<typeof backend>) {
    const gates: (() => void)[] = [];
    const hiddenAtAnswer: boolean[] = [];
    b.capture = vi.fn((rect: CaptureRect) => {
      document.documentElement.classList.add(CAPTURE_CLASS);
      return new Promise<CaptureArea>((resolve) => gates.push(() => {
        hiddenAtAnswer.push(document.documentElement.classList.contains(CAPTURE_CLASS));
        resolve({ png: 'AAAA', ...rect });
      }));
    });
    return { gates, hiddenAtAnswer };
  }

  it('fails a paused frame that turns out larger than its pane once laid out', async () => {
    const b = backend();
    let fits = true;
    let wake: () => void = () => {};
    const h: ShownHooks = { shown: () => false, fits: () => fits, whenShown: () => new Promise<void>((r) => { wake = r; }) };
    const pending = new ScreenCapture(b, h).capture(frameAt(0, 0), size);
    await vi.waitFor(() => expect(b.paused).toHaveLength(1));
    fits = false;
    wake();
    expect(await pending).toBeNull();
    expect(b.capture).not.toHaveBeenCalled();
  });

  it('never overlaps two captures, so one ending cannot show the window during the other', async () => {
    const b = backend();
    const { gates, hiddenAtAnswer } = gated(b);
    const capture = new ScreenCapture(b, hooks());
    const first = capture.capture(frameAt(0, 0), size);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    const second = capture.capture(frameAt(0, 100), size);
    await new Promise((r) => setTimeout(r, 20));
    expect(b.capture).toHaveBeenCalledTimes(1);
    gates[0]();
    await vi.waitFor(() => expect(gates).toHaveLength(2));
    gates[1]();
    expect((await Promise.all([first, second])).every(Boolean)).toBe(true);
    expect(hiddenAtAnswer).toEqual([true, true]);
    expect(clean()).toBe(true);
  });

  it('keeps the window hidden for a capture in flight when an earlier one answers late', async () => {
    vi.useFakeTimers();
    const b = backend();
    const { gates, hiddenAtAnswer } = gated(b);
    const capture = new ScreenCapture(b, hooks());
    const first = capture.capture(frameAt(0, 0), size);
    await vi.advanceTimersByTimeAsync(2000);
    expect(await first).toBeNull();
    const second = capture.capture(frameAt(0, 100), size);
    await vi.advanceTimersByTimeAsync(1);
    expect(gates).toHaveLength(2);
    gates[0](); // the first, late
    await vi.advanceTimersByTimeAsync(0);
    expect(document.documentElement.classList.contains(CAPTURE_CLASS)).toBe(true);
    gates[1]();
    expect(await second).not.toBeNull();
    expect(hiddenAtAnswer).toEqual([true, true]);
    expect(clean()).toBe(true);
  });

  it('asks again for capture_info that failed, and keeps one that answered', async () => {
    const b = backend();
    b.info = vi.fn()
      .mockRejectedValueOnce(new Error('not yet'))
      .mockResolvedValue({ supported: true, offScreen: 'pause' });
    const capture = new ScreenCapture(b, hooks());
    expect(await capture.capture(frameAt(0, 0), size)).toBeNull();
    expect(await capture.capture(frameAt(0, 0), size)).not.toBeNull();
    expect(await capture.capture(frameAt(0, 0), size)).not.toBeNull();
    expect(b.info).toHaveBeenCalledTimes(2);
  });
});

describe('domHooks.whenShown', () => {
  let observers: { callback: () => void; disconnected: boolean }[];
  let hidden = false;

  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); document.body.innerHTML = ''; hidden = false; });

  function setup(frameRect: CaptureRect) {
    observers = [];
    vi.stubGlobal('IntersectionObserver', class {
      entry: { callback: () => void; disconnected: boolean };
      constructor(callback: () => void) { this.entry = { callback, disconnected: false }; observers.push(this.entry); }
      observe() {}
      disconnect() { this.entry.disconnected = true; }
    });
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);
    const screen = document.body.appendChild(document.createElement('div'));
    screen.className = 'xterm-screen';
    screen.getBoundingClientRect = () => ({ left: 0, top: 0, width: 800, height: 400, right: 800, bottom: 400, x: 0, y: 0, toJSON() {} }) as DOMRect;
    const frame = screen.appendChild(document.createElement('iframe'));
    let r = frameRect;
    frame.getBoundingClientRect = () => ({ left: r.x, top: r.y, width: r.width, height: r.height, right: r.x + r.width, bottom: r.y + r.height, x: r.x, y: r.y, toJSON() {} }) as DOMRect;
    return { frame, move: (to: CaptureRect) => { r = to; } };
  }

  const settled = async (p: Promise<void>) => {
    let done = false;
    void p.then(() => { done = true; });
    await new Promise((r) => setTimeout(r, 0));
    return done;
  };

  it('wakes once a frame not laid out (scrolled out, inactive tab) is laid out larger than its pane', async () => {
    const { frame, move } = setup({ x: 0, y: 0, width: 0, height: 0 });
    expect(domHooks.fits(frame)).toBe(true); // 0×0: cannot tell yet, so it is paused
    const woken = domHooks.whenShown(frame);
    move({ x: 0, y: -100, width: 800, height: 600 });
    observers[0].callback();
    expect(await settled(woken)).toBe(true);
    expect(observers[0].disconnected).toBe(true);
    expect(domHooks.shown(frame)).toBe(false);
  });

  it('keeps waiting for a frame that fits but is not shown whole yet', async () => {
    const { frame, move } = setup({ x: 0, y: 0, width: 0, height: 0 });
    const woken = domHooks.whenShown(frame);
    move({ x: 0, y: 350, width: 800, height: 100 });
    observers[0].callback();
    expect(await settled(woken)).toBe(false);
    move({ x: 0, y: 100, width: 800, height: 100 });
    observers[0].callback();
    expect(await settled(woken)).toBe(true);
  });

  it('wakes, and lets go of its observer and listener, when the frame is removed before it is shown', async () => {
    const removed = vi.spyOn(document, 'removeEventListener');
    const { frame } = setup({ x: 0, y: 0, width: 0, height: 0 });
    const woken = domHooks.whenShown(frame);
    frame.parentElement!.remove(); // its pane closed: the observer reports nothing for a frame that never intersected
    expect(await settled(woken)).toBe(true);
    expect(observers[0].disconnected).toBe(true);
    expect(removed).toHaveBeenCalledWith('visibilitychange', expect.any(Function));
  });

  it('wakes when the window is shown again (visibilitychange)', async () => {
    hidden = true;
    const { frame } = setup({ x: 0, y: 100, width: 800, height: 100 });
    const woken = domHooks.whenShown(frame);
    observers[0].callback();
    expect(await settled(woken)).toBe(false);
    hidden = false;
    document.dispatchEvent(new Event('visibilitychange'));
    expect(await settled(woken)).toBe(true);
    expect(observers[0].disconnected).toBe(true);
  });
});

describe('tauriBackend.cut (units)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('makes a still in device pixels, its size its bitmap\'s, as page render does', async () => {
    const crops: number[][] = [];
    vi.stubGlobal('createImageBitmap', vi.fn(async (source: unknown, sx?: number, sy?: number, sw?: number, sh?: number) => {
      if (source instanceof Blob) return { width: 200, height: 80, close: vi.fn() }; // the PNG at scale 2
      crops.push([sx!, sy!, sw!, sh!]);
      return { width: sw, height: sh, close: vi.fn() };
    }));
    const still = await tauriBackend.cut({ png: 'AAAA', x: 0, y: 0, width: 100, height: 40 }, { x: 10, y: 20, width: 50, height: 10 });
    expect(crops).toEqual([[20, 40, 100, 20]]);
    expect(still).toMatchObject({ width: 100, height: 20 });
    expect([still.width, still.height]).toEqual([still.bitmap.width, still.bitmap.height]);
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

describe('the capture contract with Rust (src-tauri/src/capture.rs)', () => {
  it('hides and shows with the class the frontend styles, and names the frontend\'s commands', () => {
    const rust = readFileSync(resolve(__dirname, '../../src-tauri/src/capture.rs'), 'utf8');
    expect(rust).toContain(`classList.add('${CAPTURE_CLASS}')`);
    expect(rust).toContain(`classList.remove('${CAPTURE_CLASS}')`);
    for (const command of ['pub fn capture_info(', 'pub async fn capture_region(', 'pub async fn pause_frame(']) expect(rust).toContain(command);
    const lib = readFileSync(resolve(__dirname, '../../src-tauri/src/lib.rs'), 'utf8');
    for (const command of ['capture::capture_info', 'capture::capture_region', 'capture::pause_frame']) expect(lib).toContain(command);
  });
});
