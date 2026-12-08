/**
 * Settings' Theme: System (the default), Light or Dark, and the mode the window is drawn in, light or dark.
 *
 * The app resolves the mode (src-tauri/src/theme.rs): Light and Dark as set, System the platform's own
 * (Windows' app mode, macOS's appearance, the freedesktop colour scheme), never the webview's
 * `prefers-color-scheme`. It comes with the platform's chrome colours (`window_platform`, then each
 * `platform-chrome`: chrome.ts `setPlatformChrome`), and is put on the document's root as
 * `data-theme="light|dark"`, which picks the palette of tokens.css (Catppuccin Latte or Mocha). The panes
 * take the colour scheme of the mode (settings.ts `terminalScheme`), and the content frames are told it
 * through `color-scheme` (`frameColorScheme`), so a page that follows `prefers-color-scheme` matches.
 */

/** Settings' Theme. */
export type ThemeSetting = 'system' | 'light' | 'dark';
/** What the window is drawn in. */
export type ThemeMode = 'light' | 'dark';

export const THEME_SETTINGS: readonly { value: ThemeSetting; label: string }[] = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
];

/** `value` as a setting: System where it is none of them. */
export function themeSettingOf(value: unknown): ThemeSetting {
  return value === 'light' || value === 'dark' ? value : 'system';
}

/** `value` as a mode, or null where it is not one. */
export function themeModeOf(value: unknown): ThemeMode | null {
  return value === 'light' || value === 'dark' ? value : null;
}

/** Dark until the app says (its default where the platform does not say either). */
let mode: ThemeMode = 'dark';
const listeners = new Set<(mode: ThemeMode) => void>();

export function themeMode(): ThemeMode {
  return mode;
}

/** Calls `listener` with each new mode; a stop function. */
export function onThemeMode(listener: (mode: ThemeMode) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Take the mode the app says (`light` or `dark`; anything else is not taken) and draw the window in it:
 * `data-theme` on the root, the content frames' `color-scheme`. True if it changed, and then the
 * listeners hear it.
 */
export function setThemeMode(value: unknown, root: HTMLElement = document.documentElement): boolean {
  const next = themeModeOf(value);
  if (next === null) return false;
  showMode(next, root);
  if (next === mode) return false;
  mode = next;
  for (const frame of root.ownerDocument.querySelectorAll<HTMLIFrameElement>('iframe[data-tp-color-scheme]')) frameColorScheme(frame);
  for (const listener of listeners) listener(mode);
  return true;
}

/** The mode on the root, for tokens.css. */
function showMode(m: ThemeMode, root: HTMLElement): void {
  if (root.dataset.theme !== m) root.dataset.theme = m;
}

/**
 * A content frame (line feed content, a canvas page) in the mode: its `color-scheme`, which its page's
 * `prefers-color-scheme` follows, kept as the mode changes. Its document says `color-scheme: light dark`
 * (`FRAME_COLOR_SCHEME_META`), so it is drawn in the scheme it is given: a frame whose document's scheme
 * is not its own gets an opaque backdrop in Chromium, and these are see-through.
 */
export function frameColorScheme(frame: HTMLIFrameElement): void {
  frame.dataset.tpColorScheme = '';
  frame.style.colorScheme = mode;
}

/** The meta that lets a frame's document take the scheme its frame has (`frameColorScheme`). */
export const FRAME_COLOR_SCHEME_META = '<meta name="color-scheme" content="light dark">';

/** The root shows the dark mode before the app says (the page's first paint). */
export function showInitialMode(root: HTMLElement = document.documentElement): void {
  showMode(mode, root);
}

/**
 * The text and background tokens of tokens.css that are drawn one on the other: each text colour on each
 * surface it is drawn on (the Settings panel, dialogs, menus, the launch window, the tabs' tooltips), as
 * the stylesheets have them. Every pair reads at MIN_TEXT_CONTRAST in both palettes (tests/theme.test.ts;
 * the ui-design harness check measures them in the running window, ui.theme). Translucent tokens, drawn
 * over a page, are not among them.
 */
export const TEXT_PAIRS: readonly (readonly [text: string, background: string])[] = [
  ...['base', 'mantle', 'crust', 'surface0', 'surface1', 'row-hover'].map((bg) => ['text', bg] as const),
  ...['base', 'mantle', 'surface0', 'row-hover'].map((bg) => ['subtext0', bg] as const),
  ...['base', 'mantle'].map((bg) => ['subtext1', bg] as const),
  ...['base', 'mantle', 'crust', 'surface0', 'row-hover'].map((bg) => ['overlay0', bg] as const),
  ...['base', 'mantle', 'surface0', 'row-hover'].map((bg) => ['blue', bg] as const),
  ...['base', 'mantle', 'surface0', 'surface1'].map((bg) => ['red', bg] as const),
  ['on-close-red', 'close-red'],
];
