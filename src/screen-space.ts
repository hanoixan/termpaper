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
 * A dragged window: the system shows it at its new place at once, with the page's last frame, while the
 * page hears of the move and draws its picture there a frame or more later; so the picture would trail the
 * window by that (the owner saw a frame of lag in a drag). During a drag alone (the platform says when one
 * starts and ends: `DRAG_EVENT`), the picture is drawn where the window will be when the frame being drawn
 * shows (`predictAt`): its speed over its last SPEED_MS of places, carried on from its last place to the
 * frame's showing (now plus this window's measured frame interval), no further than MAX_AHEAD_CSS; and
 * only while its last steps agree in direction and size, so a snap, a maximise or a restore's jump, never a
 * drag's step, is never carried on. A window that has stopped (no place for STALE_MS, a pause with the
 * button held) is drawn where it is, the lead eased in and out over three frames (EASE_STEP) so
 * prediction starting or stopping mid-drag never jumps; one whose drag has ended, exactly, at once. The picture is placed once per
 * frame, with the latest place (`frame`), whatever the rate places come at.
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

/** Told when the window's drag starts and ends (screen_space.rs DRAG_EVENT): `{ moving }`. */
const DRAG_EVENT = 'termpaper://screen-drag';
/** A drag's speed is taken over its places of the last this many ms. */
const SPEED_MS = 40;
/** A picture is never carried further ahead than this, in CSS px. */
const MAX_AHEAD_CSS = 64;
/** Nor further in time than this past the window's last place. */
const MAX_LEAD_MS = 50;
/** A window with no new place for this long has stopped (a pause in a drag): drawn where it is. */
const STALE_MS = 34;
/**
 * How many frame intervals after it is drawn a frame shows, against the window's move, by platform: a
 * picture drawn this far ahead neither trails nor leads it. Windows' 0.5 is measured on the screen
 * (dev_harness.rs `background.drag`, steps 7 to 13 ms apart, unsynced with the display, at 60 Hz); the
 * Mac's and Linux's are taken from it, not measured there (the Mac's screen cannot be read without the
 * Screen Recording permission; KWin moves its windows itself): the owner's hand drag checks them, and a
 * 120 or 144 Hz display's.
 */
const SHOW_FRAMES: Record<'windows' | 'macos' | 'linux', number> = { windows: 0.5, macos: 0.5, linux: 0.5 };

/** This platform, for SHOW_FRAMES. */
function platform(): 'windows' | 'macos' | 'linux' {
  const agent = typeof navigator === 'undefined' ? '' : navigator.userAgent;
  return /Windows/.test(agent) ? 'windows' : /Mac OS X|Macintosh/.test(agent) ? 'macos' : 'linux';
}

/** A drag's motion under this many CSS px in half its span is too small to say a direction or a speed. */
const DEADBAND_CSS = 3;
/** The halves of a drag's span keep its speed while the faster is no more than this times the slower. */
const MAX_SPEED_RATIO = 2.5;
/** How much of the predicted lead is shown, eased in and out over three frames (`frame`). */
const EASE_STEP = 1 / 3;

/** A step is the drag's own while it is no more than this many CSS px. */
const MAX_STEP_CSS = 100;

const sameSpace = (a: ScreenGeometry, b: ScreenGeometry) => a.unitsPerCss === b.unitsPerCss && a.desktop.x === b.desktop.x
  && a.desktop.y === b.desktop.y && a.desktop.width === b.desktop.width && a.desktop.height === b.desktop.height;

/**
 * Where a dragged window, last at `places[places.length - 1]`, will be at `showAt` (ms since 1970, the
 * time the frame being drawn shows), as seen at `now`: its speed over the places of its last SPEED_MS,
 * carried on from its last place, at most MAX_LEAD_MS and MAX_AHEAD_CSS ahead. Its last place itself
 * (exactly) where it is not a steady drag's:
 * - fewer than three places in the span, no times, or no place for STALE_MS (it has stopped);
 * - a step over MAX_STEP_CSS (a snap, a maximise, a restore's jump);
 * - its two halves (the span's first and second half, each a vector) turning more than a right angle
 *   apart, or one more than MAX_SPEED_RATIO times as fast as the other. A half that moved under
 *   DEADBAND_CSS says nothing either way: a hand's wobble of a px or two across the drag, or uneven
 *   steps (a move loop's, several a frame), never turns prediction off.
 * @internal Exported for its tests.
 */
export function predictAt(places: ScreenGeometry[], now: number, showAt: number): ScreenGeometry | null {
  const last = places[places.length - 1];
  if (!last) return null;
  if (!last.at || now - last.at > STALE_MS) return last;
  const recent = places.filter((p) => p.at && last.at! - p.at <= SPEED_MS && sameSpace(p, last));
  if (recent.length < 3) return last;
  const k = positive(last.unitsPerCss);
  for (let i = 1; i < recent.length; i++) {
    const step = Math.hypot(recent[i]!.x - recent[i - 1]!.x, recent[i]!.y - recent[i - 1]!.y) / k;
    if (step > MAX_STEP_CSS) return last;
  }
  const first = recent[0]!;
  const span = last.at - first.at!;
  if (!(span >= 6)) return last;
  // The place nearest the span's middle splits it in two halves.
  const middleAt = first.at! + span / 2;
  const middle = recent.reduce((m, p) => (Math.abs(p.at! - middleAt) < Math.abs(m.at! - middleAt) ? p : m), recent[1]!);
  const half = (a: ScreenGeometry, b: ScreenGeometry) => {
    const dt = b.at! - a.at!;
    const dx = (b.x - a.x) / k;
    const dy = (b.y - a.y) / k;
    return { dx, dy, length: Math.hypot(dx, dy), speed: dt > 0 ? Math.hypot(dx, dy) / dt : 0 };
  };
  const [h1, h2] = [half(first, middle), half(middle, last)];
  if (h1.length >= DEADBAND_CSS && h2.length >= DEADBAND_CSS) {
    // More than a right angle apart: turning back.
    if (h1.dx * h2.dx + h1.dy * h2.dy <= 0) return last;
    const [fast, slow] = h1.speed > h2.speed ? [h1.speed, h2.speed] : [h2.speed, h1.speed];
    if (slow <= 0 || fast > MAX_SPEED_RATIO * slow) return last;
  }
  const lead = Math.min(Math.max(showAt - last.at, 0), MAX_LEAD_MS);
  let dx = ((last.x - first.x) / span) * lead;
  let dy = ((last.y - first.y) / span) * lead;
  const length = Math.hypot(dx, dy) / k;
  if (length > MAX_AHEAD_CSS) {
    dx *= MAX_AHEAD_CSS / length;
    dy *= MAX_AHEAD_CSS / length;
  }
  return { ...last, x: last.x + dx, y: last.y + dy };
}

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
 * An image of `width` x `height` scaled uniformly to cover `box` and centred on it, as CSS's `cover` does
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
  const width = g.desktop.width / pk;
  const height = g.desktop.height / pk;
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
/** main.ts has started the watch's side here (a page in a window; not a test's). */
let started = false;
/** The window watches (`screen_space_watch` asked on). */
let watching = false;
/** The window's place as last heard, exactly. */
let geometry: ScreenGeometry | null = null;
/** What the picture follows: `geometry`, or during a drag where the window will be (`predictAt`). */
let shown: ScreenGeometry | null = null;
/** Whether a dragged window's place is predicted (the dev harness turns it off to measure without). */
let predicting = true;
/** The window is being dragged (DRAG_EVENT), and its places of the last moments. */
let dragging = false;
let places: ScreenGeometry[] = [];
/** This window's frame interval, as measured (ms). */
let frameMs = 1000 / 60;
let lastFrameAt = 0;
/** The frame the picture is placed in, asked for (`frame`). */
let frameAsked: number | null = null;
/** How much of the predicted lead is shown, 0 to 1, eased by EASE_STEP a frame. */
let gain = 0;
/** The predicted lead last drawn, in the desktop's units: what is eased out once prediction stops. */
let lead = { dx: 0, dy: 0 };
/** This drag has been predicted already: its first prediction is shown whole, later ones eased in. */
let predictedThisDrag = false;
/** The latest drag signal's number (screen_space.rs `drag`): an older one, arriving late, is dropped. */
let dragSeq = -1;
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

/** The window's place as last heard, exactly (not predicted): for the dev harness's measures. */
export function heardGeometry(): ScreenGeometry | null {
  return wanted && !off ? geometry : null;
}

/** A moving window's place predicted (`on`) or not: the dev harness measures both. */
export function setScreenSpacePrediction(on: boolean): void {
  predicting = on;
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
 * A frame: the picture placed with the latest place, or during a drag where the window will be when this
 * frame shows; asked again while the drag's prediction is under way, so a pause settles to exact.
 */
function frame(): void {
  frameAsked = null;
  const now = Date.now();
  // The frame interval, smoothed, from frames shown back to back (a pause or a clock step is not one).
  const since = now - lastFrameAt;
  if (lastFrameAt && since >= 4 && since < 100) frameMs = frameMs * 0.8 + since * 0.2;
  lastFrameAt = now;
  const g = geometry;
  // This frame shows about SHOW_FRAMES of a frame after the window's move does: the window's place
  // carried on to then (measured: dev_harness.rs `background.drag`, against what reached the screen).
  const ahead = g && dragging && predicting ? predictAt(places, now, now + frameMs * SHOW_FRAMES[platform()]) ?? g : g;
  // The lead eased in and out over a few frames, so prediction turning on or off never jumps: while it
  // is predicted, the lead now; when not, the last lead, fading.
  const predicted = !!(ahead && g && ahead !== g);
  if (predicted) lead = { dx: ahead!.x - g!.x, dy: ahead!.y - g!.y };
  // A drag's first prediction whole (it starts from rest, nothing to ease from); mid-drag, eased.
  gain = predicted ? (predictedThisDrag ? Math.min(1, gain + EASE_STEP) : 1) : Math.max(0, gain - EASE_STEP);
  if (predicted) predictedThisDrag = true;
  if (gain <= 0) lead = { dx: 0, dy: 0 };
  const next = g && gain > 0 ? { ...g, x: g.x + lead.dx * gain, y: g.y + lead.dy * gain } : g;
  const moved = !same(next, shown);
  shown = next;
  if (moved && screenGeometry()) changed();
  if (shown !== geometry || gain > 0) askFrame();
}

/** A geometry heard or asked: the background follows it in the next frame, if it is new. */
function take(g: unknown): void {
  // None: minimised, or not to be had; what was shown stays.
  if (!isGeometry(g) || same(g, geometry)) return;
  geometry = g;
  if (dragging) {
    places.push(g);
    const latest = g.at ?? 0;
    places = places.filter((p) => !p.at || latest - p.at <= 200);
  }
  // Heard: watched after all.
  setFailure(null);
  askFrame();
}

/**
 * The window's drag started (`moving`) or ended, signal `seq` (null: unnumbered): predicted while it
 * lasts; at its end exact at once. A signal older than the latest is dropped (a
 * start arriving after its own end, a quick click on the caption).
 */
function drag(moving: boolean, seq: number | null = null): void {
  if (seq !== null) {
    if (seq <= dragSeq) return;
    dragSeq = seq;
  }
  dragging = moving;
  if (moving) predictedThisDrag = false;
  // Its end: exact at once (a snap or a jump at the drop is never shown carried on by a fading lead).
  if (!moving) {
    gain = 0;
    lead = { dx: 0, dy: 0 };
  }
  places = moving && geometry ? [geometry] : [];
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
    webview.listen<unknown>(DRAG_EVENT, (e) => {
      const p = e.payload as { moving?: unknown; seq?: unknown } | null;
      drag(p?.moving === true, typeof p?.seq === 'number' ? p.seq : null);
    }).then(keep)
      .catch((e) => log.warn('background', 'Could not hear the window\'s drags:', e));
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
    dragging = false;
    places = [];
    setFailure(null);
  }
}

/**
 * The window's side starts (main.ts, once window_platform has answered): `why` it cannot be had here, or
 * null. Shown again, the window asks at once (a monitor may have changed while it was hidden).
 */
export function startScreenSpace(why: string | null): void {
  off = why;
  if (!started) {
    started = true;
    document.addEventListener('visibilitychange', ask);
  }
  follow();
  changed();
}

/** The settings ask for screen space (`on`) or not (settings.ts). */
export function setScreenSpaceWanted(on: boolean): void {
  if (on === wanted) return;
  wanted = on;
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
    started = false;
    watching = false;
    geometry = null;
    shown = null;
    predicting = true;
    dragging = false;
    places = [];
    frameMs = 1000 / 60;
    lastFrameAt = 0;
    gain = 0;
    lead = { dx: 0, dy: 0 };
    predictedThisDrag = false;
    dragSeq = -1;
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
  drag,
  dragging: (): boolean => dragging,
  setWanted(on: boolean): void {
    wanted = on;
  },
};
