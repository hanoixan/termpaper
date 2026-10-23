/**
 * Sound (spec 4.4): what keeps every page, canvas or line feed, silent until
 * the user unlocks it with a click that lands inside the page itself.
 */

import { BROWSER_ARGS } from '../generated/contract';

/**
 * Every window's WebView2 browser arguments, one string for every window of the process
 * (src-tauri/contract.json says why each is there; the Rust side and tauri.conf.json use the same).
 */
export { BROWSER_ARGS };

/** Every canvas and line feed frame: no autoplay until a trusted input lands in the frame. */
export const FRAME_ALLOW = "autoplay 'none'";

/** A new window's options with the shared browser arguments (the JS typings do not list the key). */
export function withBrowserArgs<T extends object>(options: T): T {
  return { ...options, additionalBrowserArgs: BROWSER_ARGS } as T;
}
