/**
 * Whether the window's chrome and background follow Settings' Theme (`ui.theme`, ui-design.ts): read in
 * Light and in Dark, the tab strip's bar, a window button's icon and the window's background each differ
 * between the two. The bar and the button need not where Settings' Window chrome color is in use (it is
 * the same whatever the mode), nor on Windows where Windows gives one title bar colour for both (the
 * accent on title bars, a contrast theme: the same `window_platform` colour in each); the background need
 * not where the panes' scheme is the same in both (a Background color of the user's own, one scheme for
 * both modes). Elsewhere the platform's colour the same in both modes is the fault itself (a Linux
 * desktop's colour given for a mode it is not in).
 */

/** What is read in one mode. */
export interface ThemeReading {
  /** The tab strip's background as drawn (`#titlebar`), else its token where it draws none (Mica). */
  bar: string | null;
  /** A window button's icon colour (`.titlebar-btn`, else the Settings button). */
  button: string | null;
  /** The window's background behind the panes (`#termpaper-root`). */
  background: string | null;
  /** The background the mode's scheme gives (settings.ts `shownBackgroundColor`). */
  scheme: string;
  /** Settings' Window chrome color colours the strip, whatever the mode. */
  chromeSet: boolean;
  /** The platform's chrome colour for the mode (`window_platform`'s `chrome.active`; null, none). */
  platform: string | null;
  /** The window is on Windows. */
  windows: boolean;
}

/** Which parts did not follow the mode, between a reading in one mode and one in the other. */
export function themeNotFollowing(a: ThemeReading, b: ThemeReading): string[] {
  const stuck: string[] = [];
  const same = (x: string | null, y: string | null) => x === null || y === null || x === y;
  const windowsOneColour = a.windows && b.windows && a.platform !== null && a.platform === b.platform;
  if (!a.chromeSet && !b.chromeSet && !windowsOneColour) {
    if (same(a.bar, b.bar)) stuck.push('bar');
    if (same(a.button, b.button)) stuck.push('button');
  }
  if (a.scheme.toLowerCase() !== b.scheme.toLowerCase() && same(a.background, b.background)) stuck.push('background');
  return stuck;
}
