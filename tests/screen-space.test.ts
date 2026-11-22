import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));
/** What the window heard: each event's listener, by name. */
const heard = new Map<string, (e: { payload: unknown }) => void>();
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({
    listen: (name: string, cb: (e: { payload: unknown }) => void) => {
      heard.set(name, cb);
      return Promise.resolve(() => heard.delete(name));
    },
  }),
}));

import {
  cover, desktopInWindow, GEOMETRY_EVENT, heardGeometry, imagePlacement, onScreenGeometry, onScreenSpaceFailure, pagePlacement, predictAt, screenGeometry,
  setScreenSpacePrediction,
  screenSpaceForTests, setScreenSpaceWanted, startScreenSpace, type ScreenGeometry,
} from '../src/screen-space';
import { backgroundRect } from '../src/background-page';
import { applyPaneBackgrounds, getSettings, parseSettings, updateSetting, type Settings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';

const flush = () => new Promise((r) => setTimeout(r, 0));
const page = (over: Partial<Settings>): Settings => ({ ...parseSettings('{}'), ...over });

/** A geometry as screen_space.rs sends one. */
const geometry = (desktop: ScreenGeometry['desktop'], x: number, y: number, unitsPerCss = 1, pageUnitsPerCss = 1): ScreenGeometry =>
  ({ desktop, x, y, unitsPerCss, pageUnitsPerCss });

/** Where a picture's left and top edges and width are on the desktop, in its units, as window `g` draws it at `r`. */
const onDesktop = (g: ScreenGeometry, r: { left: number; top: number; width: number }) =>
  ({ left: r.left * g.unitsPerCss + g.x, top: r.top * g.unitsPerCss + g.y, width: r.width * g.unitsPerCss });

beforeEach(() => {
  screenSpaceForTests.reset();
  invoke.mockReset();
  invoke.mockImplementation(async () => null);
  heard.clear();
});

describe('the desktop in a window', () => {
  it('is the desktop\'s box from the window\'s page, up and left of it', () => {
    const g = geometry({ x: 0, y: 0, width: 1920, height: 1080 }, 100, 50);
    expect(desktopInWindow(g)).toEqual({ left: -100, top: -50, width: 1920, height: 1080 });
  });

  it('spans every monitor, with negative offsets', () => {
    // A monitor left of the primary one and one above it: the box starts at their least corner.
    const g = geometry({ x: -2560, y: -1080, width: 4480, height: 2220 }, 200, 100);
    expect(desktopInWindow(g)).toEqual({ left: -2760, top: -1180, width: 4480, height: 2220 });
    // A window on the left monitor: the desktop's left edge is less far left of it.
    expect(desktopInWindow(geometry({ x: -2560, y: -1080, width: 4480, height: 2220 }, -2400, 0)).left).toBe(-160);
  });

  it('is in the window\'s CSS px on a monitor of another DPI (Windows: physical px, 1.5 a CSS px at 150%)', () => {
    const desktop = { x: 0, y: 0, width: 5760, height: 2160 };
    expect(desktopInWindow(geometry(desktop, 300, 150, 1.5, 1.5))).toEqual({ left: -200, top: -100, width: 3840, height: 1440 });
    expect(desktopInWindow(geometry(desktop, 4000, 100, 1, 1.5))).toEqual({ left: -4000, top: -100, width: 5760, height: 2160 });
  });
});

describe('the image in screen space', () => {
  it('covers the desktop, scaled uniformly and centred, as cover does the window', () => {
    // 2:1 on a 3840 x 1080 desktop: as wide as it, centred in its height.
    expect(cover(1000, 500, { left: 0, top: 0, width: 3840, height: 1080 })).toEqual({ left: 0, top: -420, width: 3840, height: 1920 });
    // A tall one on the same: as tall as it.
    expect(cover(500, 1000, { left: 0, top: 0, width: 3840, height: 1080 })).toEqual({ left: 0, top: -3300, width: 3840, height: 7680 });
    expect(cover(0, 0, { left: 1, top: 2, width: 3, height: 4 })).toEqual({ left: 1, top: 2, width: 3, height: 4 });
  });

  it('is one picture across two windows side by side, whatever their monitors\' DPIs', () => {
    const desktop = { x: -1920, y: 0, width: 5760, height: 2160 };
    // One on the left monitor at 100%, one on the 4K one at 150%: each draws its part of one picture.
    const left = geometry(desktop, -1000, 200, 1, 1.5);
    const right = geometry(desktop, 600, 300, 1.5, 1.5);
    const a = onDesktop(left, imagePlacement(left, 1600, 900));
    const b = onDesktop(right, imagePlacement(right, 1600, 900));
    expect(a.left).toBeCloseTo(b.left);
    expect(a.top).toBeCloseTo(b.top);
    expect(a.width).toBeCloseTo(b.width);
    // It fills the desktop.
    expect(a.width).toBeGreaterThanOrEqual(5760);
  });

  it('puts its edges on the same desktop pixels in every window at a fractional scale', () => {
    // 125% and 175% (Windows: physical px), a 16:9 image on a wide desktop: its centring is fractional.
    const desktop = { x: -1707, y: 0, width: 5547, height: 1440 };
    const at125 = geometry(desktop, -1000, 333, 1.25, 1.25);
    const at175 = geometry(desktop, 1234, 77, 1.75, 1.25);
    const a = onDesktop(at125, imagePlacement(at125, 1920, 1080));
    const b = onDesktop(at175, imagePlacement(at175, 1920, 1080));
    // Whole desktop pixels, the same in both.
    expect(Math.abs(a.left - Math.round(a.left))).toBeLessThan(1e-9);
    expect(Math.abs(a.top - Math.round(a.top))).toBeLessThan(1e-9);
    expect(a.left).toBeCloseTo(b.left, 9);
    expect(a.top).toBeCloseTo(b.top, 9);
    expect(a.width).toBeCloseTo(b.width, 9);
  });

  it('moves the other way as the window does', () => {
    const desktop = { x: 0, y: 0, width: 3840, height: 1080 };
    const before = imagePlacement(geometry(desktop, 100, 100), 1920, 540);
    const after = imagePlacement(geometry(desktop, 250, 60), 1920, 540);
    expect(after.left - before.left).toBe(-150);
    expect(after.top - before.top).toBe(40);
  });

  it('decodes the image only for screen space', async () => {
    const made = vi.fn();
    vi.stubGlobal('Image', class {
      naturalWidth = 10;
      naturalHeight = 10;
      onload: (() => void) | null = null;
      constructor() {
        made();
      }
      set src(_: string) {
        setTimeout(() => this.onload?.());
      }
    });
    document.body.innerHTML = '<div class="split-view-leaf"></div>';
    invoke.mockImplementation(async (cmd: string) => (cmd === 'read_image_base64' ? 'data:image/png;base64,CCCC' : null));
    updateSetting('backgroundScreenSpace', false);
    updateSetting('backgroundImagePath', 'C:/plain.png');
    await flush();
    await flush();
    expect(made).not.toHaveBeenCalled();
    updateSetting('backgroundImagePath', '');
    vi.unstubAllGlobals();
  });

  it('is set on every layer from the root\'s properties, which a move changes alone', async () => {
    vi.stubGlobal('Image', class {
      naturalWidth = 2000;
      naturalHeight = 1000;
      onload: (() => void) | null = null;
      set src(_: string) {
        setTimeout(() => this.onload?.());
      }
    });
    document.body.innerHTML = '<div class="split-view-leaf"></div>';
    const pane = document.querySelector<HTMLElement>('.split-view-leaf')!;
    invoke.mockImplementation(async (cmd: string) => (cmd === 'read_image_base64' ? 'data:image/png;base64,AAAA' : null));
    updateSetting('backgroundImagePath', 'C:/wide.png');
    updateSetting('backgroundScreenSpace', true);
    await flush();
    await flush();
    // In the window until its place is known.
    expect(pane.style.backgroundSize).toBe('cover');
    screenSpaceForTests.take(geometry({ x: 0, y: 0, width: 4000, height: 1000 }, 500, 100));
    // The image is decoded now that screen space needs its size; placed once it is.
    await flush();
    expect(pane.style.backgroundSize).toBe('auto, var(--tp-screen-bg-size)');
    expect(pane.style.backgroundPosition).toBe('0 0, var(--tp-screen-bg-position)');
    expect(pane.style.backgroundAttachment).toBe('fixed');
    const root = document.documentElement.style;
    expect(root.getPropertyValue('--tp-screen-bg-size')).toBe('4000px 2000px');
    expect(root.getPropertyValue('--tp-screen-bg-position')).toBe('-500px -600px');
    screenSpaceForTests.take(geometry({ x: 0, y: 0, width: 4000, height: 1000 }, 700, 100));
    expect(root.getPropertyValue('--tp-screen-bg-position')).toBe('-700px -600px');
    // Screen space off: the window's own again.
    updateSetting('backgroundScreenSpace', false);
    expect(pane.style.backgroundSize).toBe('cover');
    expect(root.getPropertyValue('--tp-screen-bg-size')).toBe('');
    updateSetting('backgroundImagePath', '');
    applyPaneBackgrounds();
    vi.unstubAllGlobals();
  });
});

describe('a dragged window', () => {
  it('drops a drag signal older than the latest (a quick click\'s start arriving after its end)', () => {
    screenSpaceForTests.setWanted(true);
    screenSpaceForTests.take({ ...geometry({ x: 0, y: 0, width: 3840, height: 2160 }, 100, 50), at: 1 });
    screenSpaceForTests.drag(true, 5);
    screenSpaceForTests.drag(false, 6);
    // The start (5) told again late: dropped, so the window is not taken for dragged.
    screenSpaceForTests.drag(true, 5);
    expect(screenSpaceForTests.dragging()).toBe(false);
  });

  const desktop = { x: 0, y: 0, width: 3840, height: 2160 };
  const at = (x: number, t: number, k = 1) => ({ ...geometry(desktop, x, 50, k, 1), at: t });
  /** A steady drag: `step` px every `every` ms, `n` places, the last at `end`. */
  const drag = (n: number, step: number, every: number, end: number) =>
    Array.from({ length: n }, (_, i) => at(100 + step * i, end - every * (n - 1 - i)));

  it('is drawn where it will be when the frame shows, at its speed over its last places', () => {
    // 8 px each 16 ms: 0.5 px/ms; the frame shows 16 ms after the last place: 8 px on.
    expect(predictAt(drag(3, 8, 16, 1000), 1000, 1016)!.x).toBe(116 + 8);
    // At 120 Hz (8 ms frames) and places every 4 ms (a move loop's): 0.5 px/ms, 8 ms: 4 px on; not held
    // to the last 2 px step.
    expect(predictAt(drag(6, 2, 4, 1000), 1000, 1008)!.x).toBeCloseTo(110 + 4);
    // A later frame, same speed: further on, by the time to its showing.
    expect(predictAt(drag(3, 8, 16, 1000), 1010, 1026)!.x).toBe(116 + 13);
  });

  it('is never carried far: at most 64 CSS px, 50 ms', () => {
    // 3 px/ms for 50 ms would be 150 px: held to 64.
    expect(predictAt(drag(4, 48, 16, 1000), 1000, 1100)!.x).toBe(100 + 48 * 3 + 64);
  });

  it('is never carried on after a jump, a turn, a stop, or with too few places', () => {
    // A snap after a drag step: 300 px within the drag's 40 ms.
    const snapped = [...drag(3, 8, 16, 1000), at(416, 1016)];
    expect(predictAt(snapped, 1016, 1032)).toBe(snapped[3]);
    // A surge: the second half five times as fast as the first.
    const surge = [at(100, 968), at(108, 984), at(148, 1000)];
    expect(predictAt(surge, 1000, 1016)).toBe(surge[2]);
    // A turn back.
    const turned = [at(100, 968), at(116, 984), at(100, 1000)];
    expect(predictAt(turned, 1000, 1016)).toBe(turned[2]);
    // Stopped: no place for 34 ms (a pause with the button held).
    const steady = drag(3, 8, 16, 1000);
    expect(predictAt(steady, 1040, 1056)).toBe(steady[2]);
    // Two places only, another scale, no times.
    expect(predictAt(drag(2, 8, 16, 1000), 1000, 1016)!.x).toBe(108);
    const scaled = [at(100, 968, 1.5), at(108, 984), at(116, 1000)];
    expect(predictAt(scaled, 1000, 1016)!.x).toBe(116);
    const timeless = [geometry(desktop, 100, 50), geometry(desktop, 108, 50), geometry(desktop, 116, 50)];
    expect(predictAt(timeless, 1000, 1016)).toBe(timeless[2]);
    expect(predictAt([], 1000, 1016)).toBeNull();
  });

  it('stays predicted through a hand\'s jitter and a move loop\'s uneven steps', () => {
    // A hand-held drag to the right at about 0.5 px/ms, places 2 to 7 ms apart (several a frame), uneven
    // x steps and a y wobble of a px or two, as a recorded drag has them.
    const xs = [0, 2, 5, 6, 10, 11, 15, 17, 18, 22, 25, 26, 30, 31, 35, 38];
    const ys = [0, 1, 0, -1, 0, 1, 1, 0, -1, 0, 1, 0, -1, -1, 0, 1];
    const ts = [0, 4, 9, 11, 18, 20, 27, 31, 33, 41, 46, 48, 56, 58, 66, 72];
    const trace = xs.map((x, i) => ({ ...geometry(desktop, 300 + x, 200 + ys[i]!, 1, 1), at: 1000 + ts[i]! }));
    let predictedEvery = true;
    for (let i = 5; i < trace.length; i++) {
      const seen = trace.slice(0, i + 1);
      const now = seen[i]!.at;
      const p = predictAt(seen, now, now + 8)!;
      if (p === seen[i] || p.x <= seen[i]!.x) predictedEvery = false;
    }
    expect(predictedEvery).toBe(true);
  });

  it('is predicted during a drag alone, placed once a frame, and exact at the drag\'s end', () => {
    vi.useFakeTimers({ now: 1000 });
    try {
      screenSpaceForTests.setWanted(true);
      // Not dragged: a fast move is drawn where it is.
      for (const g of drag(3, 8, 16, 1000)) screenSpaceForTests.take(g);
      expect(screenGeometry()!.x).toBe(116);
      // Dragged: ahead, placed in the frame.
      vi.setSystemTime(1100);
      screenSpaceForTests.drag(true);
      for (const g of drag(3, 8, 16, 1100).map((g) => ({ ...g, x: g.x + 100 }))) screenSpaceForTests.take(g);
      expect(heardGeometry()!.x).toBe(216);
      expect(screenGeometry()!.x).toBeGreaterThan(216);
      // The drag's first prediction whole: no frame of lag at its start.
      const full = screenGeometry()!.x;
      screenSpaceForTests.frame();
      expect(screenGeometry()!.x).toBeCloseTo(full, 5);
      // Off mid-drag: eased out to exact over three frames.
      setScreenSpacePrediction(false);
      screenSpaceForTests.frame();
      expect(screenGeometry()!.x).toBeGreaterThan(216);
      screenSpaceForTests.frame();
      screenSpaceForTests.frame();
      expect(screenGeometry()!.x).toBe(216);
      // Back on mid-drag: eased in, a third of the lead first.
      setScreenSpacePrediction(true);
      screenSpaceForTests.frame();
      expect(screenGeometry()!.x - 216).toBeCloseTo((full - 216) / 3, 1);
      screenSpaceForTests.frame();
      screenSpaceForTests.frame();
      expect(screenGeometry()!.x).toBeCloseTo(full, 5);
      // The drag ends: exact at once.
      screenSpaceForTests.drag(false);
      screenSpaceForTests.frame();
      expect(screenGeometry()!.x).toBe(216);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the webpage in screen space', () => {
  it('is laid out at the desktop\'s size, at its place', () => {
    const g = geometry({ x: -1920, y: 0, width: 3840, height: 1080 }, 100, 200);
    expect(pagePlacement(g)).toEqual({ left: -2020, top: -200, width: 3840, height: 1080, scale: 1, capped: false });
  });

  it('is laid out alike in every window, scaled to a window on a monitor of another DPI', () => {
    const desktop = { x: 0, y: 0, width: 5760, height: 2160 };
    // The primary's 150% lays the page out at 3840 x 1440 CSS px in every window.
    const on4k = pagePlacement(geometry(desktop, 300, 150, 1.5, 1.5));
    const on1080 = pagePlacement(geometry(desktop, 4000, 100, 1, 1.5));
    expect([on4k.width, on4k.height, on4k.scale]).toEqual([3840, 1440, 1]);
    expect([on1080.width, on1080.height, on1080.scale]).toEqual([3840, 1440, 1.5]);
  });

  it('is laid out no larger than engines take, alike in every window, on a very large desktop', () => {
    // Three 4K monitors side by side at 100%: 11520 x 2160 is past 8192 a side and 16 M px.
    const desktop = { x: 0, y: 0, width: 11520, height: 2160 };
    const a = pagePlacement(geometry(desktop, 100, 100));
    const b = pagePlacement(geometry(desktop, 5000, 300));
    expect(a.capped).toBe(true);
    expect(a.width).toBeLessThanOrEqual(8192);
    expect(a.width * a.height).toBeLessThanOrEqual(4096 * 4096 + 1);
    expect([a.width, a.height, a.scale]).toEqual([b.width, b.height, b.scale]);
    // Scaled up to the desktop's size in the window.
    expect(a.width * a.scale).toBeCloseTo(11520);
  });

  it('follows screen space as the settings have it, and the window\'s own area otherwise', () => {
    const area = new DOMRect(0, 30, 800, 570);
    expect(backgroundRect(area)).toEqual({ left: 0, top: 30, width: 800, height: 570, scale: 1, capped: false });
    screenSpaceForTests.setWanted(true);
    screenSpaceForTests.take(geometry({ x: 0, y: 0, width: 1920, height: 1080 }, 100, 100));
    expect(backgroundRect(area)).toMatchObject({ left: -100, top: -100, width: 1920, height: 1080 });
  });
});

describe('the window\'s watch', () => {
  it('starts and stops with the settings, and follows each geometry the window hears', async () => {
    const seen = vi.fn();
    onScreenGeometry(seen);
    startScreenSpace(null);
    expect(invoke).not.toHaveBeenCalledWith('screen_space_watch', expect.anything());
    setScreenSpaceWanted(true);
    expect(invoke).toHaveBeenCalledWith('screen_space_watch', { on: true });
    expect(invoke).toHaveBeenCalledWith('screen_geometry');
    await flush();
    const g = geometry({ x: 0, y: 0, width: 1920, height: 1080 }, 10, 20);
    heard.get(GEOMETRY_EVENT)!({ payload: g });
    screenSpaceForTests.frame();
    expect(screenGeometry()).toEqual(g);
    const calls = seen.mock.calls.length;
    // The same again is no change; none (a minimised window's) keeps the last.
    heard.get(GEOMETRY_EVENT)!({ payload: { ...g } });
    screenSpaceForTests.frame();
    heard.get(GEOMETRY_EVENT)!({ payload: null });
    screenSpaceForTests.frame();
    expect(seen.mock.calls.length).toBe(calls);
    expect(screenGeometry()).toEqual(g);
    setScreenSpaceWanted(false);
    expect(invoke).toHaveBeenCalledWith('screen_space_watch', { on: false });
    expect(screenGeometry()).toBeNull();
    expect(heard.has(GEOMETRY_EVENT)).toBe(false);
  });

  it('forgets the last place when it stops, so turned on again it waits for a new one', async () => {
    startScreenSpace(null);
    setScreenSpaceWanted(true);
    await flush();
    heard.get(GEOMETRY_EVENT)!({ payload: geometry({ x: 0, y: 0, width: 1920, height: 1080 }, 10, 20) });
    screenSpaceForTests.frame();
    expect(screenGeometry()).not.toBeNull();
    setScreenSpaceWanted(false);
    setScreenSpaceWanted(true);
    // Not the old place: the window may have moved meanwhile.
    expect(screenGeometry()).toBeNull();
    setScreenSpaceWanted(false);
  });

  it('says when the window\'s place could not be watched after all, until it is heard', async () => {
    const said = vi.fn();
    onScreenSpaceFailure(said);
    startScreenSpace(null);
    setScreenSpaceWanted(true);
    await flush();
    heard.get('termpaper://screen-space-failed')!({ payload: 'KWin did not report this window\'s place.' });
    expect(said).toHaveBeenLastCalledWith('KWin did not report this window\'s place.');
    heard.get(GEOMETRY_EVENT)!({ payload: geometry({ x: 0, y: 0, width: 1920, height: 1080 }, 1, 2) });
    screenSpaceForTests.frame();
    expect(said).toHaveBeenLastCalledWith(null);
    setScreenSpaceWanted(false);
  });

  it('never watches where it cannot be had', () => {
    startScreenSpace('Wayland doesn\'t tell Termpaper where its windows are.');
    setScreenSpaceWanted(true);
    expect(invoke).not.toHaveBeenCalledWith('screen_space_watch', expect.anything());
    screenSpaceForTests.take(geometry({ x: 0, y: 0, width: 1920, height: 1080 }, 0, 0));
    expect(screenGeometry()).toBeNull();
  });

  it('is asked for only with a background to show', async () => {
    startScreenSpace(null);
    updateSetting('backgroundImagePath', '');
    updateSetting('backgroundType', 'image');
    updateSetting('backgroundScreenSpace', true);
    await flush();
    expect(invoke).not.toHaveBeenCalledWith('screen_space_watch', { on: true });
    updateSetting('backgroundScreenSpace', false);
  });
});

describe('Settings\' Screen space', () => {
  beforeEach(() => invoke.mockImplementation(async () => []));
  afterEach(() => Object.assign(getSettings(), { backgroundScreenSpace: false }));
  const box = (panel: SettingsPanel) => panel.element.querySelector<HTMLInputElement>('input[data-setting="backgroundScreenSpace"]')!;

  it('is off by default, for an image and a webpage alike', () => {
    expect(parseSettings('{}').backgroundScreenSpace).toBe(false);
    const panel = new SettingsPanel(vi.fn());
    panel.loadValues(page({ backgroundScreenSpace: true }));
    expect(box(panel).checked).toBe(true);
    expect(box(panel).closest('[hidden]')).toBeNull();
    panel.loadValues(page({ backgroundType: 'webpage', backgroundScreenSpace: true }));
    expect(box(panel).closest('[hidden]')).toBeNull();
    expect(box(panel).disabled).toBe(false);
  });

  it('says under it why it did not work after all, and goes back once it does', () => {
    const panel = new SettingsPanel(vi.fn());
    const hint = () => box(panel).closest('.settings-row')!.nextElementSibling as HTMLElement;
    const usual = hint().textContent;
    panel.showScreenSpaceError('KWin did not report this window\'s place.');
    expect(hint().textContent).toBe('KWin did not report this window\'s place.');
    expect(hint().classList.contains('settings-error')).toBe(true);
    panel.showScreenSpaceError(null);
    expect(hint().textContent).toBe(usual);
  });

  it('is off, with why, where a window cannot know its place', () => {
    const why = 'Wayland doesn\'t tell Termpaper where its windows are, so the background stays in each window.';
    const panel = new SettingsPanel(vi.fn(), { windowOpacity: true, screenSpaceOff: why });
    panel.loadValues(page({ backgroundScreenSpace: true }));
    expect(box(panel).disabled).toBe(true);
    expect(box(panel).checked).toBe(false);
    expect([...panel.element.querySelectorAll('.settings-hint')].some((h) => h.textContent === why)).toBe(true);
  });
});
