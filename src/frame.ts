/**
 * The window's frame (Settings > Window frame; src-tauri/src/frame.rs): Termpaper's own title bar, or the
 * system's standard title bar (its buttons, its drag, double click and menu) with the tab strip below it,
 * on every platform (the user's choice, reference/designs/native-window-look.md).
 *
 * The app reads the setting at start, and every window of the run has that frame (`window_platform`'s
 * `frame`). In the system's frame the page hides its own window buttons (src/styles/titlebar.css).
 */

/** The run's frame, as frame.rs gives it. */
interface FrameMetrics {
  mode: 'termpaper' | 'system';
  /** "windows", "macos" or "linux"; empty until window_platform says. */
  platform: string;
}

let current: FrameMetrics = { mode: 'termpaper', platform: '' };

/** Take the run's frame (window_platform's `frame`): what is not the system's is Termpaper's. True if it changed. */
export function setFrame(metrics: unknown, root: HTMLElement = document.documentElement): boolean {
  const m = (metrics && typeof metrics === 'object' ? metrics : {}) as Record<string, unknown>;
  const next: FrameMetrics = { mode: m.mode === 'system' ? 'system' : 'termpaper', platform: typeof m.platform === 'string' ? m.platform : '' };
  const changed = next.mode !== current.mode || next.platform !== current.platform;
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

/** The frame on the root: `tp-frame-system`, and `tp-frame-<platform>` with it. */
function showFrame(root: HTMLElement): void {
  const system = systemFrame();
  root.classList.toggle('tp-frame-system', system);
  for (const p of ['windows', 'macos', 'linux']) root.classList.toggle(`tp-frame-${p}`, system && current.platform === p);
}

/**
 * The query that gives a new window's page the system's frame from its first paint (index.html), as
 * `tpFrame=system-<platform>`; null in Termpaper's frame.
 */
export function frameQuery(): string | null {
  return systemFrame() && current.platform ? `tpFrame=system-${current.platform}` : null;
}
