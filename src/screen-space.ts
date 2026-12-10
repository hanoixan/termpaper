/**
 * Screen space backgrounds (Settings' Screen space): the background image or webpage spans the whole
 * desktop, every monitor's bounding box, as one picture, scaled uniformly to cover it as it would be to
 * cover the window, and each window shows its own part of it, as a portal into it. Two windows side by side
 * show one continuous picture; a window moved shows another part.
 *
 * The desktop's box and the window's place come from the Rust side (src-tauri/src/screen_space.rs), in
 * the desktop's units (Windows: physical pixels; macOS and Linux: logical ones) with how many of them make
 * one of this window's CSS px: at each move, size and scale change while the window watches
 * (`termpaper://screen-geometry`), and asked every POLL_MS besides, for a monitor added, taken away or
 * rearranged (no event tells of that). Where a window cannot know its place (Wayland, but for KDE's KWin)
 * the option is off in Settings, with why (`screenSpaceOff`), and the background stays in the window.
 *
 * Placement is here (`desktopInWindow`, `cover`, `pagePlacement`); the image's layers (settings.ts) and
 * the webpage's frame (background-page.ts) follow `screenGeometry`, and each change (`onScreenGeometry`).
 *
 * A moved window: the system shows it at its new place at once, with the page's last frame; the picture is
 * then drawn, in each frame the page draws, for where the window is when that frame is drawn (`frame`), with
 * nothing predicted: on Windows read in the frame itself from memory its window procedure writes at each
 * step of a move (`sharedPlace`; screen_space.rs `win`), elsewhere the latest place heard (the Mac's window
 * server, KWin's report). Where the window has moved past the picture's last place, or hangs off the
 * desktop, the image shows its own edge carried on (`imagePad`, settings.ts `padImage`), never a bare color.
 */
import { invoke } from './invoke';
import { log } from './log';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';

/**
 * What the Rust side tells a window that watches (screen_space.rs GEOMETRY_EVENT).
 * @internal Exported for its tests.
 */
export const GEOMETRY_EVENT = 'termpaper://screen-geometry';

/** Told when the window's place could not be watched after all (screen_space.rs FAILED_EVENT). */
const FAILED_EVENT = 'termpaper://screen-space-failed';

/**
 * The largest a screen space page is laid out at, in its CSS px: a side, and the area (16 M px², 4096 px
 * squared). A larger desktop lays the page out at a larger unit, alike in every window (`pagePlacement`),
 * so a page that sizes a canvas to its viewport never gets one past the engines' limits.
 */
const PAGE_MAX_SIDE = 8192;
const PAGE_MAX_AREA = 4096 * 4096;

/** Frames are drawn this long after the shared place last changed, to follow a move the page has not heard of. */
const FOLLOW_MS = 250;

/** How often the geometry is asked while the window watches and shows, for a change of monitors. */
const POLL_MS = 2000;

/** A rectangle in the desktop's units. */
interface DesktopRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The desktop's box and the window's place (screen_space.rs `Geometry`). */
export interface ScreenGeometry {
  /** Every monitor's bounding box, in the desktop's units. */
  desktop: DesktopRect;
  /** The window's page's top left, in the desktop's units. */
  x: number;
  y: number;
  /** The desktop's units in one of this window's CSS px. */
  unitsPerCss: number;
  /** The desktop's units in one of a background webpage's CSS px: alike in every window. */
  pageUnitsPerCss: number;
  /** When the window was seen there, ms since 1970 (screen_space.rs `send`); 0 where unknown. */
  at?: number;
}

/** A rectangle in the window's CSS px, from its page's top left. */
interface CssRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

const positive = (v: number) => (Number.isFinite(v) && v > 0 ? v : 1);

/** The desktop's box in the window's CSS px, from the page's top left (its origin is up and left, or negative). */
export function desktopInWindow(g: ScreenGeometry): CssRect {
  const k = positive(g.unitsPerCss);
  return {
    left: (g.desktop.x - g.x) / k,
    top: (g.desktop.y - g.y) / k,
    width: g.desktop.width / k,
    height: g.desktop.height / k,
  };
}

/**
 * An image of `width` x `height` scaled uniformly to cover `box` and centered on it, as CSS's `cover` does
 * the window: the smallest scale that leaves no part of the box bare. `box` itself for an image of no size.
 * @internal Exported for its tests.
 */
export function cover(width: number, height: number, box: CssRect): CssRect {
  if (!(width > 0 && height > 0)) return { ...box };
  const s = Math.max(box.width / width, box.height / height);
  const w = width * s;
  const h = height * s;
  return { left: box.left + (box.width - w) / 2, top: box.top + (box.height - h) / 2, width: w, height: h };
}

/**
 * Where the background image's layer is drawn in screen space: its size and its place, CSS px from the
 * page's top left. Covered and rounded in the desktop's units (physical px on Windows, points elsewhere),
 * so every window, whatever its scale, puts the picture's edges on the same pixels: no seam between two.
 * Padded with its edge, it is laid out by `paddedPlacement`.
 * @internal Exported for its tests.
 */
export function imagePlacement(g: ScreenGeometry, width: number, height: number): CssRect {
  const d = g.desktop;
  const c = cover(width, height, { left: d.x, top: d.y, width: d.width, height: d.height });
  const k = positive(g.unitsPerCss);
  const [x, y, w, h] = [c.left, c.top, c.width, c.height].map(Math.round) as [number, number, number, number];
  return { left: (x - g.x) / k, top: (y - g.y) / k, width: w / k, height: h / k };
}

/** The background webpage's frame in screen space. */
interface PagePlacement {
  /** Its place, CSS px from the page's top left. */
  left: number;
  top: number;
  /** The size its page is laid out at: the desktop's, in the page's CSS px (alike in every window). */
  width: number;
  height: number;
  /** What it is scaled by to this window's CSS px (1 but for a window on a monitor of another DPI than the primary's, on Windows). */
  scale: number;
  /** The desktop is larger than a page is laid out at (PAGE_MAX_SIDE, PAGE_MAX_AREA): laid out at a larger unit. */
  capped: boolean;
}

/**
 * The webpage's frame laid out at the desktop's size in the page's CSS px, scaled to this window's, at the
 * desktop's place (its box, background-page.ts, shows the part over the panes).
 */
export function pagePlacement(g: ScreenGeometry): PagePlacement {
  const box = desktopInWindow(g);
  const d = g.desktop;
  const asked = positive(g.pageUnitsPerCss);
  const pk = Math.max(asked, d.width / PAGE_MAX_SIDE, d.height / PAGE_MAX_SIDE, Math.sqrt((d.width * d.height) / PAGE_MAX_AREA));
  const width = d.width / pk;
  const height = d.height / pk;
  const scale = width > 0 ? box.width / width : 1;
  return {
    left: box.left,
    top: box.top,
    width,
    height,
    scale,
    capped: pk > asked,
  };
}

/** Each side of a screen space image is padded with its edge, stretched, by this share of its size. */
const PAD_SHARE = 0.25;
/** A padded image is drawn on a canvas no bigger than this a side, nor than this in area. */
const PAD_MAX_SIDE = 8192;
const PAD_MAX_AREA = 8192 * 4096;

/**
 * How far each side of an image `width` by `height` is padded with its edge texels (`padImage`,
 * settings.ts): what a window moved past where the picture was last drawn, or hanging off the desktop,
 * shows instead of nothing. PAD_SHARE of each side, less where the canvas would be too big, none at all
 * where the image alone is (there the background color shows past its edge).
 */
export function imagePad(width: number, height: number): { x: number; y: number } {
  const w = Math.max(0, Math.floor(width));
  const h = Math.max(0, Math.floor(height));
  if (!w || !h || w > PAD_MAX_SIDE || h > PAD_MAX_SIDE || w * h > PAD_MAX_AREA) return { x: 0, y: 0 };
  let x = Math.round(w * PAD_SHARE);
  let y = Math.round(h * PAD_SHARE);
  const fit = Math.min(1, (PAD_MAX_SIDE - w) / 2 / Math.max(1, x), (PAD_MAX_SIDE - h) / 2 / Math.max(1, y));
  x = Math.floor(x * fit);
  y = Math.floor(y * fit);
  // Within the area, both shrunk alike.
  while (x + y > 0 && (w + 2 * x) * (h + 2 * y) > PAD_MAX_AREA) {
    x = Math.floor(x * 0.9);
    y = Math.floor(y * 0.9);
  }
  return { x, y };
}

/**
 * A padded image's size and place in screen space: the image itself covers the desktop as `imagePlacement`
 * has it, its padding around that.
 */
export function paddedPlacement(g: ScreenGeometry, width: number, height: number, pad: { x: number; y: number }): CssRect {
  const r = imagePlacement(g, width, height);
  const kx = width > 0 ? r.width / width : 1;
  const ky = height > 0 ? r.height / height : 1;
  return { left: r.left - pad.x * kx, top: r.top - pad.y * ky, width: r.width + 2 * pad.x * kx, height: r.height + 2 * pad.y * ky };
}

/** Whether two geometries are the same. */
function same(a: ScreenGeometry | null, b: ScreenGeometry | null): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y && a.unitsPerCss === b.unitsPerCss && a.pageUnitsPerCss === b.pageUnitsPerCss
    && a.desktop.x === b.desktop.x && a.desktop.y === b.desktop.y && a.desktop.width === b.desktop.width && a.desktop.height === b.desktop.height;
}

/** Whether `g` is a geometry as the Rust side sends one. */
function isGeometry(g: unknown): g is ScreenGeometry {
  const v = g as ScreenGeometry | null;
  const finite = (n: unknown) => typeof n === 'number' && Number.isFinite(n);
  return !!v && typeof v === 'object' && !!v.desktop && finite(v.x) && finite(v.y) && finite(v.unitsPerCss)
    && finite(v.pageUnitsPerCss) && finite(v.desktop.x) && finite(v.desktop.y) && v.desktop.width > 0 && v.desktop.height > 0;
}

// ---------------------------------------------------------------------------
// The window's watch
// ---------------------------------------------------------------------------

/** Why screen space cannot be had here, or null where it can (window_platform's `screenSpaceOff`). */
let off: string | null = null;
/** The settings ask for it (Screen space on, and a background to show). */
let wanted = false;
/** window/settings.ts has started the watch's side here (a page in a window; not a test's). */
let started = false;
/** The window watches (`screen_space_watch` asked on). */
let watching = false;
/** The window's place as last heard, exactly. */
let geometry: ScreenGeometry | null = null;
/** What the picture follows: `geometry`, or the window's place as the page reads it in the frame (`frame`). */
let shown: ScreenGeometry | null = null;
/** Whether the shared place is read in each frame (the dev harness turns it off to measure without). */
let following = true;
/**
 * The window's place shared by the Rust side (Windows; screen_space.rs `win`): a count, odd while being
 * written and even once written (0: nothing yet), then the page's top left in the desktop's units.
 */
let shared: Float64Array | null = null;
/** The shared place's count when a frame last read it, and when it last changed (performance.now ms). */
let sharedCount = 0;
let sharedChangedAt = 0;
/** The frame the picture is placed in, asked for (`frame`). */
let frameAsked: number | null = null;
let poll: ReturnType<typeof setInterval> | null = null;
let unlisten: (() => void)[] = [];
const listeners = new Set<() => void>();
/** Why the window's place could not be watched after all (KWin did not report it), or null. */
let failure: string | null = null;
const failureListeners = new Set<(why: string | null) => void>();

/** Calls `listener` when the window's place cannot be watched after all (why), or can again (null); a stop function. */
export function onScreenSpaceFailure(listener: (why: string | null) => void): () => void {
  failureListeners.add(listener);
  return () => failureListeners.delete(listener);
}

function setFailure(why: string | null): void {
  if (why === failure) return;
  failure = why;
  for (const listener of [...failureListeners]) listener(why);
}

/** Why Settings' Screen space is off here (Wayland without KWin), or null where it can be had. */
export function screenSpaceOff(): string | null {
  return off;
}

/**
 * The geometry the background follows: null while it stays in the window (Screen space off or not to be
 * had here, or the window's place not known yet).
 */
export function screenGeometry(): ScreenGeometry | null {
  return wanted && !off ? shown : null;
}

/** The window's place as last heard (not the shared place read in the frame): for the dev harness's measures. */
export function heardGeometry(): ScreenGeometry | null {
  return wanted && !off ? geometry : null;
}

/** Whether the window's place is shared with the page (`sharedPlace`): for the dev harness's measures. */
export function screenSpaceFollowState(): { shared: boolean } {
  return { shared: !!shared };
}

/** The shared place read in each frame (`on`), or only places heard: the dev harness measures both. */
export function setScreenSpaceFollowing(on: boolean): void {
  following = on;
}

/**
 * The window's place now, as the Rust side last wrote it (`shared`), and the count it was written under; null
 * where nothing is shared, nothing has been written, or it is being written (read again, then given up).
 * @internal Exported for its tests.
 */
export function sharedPlace(mem: Float64Array | null = shared): { x: number; y: number; count: number } | null {
  if (!mem || mem.length < 3) return null;
  for (let i = 0; i < 3; i++) {
    const count = mem[0]!;
    const x = mem[1]!;
    const y = mem[2]!;
    if (count > 0 && count % 2 === 0 && mem[0] === count && Number.isFinite(x) && Number.isFinite(y)) return { x, y, count };
  }
  return null;
}

/** WebView2's shared buffer of the window's place, posted by screen_space.rs `win::share` (Windows alone). */
function listenShared(): void {
  const webview = (globalThis as { chrome?: { webview?: { addEventListener?: (type: string, f: (e: unknown) => void) => void } } }).chrome?.webview;
  webview?.addEventListener?.('sharedbufferreceived', (e) => {
    const event = e as { additionalData?: { termpaper?: string }; getBuffer?: () => ArrayBuffer };
    if (event.additionalData?.termpaper !== 'screen-place' || typeof event.getBuffer !== 'function') return;
    shared = new Float64Array(event.getBuffer());
    sharedCount = 0;
    askFrame();
  });
}

const frameListeners = new Set<() => void>();

/** Calls `listener` at the end of each frame the picture is placed in (`frame`): the dev harness's trace. */
export function onScreenSpaceFrame(listener: () => void): () => void {
  frameListeners.add(listener);
  return () => frameListeners.delete(listener);
}

/** Calls `listener` at each change of `screenGeometry`; a stop function. */
export function onScreenGeometry(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function changed(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch (e) {
      log.warn('background', 'A screen space listener failed:', e);
    }
  }
}

const raf = (cb: () => void): number => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(cb) : setTimeout(cb, 16) as unknown as number);

/** The picture placed in the next frame (once, whatever the rate places come at). */
function askFrame(): void {
  if (frameAsked === null) frameAsked = raf(frame);
}

/**
 * A frame: the picture placed for where the window is now, as read in the frame itself: the shared place
 * (`sharedPlace`), with the rest of the geometry (the desktop, the scales) as last heard; else the place
 * last heard. Asked again while the shared place changes, and FOLLOW_MS after, so a move the page has not
 * heard of yet is drawn in the frame it shows in.
 */
function frame(): void {
  frameAsked = null;
  const g = geometry;
  const place = g && following ? sharedPlace() : null;
  const next = g && place ? { ...g, x: place.x, y: place.y } : g;
  const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
  if (place && place.count !== sharedCount) {
    sharedCount = place.count;
    sharedChangedAt = now;
  }
  const moved = !same(next, shown);
  shown = next;
  if (moved && screenGeometry()) changed();
  if (place && now - sharedChangedAt < FOLLOW_MS) askFrame();
  for (const listener of [...frameListeners]) listener();
}

/** A geometry heard or asked: the background follows it in the next frame, if it is new. */
function take(g: unknown): void {
  // None: minimized, or not to be had; what was shown stays.
  if (!isGeometry(g) || same(g, geometry)) return;
  geometry = g;
  // Heard: watched after all.
  setFailure(null);
  askFrame();
}

function ask(): void {
  if (!watching || document.visibilityState === 'hidden') return;
  invoke<ScreenGeometry | null>('screen_geometry').then(take).catch((e) => log.warn('background', 'screen_geometry failed:', e));
}

/** The watch on or off, as the settings and the platform have it. */
function follow(): void {
  const on = started && wanted && !off;
  if (on === watching) return;
  watching = on;
  invoke('screen_space_watch', { on }).catch((e) => log.warn('background', 'screen_space_watch failed:', e));
  if (on) {
    const keep = (stop: () => void) => {
      if (watching) unlisten.push(stop);
      else stop();
    };
    const webview = getCurrentWebviewWindow();
    webview.listen<unknown>(GEOMETRY_EVENT, (e) => take(e.payload)).then(keep)
      .catch((e) => log.warn('background', 'Could not hear the screen geometry:', e));
    webview.listen<unknown>(FAILED_EVENT, (e) => setFailure(typeof e.payload === 'string' ? e.payload : 'The window\'s place could not be watched.')).then(keep)
      .catch((e) => log.warn('background', 'Could not hear the screen space\'s failure:', e));
    poll = setInterval(ask, POLL_MS);
    ask();
  } else {
    for (const stop of unlisten) stop();
    unlisten = [];
    if (poll !== null) clearInterval(poll);
    poll = null;
    // What it was is stale once the window may have moved: screen space shown again waits for a new one.
    geometry = null;
    shown = null;
    setFailure(null);
  }
}

/**
 * The window's side starts (window/settings.ts, once window_platform has answered): `why` it cannot be had here, or
 * null. Shown again, the window asks at once (a monitor may have changed while it was hidden).
 */
export function startScreenSpace(why: string | null): void {
  off = why;
  if (!started) {
    started = true;
    document.addEventListener('visibilitychange', ask);
    listenShared();
  }
  follow();
  changed();
}

/** Who asks for screen space now: the window's settings (`window`), and panes with a background of their own. */
const askers = new Set<string>();

/** The settings ask for screen space (`on`) or not (settings.ts), or with `by`, a pane's own (pane-backdrop.ts). */
export function setScreenSpaceWanted(on: boolean, by = 'window'): void {
  if (on) askers.add(by);
  else askers.delete(by);
  if ((askers.size > 0) === wanted) return;
  wanted = askers.size > 0;
  follow();
  // Screen space shown or left: the background goes where it now belongs.
  changed();
}

/**
 * Tests': the state as a page that never started (the listeners kept: settings.ts's and the page's
 * are the modules' own), and a geometry taken as if heard.
 * @internal
 */
export const screenSpaceForTests = {
  reset(): void {
    off = null;
    wanted = false;
    askers.clear();
    started = false;
    watching = false;
    geometry = null;
    shown = null;
    following = true;
    shared = null;
    sharedCount = 0;
    sharedChangedAt = 0;
    unlisten = [];
    failure = null;
    if (poll !== null) clearInterval(poll);
    poll = null;
  },
  /** A geometry taken as if heard, and the frame it is placed in run at once. */
  take(g: unknown): void {
    take(g);
    this.frame();
  },
  /** The frame asked for, run now. */
  frame(): void {
    if (frameAsked !== null) {
      if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frameAsked);
      clearTimeout(frameAsked);
      frameAsked = null;
    }
    frame();
  },
  share(mem: Float64Array | null): void {
    shared = mem;
    sharedCount = 0;
  },
  setWanted(on: boolean): void {
    wanted = on;
  },
};
