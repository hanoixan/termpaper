/**
 * The window's frame (Settings > Window frame; src-tauri/src/frame.rs): Termpaper's own title bar, or the
 * system's frame and window buttons, with the tab strip laid out round them.
 *
 * The app reads the setting at start, and every window of the run has that frame (`window_platform`'s
 * `frame`). In the system's frame the page hides its own window buttons and gives the strip the room the
 * frame leaves it (`--tp-strip-height` and `--tp-frame-{left,right,top}`, src/styles/titlebar.css), asked
 * again after each resize (`window_frame`):
 * - Windows: DWM's caption buttons on the strip's right, the resize band above the tabs, DWM's frame
 *   (its colour, or Mica) behind the strip; the strip's empty space is a real caption (`app-region: drag`:
 *   the system's drag, snapping, double click and menu).
 * - macOS: the traffic lights on the strip's left (none in full screen), the strip as tall as AppKit's
 *   title bar; a double click on it does what System Settings says (`doubleClickAction`).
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
}

/** The strip's height in Termpaper's frame (titlebar.css). */
const STRIP_HEIGHT = 36;

const TERMPAPER: FrameMetrics = { mode: 'termpaper', platform: '', stripHeight: STRIP_HEIGHT, left: 0, right: 0, top: 0 };

let current: FrameMetrics = { ...TERMPAPER };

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
  root.style.setProperty('--tp-strip-height', `${current.stripHeight}px`);
  root.style.setProperty('--tp-frame-left', `${current.left}px`);
  root.style.setProperty('--tp-frame-right', `${current.right}px`);
  root.style.setProperty('--tp-frame-top', `${current.top}px`);
  if (systemFrameOn('windows')) {
    for (const id of ['titlebar-spacer', 'titlebar-settings-gap']) root.ownerDocument.getElementById(id)?.removeAttribute('data-tauri-drag-region');
  }
}

/**
 * The query that gives a new window's page the system's frame from its first paint (index.html), as
 * `tpFrame=system-<platform>`; null in Termpaper's frame.
 */
export function frameQuery(): string | null {
  return systemFrame() && current.platform ? `tpFrame=system-${current.platform}` : null;
}

/** What a double click on the strip does. */
type DoubleClickAction = 'maximize' | 'minimize' | 'none';

/**
 * macOS's "Double-click a window's title bar to" (`AppleActionOnDoubleClick`, title_bar_action):
 * Minimize, None ("Do Nothing"), else zoom (Maximize, Fill, and absent: macOS's default).
 */
export function doubleClickAction(setting: string | null | undefined): DoubleClickAction {
  if (setting === 'Minimize') return 'minimize';
  if (setting === 'None') return 'none';
  return 'maximize';
}
