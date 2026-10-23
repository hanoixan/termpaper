import { invoke } from './invoke';
import type { ITheme } from '@xterm/xterm';
import { stableStringify } from './layout';
import { type CaptureMethod, parseCaptureMethod } from './freeze/policy';
import { log, warnWith } from './log';

export interface Settings {
  /** Each new window starts with its audio muted (spec 4.4). */
  windowAudioStartsMuted: boolean;
  /** Reopen the last windows, tabs and panes (with their scrollback) on start. */
  restoreSession: boolean;
  windowOpacity: number;
  backgroundColor: string;
  backgroundImagePath: string;
  backgroundImageOpacity: number;
  defaultTextColor: string;
  overrideTemperature: number;
  overrideSaturation: number;
  overrideBrightness: number;
  showTabActivity: boolean;
  spawnBehavior: string;
  terminalPadding: number;
  fontFamily: string;
  fontSize: number;
  equalizePanes: boolean;
  /** Height in px of the bar at the top of each pane; 1 is a bare line. */
  paneHeaderHeight: number;
  /** Show the pane bar only while the mouse is over the pane. */
  paneHeaderHoverOnly: boolean;
  /** Smallest width the focused pane is shown at, in percent of the tab; 0 is off. */
  focusMinWidth: number;
  /** Smallest height the focused pane is shown at, in percent of the tab; 0 is off. */
  focusMinHeight: number;
  /** Rows in the live strip shown while a pane is scrolled back; 0 is off. */
  miniSplitRows: number;
  /** Show content from programs without asking (RFC 6.7). Off by default: each pane's consent bar asks first (RFC 11). */
  alwaysAllowContent: boolean;
  /** How ended line feed content is frozen to a still: page render (default) or screen capture (spec 2.6). */
  frozenContentCapture: CaptureMethod;
}

const DEFAULTS: Settings = {
  windowAudioStartsMuted: true,
  restoreSession: true,
  windowOpacity: 100,
  backgroundColor: '#1e1e2e',
  backgroundImagePath: '',
  backgroundImageOpacity: 100,
  defaultTextColor: '#ffffff',
  overrideTemperature: 0,
  overrideSaturation: 0,
  overrideBrightness: 0,
  showTabActivity: true,
  spawnBehavior: 'newWindow',
  terminalPadding: 8,
  fontFamily: 'Cascadia Code',
  fontSize: 14,
  equalizePanes: false,
  paneHeaderHeight: 18,
  paneHeaderHoverOnly: false,
  focusMinWidth: 0,
  focusMinHeight: 0,
  miniSplitRows: 6,
  alwaysAllowContent: false,
  frozenContentCapture: 'page',
};

let current: Settings = { ...DEFAULTS };

/**
 * Settings from a file's text: known keys over the defaults. Throws if it isn't a JSON object.
 * @internal Exported for its tests.
 */
export function parseSettings(raw: string): Settings {
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('settings.json is not an object');
  const merged: Settings = { ...DEFAULTS };
  const take = <K extends keyof Settings>(key: K, value: unknown) => {
    // Of the default's type: what the setting is.
    if (typeof value === typeof DEFAULTS[key]) merged[key] = value as Settings[K];
  };
  for (const key of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    if (key in parsed) take(key, (parsed as Record<string, unknown>)[key]);
  }
  merged.frozenContentCapture = parseCaptureMethod(merged.frozenContentCapture);
  return merged;
}

/**
 * True while settings.json could not be read: the window runs on the defaults, and saves nothing, so the
 * user's file is never replaced by them. A later successful read (it changed on disk) ends it.
 */
let unread = false;

export async function loadSettings(): Promise<Settings> {
  try {
    current = parseSettings(await invoke<string>('read_settings'));
    unread = false;
  } catch (e) {
    current = { ...DEFAULTS };
    unread = true;
    log.warn('settings', 'Could not read settings.json; the defaults are in use, and changes are not saved until it can be read:', e);
  }
  return current;
}

/** The text of the last settings.json that did not parse, so it is logged once. */
let lastUnparsed: string | null = null;

/**
 * Re-read settings.json after it changed on disk (edited by hand, or saved by
 * another window) and apply it if it differs. A file that doesn't parse is
 * ignored, so a half-typed edit never resets anything (logged once for each such text).
 */
export async function reloadSettings(): Promise<void> {
  const raw = await invoke<string>('read_settings');
  let next: Settings;
  try {
    next = parseSettings(raw);
  } catch (e) {
    if (raw !== lastUnparsed) log.warn('settings', 'settings.json does not parse; the settings in use are kept:', e);
    lastUnparsed = raw;
    return;
  }
  lastUnparsed = null;
  unread = false;
  if (stableStringify(next) === stableStringify(current)) return;
  current = next;
  applyAll();
}

/** The save being written: writes are async in Rust, so each waits for the one before, and the file ends with the latest. */
let saving: Promise<void> = Promise.resolve();

/** @internal Exported for its tests. */
export function saveSettings(): Promise<void> {
  if (unread) return Promise.resolve();
  const next = saving.then(() => invoke<void>('write_settings', { data: stableStringify(current) }));
  saving = next.catch((e) => log.warn('settings', 'Could not save the settings:', e));
  return next;
}

export function getSettings(): Settings {
  return current;
}

export function updateSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  current[key] = value;
  saveSettings().catch(() => {}); // logged by saveSettings
  applyAll();
}

let onSettingsChanged: ((settings: Settings) => void) | null = null;

export function setOnSettingsChanged(cb: (settings: Settings) => void): void {
  onSettingsChanged = cb;
}

function applyAll(): void {
  applyWindowOpacity();
  applyBackgroundColor();
  applyBackgroundImage();
  if (onSettingsChanged) onSettingsChanged(current);
}

function applyBackgroundColor(): void {
  const bg = current.backgroundColor;
  const root = document.getElementById('termpaper-root');
  if (root) root.style.backgroundColor = bg;
  for (const leaf of document.querySelectorAll<HTMLElement>('.split-view-leaf')) {
    leaf.style.backgroundColor = bg;
  }
}

function applyWindowOpacity(): void {
  invoke('set_window_opacity', { opacity: current.windowOpacity / 100 }).catch(warnWith('settings', 'set_window_opacity failed:'));
}

export function applyInitial(): void {
  applyAll();
}

// ---------------------------------------------------------------------------
// Theme computation
// ---------------------------------------------------------------------------

/** The theme's sixteen ANSI colours. */
type AnsiColor =
  | 'black' | 'red' | 'green' | 'yellow' | 'blue' | 'magenta' | 'cyan' | 'white'
  | 'brightBlack' | 'brightRed' | 'brightGreen' | 'brightYellow' | 'brightBlue' | 'brightMagenta' | 'brightCyan' | 'brightWhite';

const ANSI_BASE: Record<AnsiColor, string> = {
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

export function computeTerminalTheme(): ITheme {
  const temp = current.overrideTemperature;
  const sat = current.overrideSaturation;
  const bright = current.overrideBrightness;

  const fg = applyColorOverrides(current.defaultTextColor, temp, sat, bright);
  const theme: ITheme = {
    background: current.backgroundColor,
    foreground: fg,
    cursor: fg,
  };

  for (const key of Object.keys(ANSI_BASE) as AnsiColor[]) {
    theme[key] = applyColorOverrides(ANSI_BASE[key], temp, sat, bright);
  }

  return theme;
}

// ---------------------------------------------------------------------------
// Background image
// ---------------------------------------------------------------------------

let cachedImageDataUrl = '';
let loadedImagePath = '';

function applyBackgroundImage(): void {
  if (current.backgroundImagePath) {
    if (loadedImagePath !== current.backgroundImagePath) {
      loadedImagePath = current.backgroundImagePath;
      invoke<string>('read_image_base64', { path: current.backgroundImagePath })
        .then((dataUrl) => {
          cachedImageDataUrl = dataUrl;
          applyViewportBackgrounds();
        })
        .catch((e) => {
          log.warn('settings', 'Could not read the background image:', e);
          loadedImagePath = '';
          cachedImageDataUrl = '';
          applyViewportBackgrounds();
        });
    } else {
      applyViewportBackgrounds();
    }
  } else {
    loadedImagePath = '';
    cachedImageDataUrl = '';
    applyViewportBackgrounds();
  }
}

/**
 * Sets the background image directly on every .xterm-viewport element.
 * The viewport sits behind .xterm-screen in the DOM, so the image shows
 * behind terminal text without requiring any transparency hacks.
 */
export function applyViewportBackgrounds(): void {
  const viewports = document.querySelectorAll<HTMLElement>('.xterm-viewport');
  for (const vp of viewports) {
    if (cachedImageDataUrl) {
      // Layer: semi-transparent backgroundColor on top of image controls effective opacity
      const [r, g, b] = hexToRgb(current.backgroundColor);
      const overlayAlpha = 1 - current.backgroundImageOpacity / 100;
      vp.style.backgroundImage = `linear-gradient(rgba(${r},${g},${b},${overlayAlpha}), rgba(${r},${g},${b},${overlayAlpha})), url(${cachedImageDataUrl})`;
      vp.style.backgroundSize = 'cover';
      vp.style.backgroundPosition = 'center';
      vp.style.backgroundRepeat = 'no-repeat';
      vp.style.backgroundAttachment = 'fixed';
    } else {
      vp.style.backgroundImage = '';
      vp.style.backgroundSize = '';
      vp.style.backgroundPosition = '';
      vp.style.backgroundRepeat = '';
      vp.style.backgroundAttachment = '';
    }
  }
}

// ---------------------------------------------------------------------------
// HSV utilities
// ---------------------------------------------------------------------------

function hexToRgb(hex: string): [number, number, number] {
  hex = hex.replace('#', '');
  return [
    parseInt(hex.slice(0, 2), 16),
    parseInt(hex.slice(2, 4), 16),
    parseInt(hex.slice(4, 6), 16),
  ];
}

function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  let h = 0;
  const s = max === 0 ? 0 : d / max;
  const v = max;

  if (d !== 0) {
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  return [h, s, v];
}

function hsvToRgb(h: number, s: number, v: number): [number, number, number] {
  let r = 0, g = 0, b = 0;
  const i = Math.floor(h * 6);
  const f = h * 6 - i;
  const p = v * (1 - s);
  const q = v * (1 - f * s);
  const t = v * (1 - (1 - f) * s);
  switch (i % 6) {
    case 0: r = v; g = t; b = p; break;
    case 1: r = q; g = v; b = p; break;
    case 2: r = p; g = v; b = t; break;
    case 3: r = p; g = q; b = v; break;
    case 4: r = t; g = p; b = v; break;
    case 5: r = v; g = p; b = q; break;
  }
  return [Math.round(r * 255), Math.round(g * 255), Math.round(b * 255)];
}

function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map(c => c.toString(16).padStart(2, '0')).join('');
}

function applyColorOverrides(hex: string, temp: number, sat: number, bright: number): string {
  const [r, g, b] = hexToRgb(hex);
  let [h, s, v] = rgbToHsv(r, g, b);

  // Temperature: shift hue by temp * 30 degrees (temp is -1 to +1)
  h = (h + temp * (30 / 360) + 1) % 1;

  // Saturation: lerp S toward 1.0
  s = s + (1 - s) * (sat / 100);

  // Brightness: lerp V toward 1.0
  v = v + (1 - v) * (bright / 100);

  const [nr, ng, nb] = hsvToRgb(h, s, v);
  return rgbToHex(nr, ng, nb);
}
