/**
 * Themes (experimental flag `themes`): a theme is the look settings saved by name, `themes/<name>.json` in
 * the config folder: colors, font, cursor, padding, background, tab look and window opacity. Applied in
 * Settings, it sets those settings and leaves the others; chosen for a pane, its pane-level part (colors,
 * font, cursor, padding) draws that pane, over the window's settings.
 */
import { parseSettings, type Settings } from '../settings';

/** The settings a theme holds. */
export const LOOK_KEYS = [
  'theme', 'colorScheme', 'backgroundColor', 'defaultTextColor',
  'overrideTemperature', 'overrideSaturation', 'overrideBrightnessLevel', 'overrideContrast',
  'fontFamily', 'fontSize', 'terminalPadding', 'focusedCursor', 'unfocusedCursor',
  'windowOpacity', 'windowChromeColor',
  'backgroundType', 'backgroundImagePath', 'backgroundImageOpacity', 'backgroundPageUrl', 'backgroundScreenSpace',
  'tabTitleSizePt', 'tabWidth', 'tabMargin', 'tabPadding', 'tabCornerRadius',
  'focusOutlineStyle', 'focusOutlineColor', 'focusOutlineCustomColor',
] as const satisfies readonly (keyof Settings)[];

/** The part of a theme a single pane takes: what its terminal draws with. */
const PANE_KEYS = [
  'colorScheme', 'backgroundColor', 'defaultTextColor',
  'overrideTemperature', 'overrideSaturation', 'overrideBrightnessLevel', 'overrideContrast',
  'fontFamily', 'fontSize', 'terminalPadding', 'focusedCursor', 'unfocusedCursor',
] as const satisfies readonly (keyof Settings)[];

export type Theme = Partial<Pick<Settings, (typeof LOOK_KEYS)[number]>>;

/** The look of `settings`, as a theme saves it. */
export function lookOf(settings: Settings): Theme {
  const out: Record<string, unknown> = {};
  for (const key of LOOK_KEYS) if (settings[key] !== undefined) out[key] = settings[key];
  return out as Theme;
}

/** A theme file's text: its look keys, as settings.json would read them; others ignored, none for bad JSON. */
export function parseTheme(text: string): Theme | null {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return null; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const given = raw as Record<string, unknown>;
  // Read as settings.json is (each value checked against its default), then only what the file gave kept.
  const read = parseSettings(JSON.stringify(given));
  const out: Record<string, unknown> = {};
  // A value of the wrong type is one settings.json would not take (read as the default): left out.
  for (const key of LOOK_KEYS) if (key in given && read[key] !== undefined && typeof read[key] === typeof given[key]) out[key] = read[key];
  return out as Theme;
}

/** `settings` with `theme` over them: all of it, or only its pane part. */
export function withTheme(settings: Settings, theme: Theme, paneOnly = false): Settings {
  const keys: readonly string[] = paneOnly ? PANE_KEYS : LOOK_KEYS;
  const out = { ...settings } as Record<string, unknown>;
  for (const [key, value] of Object.entries(theme)) if (keys.includes(key)) out[key] = value;
  return out as unknown as Settings;
}

/** A theme's file name, from what the user typed: the characters a config path takes, else `-`. */
export function themeFileName(name: string): string | null {
  const cleaned = name.trim().replace(/[^A-Za-z0-9 ._-]/g, '-').replace(/^[.\s]+/, '').replace(/\s+$/, '').slice(0, 64);
  return cleaned || null;
}
