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
  cover, desktopInWindow, GEOMETRY_EVENT, heardGeometry, imagePad, imagePlacement, onScreenGeometry, onScreenSpaceFailure, paddedPlacement, pagePlacement,
  screenGeometry, setScreenSpaceFollowing, sharedPlace,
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
  it('covers the desktop, scaled uniformly and centered, as cover does the window', () => {
    // 2:1 on a 3840 x 1080 desktop: as wide as it, centered in its height.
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
    // 125% and 175% (Windows: physical px), a 16:9 image on a wide desktop: its centering is fractional.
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

  it('shows the image padded with its edge in screen space, the image itself where it covers the desktop', async () => {
    vi.stubGlobal('Image', class {
      naturalWidth = 2000;
      naturalHeight = 1000;
      onload: (() => void) | null = null;
      set src(_: string) {
        setTimeout(() => this.onload?.());
      }
    });
    const draws: number[][] = [];
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(
      () => ({ imageSmoothingEnabled: true, drawImage: (...a: unknown[]) => draws.push(a.slice(1) as number[]) }) as unknown as CanvasRenderingContext2D,
    );
    const toBlob = vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (this: HTMLCanvasElement, cb: BlobCallback) {
      expect([this.width, this.height]).toEqual([3000, 1500]);
      cb(new Blob(['png']));
    });
    const created = vi.fn(() => 'blob:padded');
    const revoked = vi.fn();
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: revoked }));
    document.body.innerHTML = '<div class="split-view-leaf"></div>';
    const pane = document.querySelector<HTMLElement>('.split-view-leaf')!;
    invoke.mockImplementation(async (cmd: string) => (cmd === 'read_image_base64' ? 'data:image/png;base64,BBBB' : null));
    updateSetting('backgroundImagePath', 'C:/padded.png');
    updateSetting('backgroundScreenSpace', true);
    await flush();
    await flush();
    screenSpaceForTests.take(geometry({ x: 0, y: 0, width: 4000, height: 1000 }, 500, 100));
    await flush();
    // The image at 500, 250 in the canvas; each edge's last row or column stretched 500 or 250 px out.
    expect(draws[0]).toEqual([500, 250]);
    expect(draws[1]).toEqual([0, 0, 2000, 1, 500, 0, 2000, 250]);
    expect(draws).toHaveLength(9);
    expect(pane.style.backgroundImage).toContain('blob:padded');
    // Scaled 2x to cover: 1000 and 500 px of padding each way around the 4000 x 2000 picture.
    const root = document.documentElement.style;
    expect(root.getPropertyValue('--tp-screen-bg-size')).toBe('6000px 3000px');
    expect(root.getPropertyValue('--tp-screen-bg-position')).toBe('-1500px -1100px');
    // Another image: the padded copy let go.
    updateSetting('backgroundImagePath', '');
    expect(revoked).toHaveBeenCalledWith('blob:padded');
    updateSetting('backgroundScreenSpace', false);
    applyPaneBackgrounds();
    getContext.mockRestore();
    toBlob.mockRestore();
    vi.unstubAllGlobals();
  });
});

describe('a moved window', () => {
  const desktop = { x: 0, y: 0, width: 3840, height: 2160 };
  /** The shared memory as screen_space.rs `win::write` leaves it: a count, then the place. */
  const memory = (count: number, x: number, y: number) => Float64Array.of(count, x, y, 0);

  it('reads the shared place only once it is written whole', () => {
    expect(sharedPlace(memory(2, 300, 40))).toEqual({ x: 300, y: 40, count: 2 });
    // Nothing written yet, being written (odd), or no memory: none.
    expect(sharedPlace(memory(0, 300, 40))).toBeNull();
    expect(sharedPlace(memory(3, 300, 40))).toBeNull();
    expect(sharedPlace(null)).toBeNull();
    expect(sharedPlace(Float64Array.of(2, Number.NaN, 0))).toBeNull();
  });

  it('is drawn where the shared place has it at the frame, not where the last move heard put it', () => {
    screenSpaceForTests.setWanted(true);
    screenSpaceForTests.take(geometry(desktop, 100, 50, 1.5, 1));
    screenSpaceForTests.frame();
    expect(screenGeometry()!.x).toBe(100);
    // The window procedure has moved it on since: the frame draws that, the rest of the geometry heard.
    const mem = memory(2, 140, 60);
    screenSpaceForTests.share(mem);
    screenSpaceForTests.frame();
    expect(screenGeometry()).toMatchObject({ x: 140, y: 60, unitsPerCss: 1.5, desktop });
    expect(heardGeometry()!.x).toBe(100);
    // A step the page never heard of: drawn in the next frame all the same.
    mem.set([4, 148, 60]);
    screenSpaceForTests.frame();
    expect(screenGeometry()!.x).toBe(148);
    // Mid-write: the place heard, never half a place.
    mem[0] = 5;
    screenSpaceForTests.frame();
    expect(screenGeometry()!.x).toBe(100);
    // Off (the dev harness's measure without): the place heard.
    mem[0] = 6;
    setScreenSpaceFollowing(false);
    screenSpaceForTests.frame();
    expect(screenGeometry()!.x).toBe(100);
    setScreenSpaceFollowing(true);
    screenSpaceForTests.frame();
    expect(screenGeometry()!.x).toBe(148);
  });

  it('has nothing predicted: drawn where it is, however fast it moved', () => {
    screenSpaceForTests.setWanted(true);
    for (let i = 0; i < 4; i++) screenSpaceForTests.take(geometry(desktop, 100 + 40 * i, 50));
    screenSpaceForTests.frame();
    expect(screenGeometry()!.x).toBe(220);
  });
});

describe('the image padded with its edge', () => {
  it('is padded a quarter of its size each way, less where the canvas would be too big', () => {
    expect(imagePad(1920, 1080)).toEqual({ x: 480, y: 270 });
    // 8192 a side at most: 6000 + 2 x 1096.
    expect(imagePad(6000, 1000).x).toBe(1096);
    // Too big alone: unpadded (the background color past its edge).
    expect(imagePad(9000, 1000)).toEqual({ x: 0, y: 0 });
    expect(imagePad(0, 100)).toEqual({ x: 0, y: 0 });
    const big = imagePad(7000, 4000);
    expect((7000 + 2 * big.x) * (4000 + 2 * big.y)).toBeLessThanOrEqual(8192 * 4096);
  });

  it('places the image itself where covering the desktop puts it, its padding around', () => {
    const g = geometry({ x: 0, y: 0, width: 3840, height: 2160 }, 100, 50);
    const r = imagePlacement(g, 1920, 1080);
    const p = paddedPlacement(g, 1920, 1080, { x: 480, y: 270 });
    // Scaled 2x: 960 x 540 px of padding each way.
    expect(p).toEqual({ left: r.left - 960, top: r.top - 540, width: r.width + 1920, height: r.height + 1080 });
    expect(paddedPlacement(g, 1920, 1080, { x: 0, y: 0 })).toEqual(r);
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
    // The same again is no change; none (a minimized window's) keeps the last.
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
