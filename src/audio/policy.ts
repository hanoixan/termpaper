/**
 * Sound (spec 4.4): what keeps every page, canvas or line feed, silent until
 * the user unlocks it with a click that lands inside the page itself.
 */

/**
 * Every window's WebView2 browser arguments. Setting them replaces wry's
 * defaults, so those are repeated; WebView2 needs every window of one process
 * to use the same string. src-tauri/src/audio.rs and tauri.conf.json repeat
 * it, and tests/audio/policy.test.ts keeps all three equal. The background
 * flags keep a hidden or minimized window parsing at full speed (output is
 * paced by what the pane has parsed, see output-flow.ts).
 */
export const BROWSER_ARGS =
  '--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --enable-features=IsolateSandboxedIframes --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=document-user-activation-required';

/** Every canvas and line feed frame: no autoplay until a trusted input lands in the frame. */
export const FRAME_ALLOW = "autoplay 'none'";

/** A new window's options with the shared browser arguments (the JS typings do not list the key). */
export function withBrowserArgs<T extends object>(options: T): T {
  return { ...options, additionalBrowserArgs: BROWSER_ARGS } as T;
}
