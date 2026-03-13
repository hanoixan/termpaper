import { invoke } from '@tauri-apps/api/core';
import type { ITheme } from '@xterm/xterm';

export interface Settings {
  retainWindowPositions: boolean;
  windowOpacity: number;
  backgroundColor: string;
  backgroundImagePath: string;
  backgroundImageOpacity: number;
  defaultTextColor: string;
  overrideTemperature: number;
  overrideSaturation: number;
  overrideBrightness: number;
}

const DEFAULTS: Settings = {
  retainWindowPositions: false,
  windowOpacity: 100,
  backgroundColor: '#1e1e2e',
  backgroundImagePath: '',
  backgroundImageOpacity: 100,
  defaultTextColor: '#ffffff',
  overrideTemperature: 0,
  overrideSaturation: 0,
  overrideBrightness: 0,
};

let current: Settings = { ...DEFAULTS };

export async function loadSettings(): Promise<Settings> {
  try {
    const raw = await invoke<string>('read_settings');
    const parsed = JSON.parse(raw);
    current = { ...DEFAULTS, ...parsed };
  } catch {
    current = { ...DEFAULTS };
  }
  return current;
}

export async function saveSettings(): Promise<void> {
  await invoke('write_settings', { data: JSON.stringify(current) });
}

export function getSettings(): Settings {
  return current;
}

export function updateSetting<K extends keyof Settings>(key: K, value: Settings[K]): void {
  current[key] = value;
  saveSettings();
  applyAll();
}

export let onSettingsChanged: ((settings: Settings) => void) | null = null;

export function setOnSettingsChanged(cb: (settings: Settings) => void): void {
  onSettingsChanged = cb;
}

function applyAll(): void {
  applyWindowOpacity();
  applyBackgroundImage();
  if (onSettingsChanged) onSettingsChanged(current);
}

function applyWindowOpacity(): void {
  invoke('plugin:window|set_opacity', {
    label: null,
    value: current.windowOpacity / 100,
  }).catch(() => {
    // Opacity not supported on this platform/config
  });
}

export function applyInitial(): void {
  applyAll();
}

// ---------------------------------------------------------------------------
// Theme computation
// ---------------------------------------------------------------------------

const ANSI_BASE: Record<string, string> = {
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
  const bg = current.backgroundImagePath ? '#00000000' : current.backgroundColor;
  const theme: ITheme = {
    background: bg,
    foreground: fg,
    cursor: fg,
  };

  for (const [key, hex] of Object.entries(ANSI_BASE)) {
    (theme as any)[key] = applyColorOverrides(hex, temp, sat, bright);
  }

  return theme;
}

// ---------------------------------------------------------------------------
// Background image
// ---------------------------------------------------------------------------

let bgElement: HTMLElement | null = null;
let loadedImagePath = '';

export function initBackgroundElement(el: HTMLElement): void {
  bgElement = el;
}

function applyBackgroundImage(): void {
  if (!bgElement) return;

  // Body must stay transparent for Tauri's transparent window to work.
  // Apply background color only to the root container.
  document.body.style.backgroundColor = 'transparent';
  const root = document.getElementById('termpaper-root');
  if (root) root.style.backgroundColor = current.backgroundColor;

  document.body.classList.toggle('bg-image-active', !!current.backgroundImagePath);

  if (current.backgroundImagePath) {
    // Only reload image data when the path actually changes
    if (loadedImagePath !== current.backgroundImagePath) {
      loadedImagePath = current.backgroundImagePath;
      invoke<string>('read_image_base64', { path: current.backgroundImagePath })
        .then((dataUrl) => {
          if (!bgElement) return;
          bgElement.style.backgroundImage = `url(${dataUrl})`;
          bgElement.style.opacity = String(current.backgroundImageOpacity / 100);
        })
        .catch(() => {
          loadedImagePath = '';
          if (bgElement) {
            bgElement.style.backgroundImage = '';
            bgElement.style.opacity = '1';
          }
        });
    } else {
      // Path unchanged — just update opacity
      bgElement.style.opacity = String(current.backgroundImageOpacity / 100);
    }
  } else {
    loadedImagePath = '';
    bgElement.style.backgroundImage = '';
    bgElement.style.opacity = '1';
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
