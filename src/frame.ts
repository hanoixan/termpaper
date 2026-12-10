/**
 * The window's frame (Settings > Window frame; src-tauri/src/frame.rs): Termpaper's own title bar, or the
 * system's frame and window buttons, with the tab strip laid out round them.
 *
 * The app reads the setting at start, and every window of the run has that frame (`window_platform`'s
 * `frame`). In the system's frame the page hides its own window buttons and gives the strip the room the
 * frame leaves it (`--tp-strip-height` and `--tp-frame-{left,right,top}`, src/styles/titlebar.css), asked
 * again after each resize (`window_frame`):
 * - Windows: DWM's caption buttons on the strip's right, DWM's frame (its color, or Mica) behind the
 *   strip; the strip's empty space is a real caption (`app-region: drag`: the system's drag, snapping,
 *   double click and menu). The resize band at the window's top lies over the tabs, which show whole:
 *   the page draws there, and a press in the band (`#titlebar-resize-top`) starts the system's resize
 *   from the top (`onTopBandPress`); over DWM's buttons the band is the window's own (frame.rs).
 * - macOS: macOS's own standard title bar above the strip.
 * - Linux: the window manager's title bar above the strip, which keeps only its tabs and buttons.
 */

/** The frame's room for the strip, in CSS px, as frame.rs gives it. */
interface FrameMetrics {
  mode: 'termpaper' | 'system';
  /** "windows", "macos" or "linux"; empty until window_platform says. */
  platform: string;
  stripHeight: number;
  left: number;
  right: number;
  top: number;
  /**
   * The page's rows above the screen's top (Windows' system frame, maximized: the client keeps the top
   * border that hangs off the monitor), so the screen's top row is this far down the page.
   */
  hang: number;
}

/** Which part of the top band a press was in: its top left corner, or the edge. */
type TopBandPart = 'left' | 'top';

let topBandPress: ((part: TopBandPart) => void) | null = null;

/** What a press in the top band (Windows, the system's frame) does: window/settings.ts starts the system's resize. */
export function onTopBandPress(press: (part: TopBandPart) => void): void {
  topBandPress = press;
}

/** The strip's height in Termpaper's frame (titlebar.css). */
const STRIP_HEIGHT = 36;

const TERMPAPER: FrameMetrics = { mode: 'termpaper', platform: '', stripHeight: STRIP_HEIGHT, left: 0, right: 0, top: 0, hang: 0 };

let current: FrameMetrics = { ...TERMPAPER };
/** The strip's height the tabs want (tab-look.ts, from Settings' tab font sizes). */
let wanted = STRIP_HEIGHT;
/** The page's root, as the frame was last shown on it. */
let shownOn: HTMLElement | null = null;

/**
 * The strip's height now: the tabs' (`setTabStripHeight`), in Termpaper's frame and Linux's system one (the
 * window manager's title bar is above the strip); never less than the system's caption buttons or title bar
 * where they are on the strip (Windows, macOS).
 */
export function stripHeightNow(): number {
  const floor = current.mode === 'system' && (current.platform === 'windows' || current.platform === 'macos') ? current.stripHeight : 0;
  return Math.max(wanted, floor);
}

/**
 * The tabs want a strip `px` high (Settings' tab font sizes, tab-look.ts): the strip and the title bar take it,
 * as the frame allows (`stripHeightNow`). True if that changed.
 */
export function setTabStripHeight(px: number, root: HTMLElement = shownOn ?? document.documentElement): boolean {
  if (!Number.isFinite(px) || px <= 0 || px === wanted) return false;
  wanted = px;
  showFrame(root);
  return true;
}

/** A length frame.rs gives, or `fallback` where it is not one. */
function length(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/**
 * Take the frame's metrics (window_platform's `frame`, `window_frame`) and lay the strip out for them;
 * what is not the system's frame is Termpaper's. True if they changed.
 */
export function setFrame(metrics: unknown, root: HTMLElement = document.documentElement): boolean {
  const m = (metrics && typeof metrics === 'object' ? metrics : {}) as Record<string, unknown>;
  const system = m.mode === 'system';
  const next: FrameMetrics = system
    ? {
      mode: 'system',
      platform: typeof m.platform === 'string' ? m.platform : '',
      stripHeight: length(m.stripHeight, STRIP_HEIGHT) || STRIP_HEIGHT,
      left: length(m.left, 0),
      right: length(m.right, 0),
      top: length(m.top, 0),
      hang: length(m.hang, 0),
    }
    : { ...TERMPAPER, platform: typeof m.platform === 'string' ? m.platform : '' };
  const changed = (Object.keys(next) as (keyof FrameMetrics)[]).some((k) => next[k] !== current[k]);
  current = next;
  showFrame(root);
  return changed;
}

/**
 * The frame the page was opened in, as index.html's first paint set it from the window's query (the
 * system's on a platform, else nothing): what a page goes by where window_platform cannot say.
 */
export function pageFrame(root: HTMLElement = document.documentElement): unknown {
  if (!root.classList.contains('tp-frame-system')) return undefined;
  const platform = ['windows', 'macos', 'linux'].find((p) => root.classList.contains(`tp-frame-${p}`)) ?? '';
  return { mode: 'system', platform };
}

/**
 * The frame's metrics now.
 * @internal Exported for its tests and scenes.
 */
export function frameNow(): FrameMetrics {
  return { ...current };
}

/** Whether the window has the system's frame. */
export function systemFrame(): boolean {
  return current.mode === 'system';
}

/** Whether the window has the system's frame on `platform` ("windows", "macos", "linux"). */
export function systemFrameOn(platform: string): boolean {
  return systemFrame() && current.platform === platform;
}

/**
 * The frame on the root: `tp-frame-system`, and `tp-frame-<platform>` with it, and the strip's room as
 * tokens. On Windows the strip's drag regions are a real caption instead (CSS `app-region`), which
 * Termpaper's drag and double click (`data-tauri-drag-region`) would stand in for.
 */
function showFrame(root: HTMLElement): void {
  const system = systemFrame();
  root.classList.toggle('tp-frame-system', system);
  for (const p of ['windows', 'macos', 'linux']) root.classList.toggle(`tp-frame-${p}`, system && current.platform === p);
  shownOn = root;
  root.style.setProperty('--tp-strip-height', `${stripHeightNow()}px`);
  root.style.setProperty('--tp-frame-left', `${current.left}px`);
  root.style.setProperty('--tp-frame-right', `${current.right}px`);
  root.style.setProperty('--tp-frame-top', `${current.top}px`);
  root.style.setProperty('--tp-frame-hang', `${current.hang}px`);
  if (systemFrameOn('windows')) {
    for (const id of ['titlebar-spacer', 'titlebar-settings-gap', 'titlebar-edge']) root.ownerDocument.getElementById(id)?.removeAttribute('data-tauri-drag-region');
  }
  showTopBand(root);
}

/**
 * Windows, the system's frame: the band at the window's top (`--tp-frame-top` high, up to DWM's buttons)
 * that resizes the window from the top over the tabs, with its top left corner; gone elsewhere.
 */
function showTopBand(root: HTMLElement): void {
  const doc = root.ownerDocument;
  let band = doc.getElementById('titlebar-resize-top');
  if (!systemFrameOn('windows')) {
    band?.remove();
    return;
  }
  if (band || !doc.body) return;
  band = doc.createElement('div');
  band.id = 'titlebar-resize-top';
  const corner = doc.createElement('div');
  corner.className = 'titlebar-resize-corner';
  band.appendChild(corner);
  band.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    topBandPress?.(e.target === corner ? 'left' : 'top');
  });
  doc.body.appendChild(band);
}

/**
 * The query that gives a new window's page the system's frame from its first paint (index.html), as
 * `tpFrame=system-<platform>`; null in Termpaper's frame.
 */
export function frameQuery(): string | null {
  return systemFrame() && current.platform ? `tpFrame=system-${current.platform}` : null;
}
