/**
 * The options every window the frontend opens is built with (a new window, a
 * torn-off tab's, a restored or preset one): the shared browser arguments,
 * and, in a run with a profile of its own, its WebView2 folder. In a
 * self-test run every such window opens unfocused, so the run never takes the
 * focus from the user's own work (src-tauri/src/self_test.rs), as in any run
 * whose windows take none (`unfocused`: the dev harness's own test). In the system's
 * frame (src/frame.ts) each is built for it, as frame.rs's `configure` builds
 * the app's own.
 */
import { withBrowserArgs } from './audio/policy';
import { invoke } from './invoke';
import { getCurrentWindow, type PhysicalSize, type Window } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { frameQuery, systemFrame, systemFrameOn } from './frame';

interface WindowLaunch {
  /** The self-test suite being run, if any. */
  selfTest: string | null;
  /** The profile's WebView2 folder; null for WebView2's default. */
  webviewDataDir: string | null;
  /** The run's windows take no focus (lib.rs `window_takes_focus`). */
  unfocused?: boolean;
  /** The windows' WebView2 arguments where the run changes them (the dev harness's DevTools port): every
   * window's must match. Null: BROWSER_ARGS. */
  browserArgs?: string | null;
}

let launch: WindowLaunch = { selfTest: null, webviewDataDir: null, unfocused: false, browserArgs: null };

/** Called once at start, with what get_launch_args said. */
export function configureWindows(next: WindowLaunch): void {
  launch = { selfTest: next.selfTest ?? null, webviewDataDir: next.webviewDataDir ?? null, unfocused: !!next.unfocused, browserArgs: next.browserArgs ?? null };
}

/**
 * The size a window is saved at and opened again at: its inner size, which a new window's width and
 * height are. Not its outer size, which has what the system adds round it (the system's frame; Windows'
 * borders round an undecorated window with a shadow, as Tauri's JS API makes them by default), and grows
 * at each save and reopen by that much.
 */
export function windowSize(win: Pick<Window, 'innerSize'>): Promise<PhysicalSize> {
  return win.innerSize();
}

/** A new window's size (CSS px), as the first window's in tauri.conf.json. */
const NEW_WINDOW_SIZE = { width: 900, height: 600 } as const;

/** How far down and right of the window it was asked from a new window opens (CSS px). */
const CASCADE = 32;

type Area = { x: number; y: number; width: number; height: number };

/**
 * Where a new window from the menu opens (CSS px): the default size, not the asking window's (which may fill
 * the screen), a cascade step down and right of `from` (that window's position), kept inside `area` (its
 * screen's work area) when there is one to go by.
 */
export function newWindowPlace(from: { x: number; y: number }, area: Area | null): Area {
  const x = from.x + CASCADE;
  const y = from.y + CASCADE;
  if (!area) return { x, y, ...NEW_WINDOW_SIZE };
  const width = Math.min(NEW_WINDOW_SIZE.width, area.width);
  const height = Math.min(NEW_WINDOW_SIZE.height, area.height);
  return {
    x: Math.max(area.x, Math.min(x, area.x + area.width - width)),
    y: Math.max(area.y, Math.min(y, area.y + area.height - height)),
    width,
    height,
  };
}

/**
 * Sizes this window (CSS px) to the size it is saved at (`windowSize`): window_set_inner_size, which in
 * Windows' system frame leaves out the caption Tauri's own setter would add (it is client area there).
 */
export function setWindowSize(width: number, height: number): Promise<void> {
  return invoke('window_set_inner_size', { width, height });
}

/**
 * Ends this window: the app destroys it (teardown.rs), on macOS after closing its page as WebKit expects (a
 * page left open in a window torn down crashed WebKit's display-link refresh). Should the app not answer
 * (the page is going), the window's own destroy is the fallback.
 */
export async function destroyWindow(): Promise<void> {
  try {
    await invoke('window_destroy');
  } catch {
    await getCurrentWindow().destroy();
  }
}

/**
 * Brings window `label` of the app to the front (a window set loaded again: its window still open).
 * Never in a run whose windows take no focus (a self-test's, the dev harness's unfocused one).
 */
export async function focusWindow(label: string): Promise<void> {
  if (launch.selfTest !== null || launch.unfocused) return;
  await (await WebviewWindow.getByLabel(label))?.setFocus();
}

/** `options` for a new window, as this run makes them. */
export function newWindowOptions<T extends object>(options: T): T {
  // Tauri's drop handler takes every drop from the desktop for an event the app does not use, and keeps
  // it from the page: off, the drop reaches the content it is dropped on (examples/drop.py).
  const out = { ...withBrowserArgs(options), dragDropEnabled: false } as Record<string, unknown>;
  if (launch.browserArgs) out.additionalBrowserArgs = launch.browserArgs;
  if (launch.webviewDataDir) out.dataDirectory = launch.webviewDataDir;
  if (launch.selfTest !== null || launch.unfocused) out.focus = false;
  // Transparent and shadowless, as the app's own windows are (open_window, tauri.conf.json): the corners
  // the platform rounds (apply_rounded_corners, the page's on Linux) show, and in the system's frame on
  // Windows DWM's frame shows through the strip (its color, or Mica).
  out.transparent = true;
  out.shadow = false;
  if (systemFrame()) {
    out.decorations = true;
    // Its page in the frame from its first paint (index.html).
    const query = frameQuery();
    if (query && typeof out.url === 'string') out.url = `${out.url}${out.url.includes('?') ? '&' : '?'}${query}`;
    // macOS: a standard titled window with the system's shadow; a first click acts.
    if (systemFrameOn('macos')) Object.assign(out, { shadow: true, acceptFirstMouse: true });
    // Linux: shown by frame.rs, once tao's header bar is off.
    if (systemFrameOn('linux')) out.visible = false;
  }
  return out as T;
}
