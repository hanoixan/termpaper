import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { invoke } from '@tauri-apps/api/core';
import { applyChrome, chromeColour, contrast, MIN_TEXT_CONTRAST, PALETTE_BAR, parseHex, platformChrome, setPlatformChrome } from '../src/chrome';
import { FRAME_COLOR_SCHEME_META, frameColorScheme, onThemeMode, setThemeMode, TEXT_PAIRS, themeMode, themeSettingOf } from '../src/theme';
import { LATTE, parseColorScheme, schemeFor, XTERM_ANSI } from '../src/color-scheme';
import { computeTerminalTheme, defaultSetting, getSettings, loadSettings, parseSettings, shownBackgroundColor, updateSetting } from '../src/settings';
import { canvasDocument } from '../src/canvas/page';

/** tokens.css's custom properties in one of its rules' bodies, `name` (no `--tp-`) to value. */
function tokensIn(body: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of body.matchAll(/--tp-([\w-]+):\s*([^;]+);/g)) out.set(m[1]!, m[2]!.trim());
  return out;
}

/** The dark palette (`:root`) and the light one (`:root[data-theme="light"]` over it), each token's value. */
function palettes(): { dark: Map<string, string>; light: Map<string, string> } {
  const css = readFileSync(resolve(__dirname, '../src/styles/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const dark = tokensIn(/:root\s*\{([\s\S]*?)\}/.exec(css)![1]!);
  const light = new Map([...dark, ...tokensIn(/:root\[data-theme="light"\]\s*\{([\s\S]*?)\}/.exec(css)![1]!)]);
  return { dark, light };
}

/** A token's colour, through its `var()`s. */
function colourOf(palette: Map<string, string>, name: string): [number, number, number] {
  let value = palette.get(name);
  for (let i = 0; i < 8 && value?.startsWith('var('); i++) value = palette.get(/var\(--tp-([\w-]+)\)/.exec(value)![1]!);
  const rgb = value ? parseHex(value) : null;
  if (!rgb) throw new Error(`--tp-${name} is not a #rrggbb colour: ${value}`);
  return rgb;
}

describe('the two palettes (tokens.css)', () => {
  const { dark, light } = palettes();

  it.each([['dark', dark], ['light', light]] as const)('every text and background pair reads at WCAG AA in the %s palette', (_, palette) => {
    for (const [text, background] of TEXT_PAIRS) {
      const ratio = contrast(colourOf(palette, text), colourOf(palette, background));
      expect(ratio, `--tp-${text} on --tp-${background}: ${ratio.toFixed(2)}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
  });

  it('the light palette is Catppuccin Latte\'s, the dark one Mocha\'s, each with its own translucent tokens', () => {
    expect(colourOf(dark, 'base')).toEqual(parseHex('#1e1e2e'));
    expect(colourOf(light, 'base')).toEqual(parseHex('#eff1f5'));
    expect(colourOf(light, 'text')).toEqual(parseHex('#4c4f69'));
    // The bar colour the chrome falls back to is each palette's mantle.
    expect(colourOf(dark, 'mantle')).toEqual(parseHex(PALETTE_BAR.dark));
    expect(colourOf(light, 'mantle')).toEqual(parseHex(PALETTE_BAR.light));
    // What was a hard-coded Mocha colour is a token each palette has its own value of.
    for (const token of ['content-button', 'speaker', 'dim', 'faint', 'shadow', 'page-focus', 'color-scheme']) {
      expect(light.get(token), token).toBeDefined();
      expect(light.get(token), token).not.toBe(dark.get(token));
    }
    expect([dark.get('color-scheme'), light.get('color-scheme')]).toEqual(['dark', 'light']);
  });

  it('no stylesheet has a colour of its own: each is a token', () => {
    for (const file of ['settings', 'dialogs', 'menus', 'panes', 'pane-header', 'tab-status', 'base']) {
      const css = readFileSync(resolve(__dirname, `../src/styles/${file}.css`), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(css.match(/#[0-9a-f]{3,8}\b|rgba?\(/gi), file).toBeNull();
    }
  });
});

describe('the mode (theme.ts)', () => {
  beforeEach(() => setThemeMode('dark'));

  it('goes on the root as data-theme, and only a mode is taken', () => {
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(setThemeMode('light')).toBe(true);
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(setThemeMode('sepia')).toBe(false);
    expect(setThemeMode('light')).toBe(false);
    expect(themeMode()).toBe('light');
    expect(themeSettingOf('dark')).toBe('dark');
    expect(themeSettingOf('Dark')).toBe('system');
    expect(themeSettingOf(undefined)).toBe('system');
  });

  it('follows a simulated switch of the platform under System, as platform-chrome tells it', () => {
    const heard = vi.fn();
    const stop = onThemeMode(heard);
    // The OS goes light: its light title bar and the mode, as theme.rs sends them; then dark again.
    setPlatformChrome({ active: '#f3f3f3', inactive: '#f3f3f3', theme: 'light' });
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(chromeColour({})).toBe('#f3f3f3');
    setPlatformChrome({ active: '#202020', inactive: '#202020', theme: 'dark' });
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(chromeColour({})).toBe('#202020');
    expect(heard.mock.calls).toEqual([['light'], ['dark']]);
    // The same mode again is no change.
    setPlatformChrome({ active: '#2b2b2b', theme: 'dark' });
    expect(heard).toHaveBeenCalledTimes(2);
    stop();
  });

  it('takes the palette\'s bar where the platform has no colour for a forced mode, and the setting\'s colour over all', () => {
    setPlatformChrome({ active: null, inactive: null, theme: 'light' });
    expect(platformChrome()).toEqual({ active: PALETTE_BAR.light, inactive: PALETTE_BAR.light });
    expect(chromeColour({ windowChromeColor: '#336699' })).toBe('#336699');
    applyChrome({});
    expect(document.documentElement.style.getPropertyValue('--tp-chrome-bar')).toBe(PALETTE_BAR.light);
    // A colour that is no colour, with no mode, is not taken (as before the theme).
    setPlatformChrome({ active: 'oops' });
    expect(platformChrome().active).toBe(PALETTE_BAR.light);
  });

  it('tells the content frames through color-scheme, and keeps them told as it changes', () => {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    frameColorScheme(frame);
    expect(frame.style.colorScheme).toBe('dark');
    setThemeMode('light');
    expect(frame.style.colorScheme).toBe('light');
    // Its document takes the scheme its frame has, so it stays see-through.
    expect(canvasDocument('<p>x</p>')).toContain(FRAME_COLOR_SCHEME_META);
    frame.remove();
  });
});

describe('the panes\' colour scheme (color-scheme.ts)', () => {
  const defaults = { backgroundColor: '#1e1e2e', defaultTextColor: '#ffffff' };
  const dark = { background: '#1e1e2e', foreground: '#ffffff', ansi: XTERM_ANSI };

  it('is the default pair by default: Catppuccin Latte in the light mode, today\'s scheme in the dark', () => {
    expect(schemeFor(defaults, 'light', defaults)).toEqual(LATTE);
    expect(schemeFor(defaults, 'dark', defaults)).toEqual(dark);
  });

  it('keeps a single scheme the user set in both modes, unchanged', () => {
    const own = { backgroundColor: '#000000', defaultTextColor: '#00ff00' };
    for (const mode of ['light', 'dark'] as const) {
      expect(schemeFor(own, mode, defaults)).toEqual({ background: '#000000', foreground: '#00ff00', ansi: XTERM_ANSI });
    }
    const single = parseColorScheme({ background: '#101010', foreground: '#EEEEEE', ansi: { red: '#ff5555' } })!;
    expect(schemeFor({ ...defaults, colorScheme: single }, 'light', defaults)).toEqual(single);
    expect(schemeFor({ ...defaults, colorScheme: single }, 'dark', defaults)).toEqual(single);
    expect(single).toEqual({ background: '#101010', foreground: '#eeeeee', ansi: { ...XTERM_ANSI, red: '#ff5555' } });
  });

  it('takes a pair\'s half for the mode', () => {
    const pair = parseColorScheme({ light: { background: '#ffffff', foreground: '#111111' }, dark: { background: '#000000', foreground: '#eeeeee' } })!;
    expect(schemeFor({ ...defaults, colorScheme: pair }, 'light', defaults)).toEqual({ background: '#ffffff', foreground: '#111111', ansi: LATTE.ansi });
    expect(schemeFor({ ...defaults, colorScheme: pair }, 'dark', defaults)).toEqual({ background: '#000000', foreground: '#eeeeee', ansi: XTERM_ANSI });
  });

  it('drops what is not a scheme', () => {
    expect(parseColorScheme(undefined)).toBeUndefined();
    expect(parseColorScheme('latte')).toBeUndefined();
    expect(parseColorScheme({ background: '#fff', foreground: '#000000' })).toBeUndefined();
    expect(parseColorScheme({ light: { background: '#ffffff', foreground: '#000000' } })).toBeUndefined();
  });

  it('Latte\'s text and colours read on its background', () => {
    const bg = parseHex(LATTE.background)!;
    expect(contrast(parseHex(LATTE.foreground)!, bg)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
  });
});

describe('Settings\' Theme (settings.ts)', () => {
  afterEach(() => setThemeMode('dark'));

  it('is System by default, Light or Dark as set, else System', () => {
    expect(defaultSetting('theme')).toBe('system');
    expect(parseSettings('{"theme":"light"}').theme).toBe('light');
    expect(parseSettings('{"theme":"dark"}').theme).toBe('dark');
    expect(parseSettings('{"theme":"blue"}').theme).toBe('system');
    expect(parseSettings('{"theme":3}').theme).toBe('system');
    expect(parseSettings('{"colorScheme":{"light":{"background":"#ffffff","foreground":"#000000"},"dark":{"background":"#000000","foreground":"#ffffff"}}}').colorScheme)
      .toMatchObject({ light: { background: '#ffffff' }, dark: { background: '#000000' } });
    expect('colorScheme' in parseSettings('{"colorScheme":7}')).toBe(false);
  });

  it('is told to the app as it changes, once a change; the panes take the mode\'s scheme', async () => {
    vi.mocked(invoke).mockImplementation(async (cmd: string) => (cmd === 'read_settings' ? '{}' : undefined) as never);
    await loadSettings();
    vi.mocked(invoke).mockClear();
    updateSetting('theme', 'light');
    updateSetting('fontSize', 15);
    const told = vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === 'set_theme_setting');
    expect(told).toEqual([['set_theme_setting', { theme: 'light' }]]);
    // The app answers with the mode (platform-chrome): the panes' scheme is the light one.
    setThemeMode('light');
    expect(computeTerminalTheme()).toMatchObject({ background: LATTE.background, foreground: LATTE.foreground, red: LATTE.ansi.red });
    expect(shownBackgroundColor()).toBe(LATTE.background);
    setThemeMode('dark');
    expect(computeTerminalTheme().background).toBe('#1e1e2e');
    expect(getSettings().theme).toBe('light');
    updateSetting('theme', 'system');
    updateSetting('fontSize', 14);
    vi.mocked(invoke).mockImplementation(async () => [] as never);
  });
});
