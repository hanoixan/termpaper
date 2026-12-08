/**
 * The panes' colour scheme: their background, their text and the sixteen ANSI colours, by the theme's mode
 * (theme.ts). settings.json's `colorScheme` is one scheme, used in both modes, or a pair, `{ light, dark }`,
 * each pane drawing the current mode's half. Without one, Settings' Background color and Default text color
 * are the scheme where the user has set either (one scheme, both modes, as before the theme); left at their
 * defaults, the default pair: Catppuccin Latte in the light mode, today's dark scheme in the dark.
 */
import type { ThemeMode } from './theme';

/** The sixteen ANSI colours. */
export type AnsiColor =
  | 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white'
  | 'brightBlack' | 'brightRed' | 'brightGreen' | 'brightYellow' | 'brightBlue' | 'brightMagenta' | 'brightCyan' | 'brightWhite';

/** A scheme: each colour `#rrggbb`. */
export interface ColorScheme {
  background: string;
  foreground: string;
  ansi: Readonly<Record<AnsiColor, string>>;
}

/** A scheme for each mode. */
export interface ColorSchemePair {
  light: ColorScheme;
  dark: ColorScheme;
}

/** settings.json's `colorScheme`: one scheme for both modes, or a pair. */
export type ColorSchemeSetting = ColorScheme | ColorSchemePair;

/**
 * xterm's own ANSI colours: the dark scheme's, as they were before the theme.
 * @internal Exported for its tests.
 */
export const XTERM_ANSI: Readonly<Record<AnsiColor, string>> = {
  black: '#000000',
  red: '#cd0000',
  green: '#00cd00',
  yellow: '#cdcd00',
  blue: '#0000ee',
  magenta: '#cd00cd',
  cyan: '#00cdcd',
  white: '#e5e5e5',
  brightBlack: '#808080',
  brightRed: '#ff0000',
  brightGreen: '#00ff00',
  brightYellow: '#ffff00',
  brightBlue: '#5c5cff',
  brightMagenta: '#ff00ff',
  brightCyan: '#00ffff',
  brightWhite: '#ffffff',
};

/**
 * Catppuccin Latte's terminal colours (catppuccin's own terminal ports): the light mode's default.
 * @internal Exported for its tests.
 */
export const LATTE: ColorScheme = {
  background: '#eff1f5',
  foreground: '#4c4f69',
  ansi: {
    black: '#5c5f77',
    red: '#d20f39',
    green: '#40a02b',
    yellow: '#df8e1d',
    blue: '#1e66f5',
    magenta: '#ea76cb',
    cyan: '#179299',
    white: '#acb0be',
    brightBlack: '#6c6f85',
    brightRed: '#d20f39',
    brightGreen: '#40a02b',
    brightYellow: '#df8e1d',
    brightBlue: '#1e66f5',
    brightMagenta: '#ea76cb',
    brightCyan: '#179299',
    brightWhite: '#bcc0cc',
  },
};

const HEX = /^#[0-9a-f]{6}$/i;

function hex(value: unknown): string | null {
  return typeof value === 'string' && HEX.test(value.trim()) ? value.trim().toLowerCase() : null;
}

/** One scheme as settings.json has it: its background and text colours, and any ANSI ones over `ansi`. */
function parseOne(value: unknown, ansi: Readonly<Record<AnsiColor, string>>): ColorScheme | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  const background = hex(v.background);
  const foreground = hex(v.foreground);
  if (background === null || foreground === null) return null;
  const own = v.ansi && typeof v.ansi === 'object' ? (v.ansi as Record<string, unknown>) : {};
  const colours = { ...ansi };
  for (const key of Object.keys(ansi) as AnsiColor[]) colours[key] = hex(own[key]) ?? ansi[key];
  return { background, foreground, ansi: colours };
}

/**
 * settings.json's `colorScheme`: a pair where it has `light` and `dark`, each a scheme (`background`,
 * `foreground`, `#rrggbb`, and any of the ANSI colours, the others the mode's default's); else one scheme;
 * else undefined (none: the default's).
 */
export function parseColorScheme(value: unknown): ColorSchemeSetting | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const v = value as Record<string, unknown>;
  if ('light' in v || 'dark' in v) {
    const light = parseOne(v.light, LATTE.ansi);
    const dark = parseOne(v.dark, XTERM_ANSI);
    return light && dark ? { light, dark } : undefined;
  }
  return parseOne(v, XTERM_ANSI) ?? undefined;
}

function isPair(s: ColorSchemeSetting): s is ColorSchemePair {
  return 'light' in s && 'dark' in s;
}

/** What a scheme is chosen from: settings.json's `colorScheme`, and Settings' two colours with their defaults. */
interface SchemeChoice {
  colorScheme?: ColorSchemeSetting;
  backgroundColor: string;
  defaultTextColor: string;
}

/**
 * The scheme the panes draw in `mode`: the pair's half for it; one scheme as it is; else Settings' colours
 * where either is set (not its default), in both modes; else the default pair's half (Latte, or the dark
 * scheme of Settings' default colours).
 */
export function schemeFor(choice: SchemeChoice, mode: ThemeMode, defaults: { backgroundColor: string; defaultTextColor: string }): ColorScheme {
  const set = choice.colorScheme;
  if (set) return isPair(set) ? set[mode] : set;
  const own = { background: choice.backgroundColor, foreground: choice.defaultTextColor, ansi: XTERM_ANSI };
  const changed = choice.backgroundColor.toLowerCase() !== defaults.backgroundColor.toLowerCase()
    || choice.defaultTextColor.toLowerCase() !== defaults.defaultTextColor.toLowerCase();
  return changed || mode === 'dark' ? own : LATTE;
}
