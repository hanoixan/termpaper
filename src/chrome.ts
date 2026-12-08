/**
 * The window's chrome, its title bar and tab strip, in the platform's colour, and the window's corners as
 * the platform rounds them (src-tauri/src/chrome.rs).
 *
 * The colour is Settings' Window chrome color, or while that is not set the platform's own: Windows'
 * title bar colour for its theme and accent, macOS's window background, the GTK theme's header bar or
 * KDE's Header colour (`window_platform`, then each change the platform makes, `platform-chrome`), an
 * inactive window's where the platform has one of its own (Windows' accent, KDE's Inactive group). It
 * colours the title bar row, and the pane bars as its tabs are coloured (the focused pane's bar in the
 * active tab's colour, which it joins under the strip; pane-header.css): the dividers and the Settings
 * panel keep Termpaper's palette. The tabs, their hover and the active tab are worked out from it, and the text and icons on it
 * take a colour that reads on each (WCAG's contrast ratio, `MIN_TEXT_CONTRAST`), as the `--tp-chrome-*`
 * tokens (src/styles/tokens.css).
 *
 * Under Settings' Theme Light or Dark the platform's colour is its colour for that mode where it has one
 * (Windows' and macOS's, the window being given the mode: src-tauri/src/theme.rs), else the palette's bar
 * colour (`PALETTE_BAR`); the mode comes with the colours (`setPlatformChrome`, src/theme.ts). Settings'
 * Window chrome color is used whatever the mode.
 *
 * The corners: Windows 11 and macOS round the window themselves. On Linux the page rounds itself by the
 * desktop's radius (`windowRadius` from window_platform), and is square while the window is maximized.
 */
import type { Settings } from './settings';
import { systemFrame } from './frame';
import { setThemeMode, themeModeOf, type ThemeMode } from './theme';

type Rgb = [number, number, number];

/**
 * The least contrast ratio of text on the chrome: WCAG 2's for normal text (1.4.3, level AA).
 * @internal Exported for its tests.
 */
export const MIN_TEXT_CONTRAST = 4.5;
/** The least of a focus ring and the activity glyph: WCAG 2's for what is not text (1.4.11). */
const MIN_MARK_CONTRAST = 3;
/**
 * How far an inactive window's text and icons move toward the bar: about Windows 11's dimming of an
 * inactive caption's text (white to a mid grey on its dark title bar).
 */
const INACTIVE_DIM = 0.5;

/** The platform's chrome colour until window_platform says (and where it cannot): Windows 11's dark title bar. */
const FALLBACK = '#202020';
/**
 * Each palette's bar colour (tokens.css's mantle, Mocha's and Latte's): the chrome's where the platform has
 * none for the mode Settings' Theme forces (a Linux desktop in the other mode).
 * @internal Exported for its tests.
 */
export const PALETTE_BAR: Readonly<Record<ThemeMode, string>> = { dark: '#181825', light: '#e6e9ef' };

const WHITE: Rgb = [255, 255, 255];
const BLACK: Rgb = [0, 0, 0];
/** The activity glyph's yellow and red (activity-glyph.ts): ANSI's, as the default theme has them. */
const ANSI_YELLOW: Rgb = [0xcd, 0xcd, 0x00];
const ANSI_RED: Rgb = [0xcd, 0x00, 0x00];

/**
 * `#rrggbb` as numbers, or null. Six digits only: a colour picker shows no other.
 */
export function parseHex(value: string): Rgb | null {
  const m = /^#([0-9a-f]{6})$/i.exec(value.trim());
  if (!m) return null;
  return [0, 2, 4].map((i) => parseInt(m[1]!.slice(i, i + 2), 16)) as Rgb;
}

function toHex(rgb: Rgb): string {
  return `#${rgb.map((c) => Math.round(c).toString(16).padStart(2, '0')).join('')}`;
}

/** `a` moved `t` of the way to `b`. */
function mix(a: Rgb, b: Rgb, t: number): Rgb {
  return a.map((c, i) => Math.round(c + (b[i]! - c) * t)) as Rgb;
}

/** WCAG 2's relative luminance. */
function luminance(rgb: Rgb): number {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as Rgb;
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * WCAG 2's contrast ratio of two colours, 1 to 21.
 * @internal Exported for its tests.
 */
export function contrast(a: Rgb, b: Rgb): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * The colour nearest `from` on its way to `to` that has `min` contrast with every one of `on`; `to` where
 * none does.
 */
function reading(from: Rgb, to: Rgb, min: number, on: Rgb[]): Rgb {
  const reads = (c: Rgb) => on.every((bg) => contrast(c, bg) >= min);
  if (reads(from)) return from;
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 16; i++) {
    const t = (lo + hi) / 2;
    if (reads(mix(from, to, t))) hi = t;
    else lo = t;
  }
  return mix(from, to, hi);
}

/**
 * `bar` moved `amount` toward `toward`, else, where text in `strong` would not read on that, the other way
 * (black's way for white's, white's for black's), else `bar` itself.
 */
function shade(bar: Rgb, toward: Rgb, amount: number, strong: Rgb): Rgb {
  const other = toward === WHITE ? BLACK : WHITE;
  for (const c of [mix(bar, toward, amount), mix(bar, other, amount)]) {
    if (contrast(c, strong) >= MIN_TEXT_CONTRAST) return c;
  }
  return bar;
}

/** The chrome's colours, each `#rrggbb`. */
export interface ChromePalette {
  /** The title bar row. */
  bar: string;
  /** A tab, and the active tab, and a tab under the mouse. */
  tab: string;
  tabActive: string;
  tabHover: string;
  /** A button under the mouse (new tab, new window, settings, the window buttons). */
  buttonHover: string;
  /** The active tab's text, and a hovered button's icon. */
  text: string;
  /** A tab's text, and the buttons' icons. */
  textDim: string;
  /** A tab's text under the mouse. */
  textHover: string;
  /** The ring of a tab or button with the keyboard (tab focus mode). */
  focus: string;
  /** A tab's activity glyph in yellow and in red (activity-glyph.ts; in the text colour it is `text`). */
  activityYellow: string;
  activityRed: string;
}

/**
 * The chrome's colours for a title bar of `colour` (`#rrggbb`; an unreadable one, the fallback's). Text is
 * white where white reads on the bar, as on Windows' dark and accent title bars, else black; a tab is
 * a little darker than the bar, the active tab lighter (the other way where the text would not read on
 * it), and every text and icon colour has MIN_TEXT_CONTRAST on what it is drawn on.
 *
 * For an inactive window (`active` false) the text and icons are dimmed, as the platforms dim an inactive
 * title bar's title and buttons (Windows' inactive caption text, GTK's backdrop state, KDE's inactive
 * title colour): moved INACTIVE_DIM of the way to the bar, but no further than MIN_TEXT_CONTRAST for the
 * active and hovered tab's title, and MIN_MARK_CONTRAST for the icons and the other tabs' titles. The
 * bar is the platform's inactive colour already (often its active one: Windows' without the accent on
 * title bars, GTK's), so the dimmed text is what shows the window is not the active one.
 * @internal Exported for its tests.
 */
export function chromePalette(colour: string, active = true): ChromePalette {
  const bar = parseHex(colour) ?? parseHex(FALLBACK)!;
  const strong = contrast(WHITE, bar) >= MIN_TEXT_CONTRAST ? WHITE : BLACK;
  const dark = strong === WHITE;
  const tab = shade(bar, BLACK, dark ? 0.25 : 0.05, strong);
  const tabActive = shade(bar, WHITE, dark ? 0.08 : 0.6, strong);
  const tabHover = mix(tab, tabActive, 0.6);
  const buttonHover = shade(bar, strong, 0.12, strong);
  const text = reading(mix(strong, bar, 0.1), strong, MIN_TEXT_CONTRAST, [tabActive, tabHover, buttonHover, bar]);
  // As far toward the bar as it reads on the bar and on a tab.
  const textDim = reading(bar, strong, MIN_TEXT_CONTRAST, [bar, tab]);
  const textHover = reading(mix(textDim, text, 0.5), strong, MIN_TEXT_CONTRAST, [tabHover]);
  const focus = reading(bar, strong, MIN_MARK_CONTRAST, [bar, tab, tabActive]);
  // The glyph's yellow and red, as near ANSI's as reads on a tab and on the active tab.
  const activityYellow = reading(ANSI_YELLOW, strong, MIN_MARK_CONTRAST, [tab, tabActive]);
  const activityRed = reading(ANSI_RED, strong, MIN_MARK_CONTRAST, [tab, tabActive]);
  // An inactive window's text and icons, dimmed toward the bar: a tab's title still at MIN_TEXT_CONTRAST,
  // the icons (and the other tabs' titles, which share their colour) at MIN_MARK_CONTRAST.
  const dim = (c: Rgb, least: number, on: Rgb[]) => (active ? c : reading(mix(c, bar, INACTIVE_DIM), c, least, on));
  return {
    bar: toHex(bar), tab: toHex(tab), tabActive: toHex(tabActive), tabHover: toHex(tabHover), buttonHover: toHex(buttonHover),
    text: toHex(dim(text, MIN_TEXT_CONTRAST, [tabActive, tabHover, buttonHover, bar])), textDim: toHex(dim(textDim, MIN_MARK_CONTRAST, [bar, tab])),
    textHover: toHex(dim(textHover, MIN_TEXT_CONTRAST, [tabHover])), focus: toHex(focus),
    activityYellow: toHex(activityYellow), activityRed: toHex(activityRed),
  };
}

/** The platform's chrome colours: an active window's title bar, and an inactive one's. */
export interface PlatformChrome {
  active: string;
  inactive: string;
}

/** The platform's chrome colours (window_platform, then `platform-chrome`). */
let platform: PlatformChrome = { active: FALLBACK, inactive: FALLBACK };
/**
 * The platform's colours while the snapshots pin theirs (`pinPlatformChrome`): the platform's changes go
 * here meanwhile, and are in use again once the pin is off. Null while nothing is pinned.
 */
let held: PlatformChrome | null = null;
/** The window is the active one (it has the focus): its chrome is in the active colour. */
let windowActive = true;

/** `colour` lower case where it is `#rrggbb`, else null. */
function hexOrNull(colour: unknown): string | null {
  return typeof colour === 'string' && parseHex(colour) ? colour.trim().toLowerCase() : null;
}

/**
 * Take the platform's chrome colours and the theme's mode, `{ active, inactive, theme }` (an inactive one
 * missing, the active one's). The mode, "light" or "dark", is the window's from now (theme.ts
 * `setThemeMode`). A colour that is not `#rrggbb` is not taken, but with a mode, a null one is the
 * platform having none for the mode: the palette's bar then (`PALETTE_BAR`). While the colour is pinned
 * it waits for the pin to come off.
 */
export function setPlatformChrome(colours: unknown): void {
  if (!colours || typeof colours !== 'object') return;
  const { active, inactive, theme } = colours as Record<string, unknown>;
  const mode = themeModeOf(theme);
  if (mode !== null) setThemeMode(mode);
  const a = hexOrNull(active) ?? (mode !== null && active == null ? PALETTE_BAR[mode] : null);
  if (a === null) return;
  const taken = { active: a, inactive: hexOrNull(inactive) ?? a };
  if (held !== null) held = taken;
  else platform = taken;
}

export function platformChrome(): PlatformChrome {
  return { ...platform };
}

/**
 * Hold the platform's colour at `colour`, active and inactive alike, whatever the platform says until the
 * pin comes off (null: the platform's colours again). For the snapshots, whose shots it must not change.
 */
export function pinPlatformChrome(colour: string | null): void {
  if (colour === null) {
    if (held !== null) platform = held;
    held = null;
    return;
  }
  held ??= platform;
  platform = { active: colour, inactive: colour };
}

/** Say whether the window is the active one (its focus): its chrome takes the platform's colour for it. */
export function setWindowActive(on: boolean): void {
  windowActive = on;
}

/** Whether the window is taken as the active one (`setWindowActive`). */
export function windowActiveNow(): boolean {
  return windowActive;
}

/**
 * The chrome's colour: the setting's, else the platform's for the window active or not. In the system's
 * frame (frame.ts) always the platform's: the strip is the system's title bar's colour, as its frame is.
 * @internal Exported for its tests.
 */
export function chromeColour(settings: Pick<Settings, 'windowChromeColor'>): string {
  const set = settings.windowChromeColor;
  if (set !== undefined && parseHex(set) && !systemFrame()) return set;
  return windowActive ? platform.active : platform.inactive;
}

/** The palette in use (`applyChrome`): the tabs' activity glyphs are drawn in its colours (`chromeGlyphColours`). */
let current: ChromePalette = chromePalette(FALLBACK);

/** The tokens the palette sets, by its colours. */
const TOKENS: Record<keyof ChromePalette, string> = {
  bar: '--tp-chrome-bar', tab: '--tp-chrome-tab', tabActive: '--tp-chrome-tab-active', tabHover: '--tp-chrome-tab-hover',
  buttonHover: '--tp-chrome-button-hover', text: '--tp-chrome-text', textDim: '--tp-chrome-text-dim',
  textHover: '--tp-chrome-text-hover', focus: '--tp-chrome-focus', activityYellow: '--tp-chrome-activity-yellow',
  activityRed: '--tp-chrome-activity-red',
};

/** Colour the chrome as `settings` have it: the `--tp-chrome-*` tokens, on the document's root. */
export function applyChrome(settings: Pick<Settings, 'windowChromeColor'>, root: HTMLElement = document.documentElement): void {
  current = chromePalette(chromeColour(settings), windowActive);
  for (const [key, token] of Object.entries(TOKENS) as [keyof ChromePalette, string][]) root.style.setProperty(token, current[key]);
}

/**
 * The activity glyph's colours on the tabs (activity-glyph.ts): the tabs' dim text colour where the screen
 * has no text, their text colour, yellow and red.
 */
export function chromeGlyphColours(): { none: string; other: string; yellow: string; red: string } {
  return { none: current.textDim, other: current.text, yellow: current.activityYellow, red: current.activityRed };
}

/** The desktop's corner radius, which the page rounds the window by (Linux; 0 elsewhere), in CSS px. */
let radius = 0;
/** The window is maximized: square. */
let square = false;

/** Take the radius window_platform gives (absent, or not a length: none). */
export function setWindowRadius(px: unknown): void {
  radius = typeof px === 'number' && Number.isFinite(px) && px > 0 ? px : 0;
  showCorners();
}

/** Whether the page rounds the window's corners at all: then its maximized state matters. */
export function roundsCorners(): boolean {
  return radius > 0;
}

/** Say whether the window is maximized; true if that changed its corners. */
export function setWindowSquare(on: boolean): boolean {
  if (on === square || radius === 0) {
    square = on;
    return false;
  }
  square = on;
  showCorners();
  return true;
}

/** The corners' radius now: 0 while square. */
export function windowRadiusNow(): number {
  return square ? 0 : radius;
}

/** The radius as `--tp-window-radius`, and `tp-rounded` on the root while there is one (base.css). */
function showCorners(): void {
  const root = document.documentElement;
  root.style.setProperty('--tp-window-radius', `${windowRadiusNow()}px`);
  root.classList.toggle('tp-rounded', windowRadiusNow() > 0);
}
