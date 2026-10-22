/**
 * The options every window the frontend opens is built with (a new window, a
 * torn-off tab's, a restored or preset one): the shared browser arguments,
 * and, in a run with a profile of its own, its WebView2 folder. In a
 * self-test run every such window opens unfocused, so the run never takes the
 * focus from the user's own work (src-tauri/src/self_test.rs).
 */
import { withBrowserArgs } from './audio/policy';

export interface WindowLaunch {
  /** The self-test suite being run, if any. */
  selfTest: string | null;
  /** The profile's WebView2 folder; null for WebView2's default. */
  webviewDataDir: string | null;
}

let launch: WindowLaunch = { selfTest: null, webviewDataDir: null };

/** Called once at start, with what get_launch_args said. */
export function configureWindows(next: WindowLaunch): void {
  launch = { selfTest: next.selfTest ?? null, webviewDataDir: next.webviewDataDir ?? null };
}

/** Whether this is a self-test run (its windows never take the focus). */
export function isSelfTestRun(): boolean {
  return launch.selfTest !== null;
}

/** `options` for a new window, as this run makes them. */
export function newWindowOptions<T extends object>(options: T): T {
  // Tauri's drop handler takes every drop from the desktop for an event the app does not use, and keeps
  // it from the page: off, the drop reaches the content it is dropped on (drop_demo, imgdrop).
  const out = { ...withBrowserArgs(options), dragDropEnabled: false } as Record<string, unknown>;
  if (launch.webviewDataDir) out.dataDirectory = launch.webviewDataDir;
  if (launch.selfTest !== null) out.focus = false;
  return out as T;
}
