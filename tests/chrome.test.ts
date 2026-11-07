import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import {
  applyChrome, chromeColour, chromePalette, contrast, MIN_TEXT_CONTRAST, parseHex, pinPlatformChrome, platformChrome, setPlatformChrome,
  setWindowActive,
  setWindowRadius, setWindowSquare, windowRadiusNow,
} from '../src/chrome';
import type { ChromePalette } from '../src/chrome';
import { parseSettings } from '../src/settings';
import { trackInsets } from '../src/scroll-bar';

const rgb = (hex: string) => parseHex(hex)!;
const ratio = (a: string, b: string) => contrast(rgb(a), rgb(b));

/** Each text colour and what it is drawn on. */
const TEXT_ON: [keyof ChromePalette, (keyof ChromePalette)[]][] = [
  ['text', ['tabActive', 'tabHover', 'buttonHover', 'bar']],
  ['textDim', ['bar', 'tab']],
  ['textHover', ['tabHover']],
];

describe('an inactive window\'s chrome', () => {
  it.each(['#202020', '#f3f3f3', '#2c2c2c', '#dddad6', '#0078d4'])('dims its text and icons on a %s bar, still readable', (colour) => {
    const on = chromePalette(colour);
    const off = chromePalette(colour, false);
    expect(off.bar).toBe(on.bar);
    expect(off.tabActive).toBe(on.tabActive);
    for (const [text, backs] of TEXT_ON) {
      expect(off[text], text).not.toBe(on[text]);
      for (const back of backs) {
        expect(ratio(off[text], off[back])).toBeLessThan(ratio(on[text], on[back]));
        // The active and hovered tab's title at 4.5:1 still; the icons and the other tabs' titles at 3:1.
        expect(ratio(off[text], off[back])).toBeGreaterThanOrEqual(text === 'textDim' ? 3 : MIN_TEXT_CONTRAST);
      }
    }
  });
});

describe('the chrome\'s palette', () => {
  // Windows 11 dark and light, Windows 10 light, the default accent and a mid grey one, macOS dark and
  // light, KDE's (perfbox's) and Breeze Light's, GTK Adwaita's, and the extremes a user may pick.
  const colours = ['#202020', '#f3f3f3', '#ffffff', '#0078d4', '#3a3a3a', '#323232', '#ececec', '#2c2c2c', '#dee0e2',
    '#dddad6', '#000000', '#777777', '#ffff00', '#e64553', '#11111b'];

  it.each(colours)('has readable text on every part of a %s title bar', (colour) => {
    const p = chromePalette(colour);
    expect(p.bar).toBe(colour);
    for (const [text, backs] of TEXT_ON) {
      for (const back of backs) expect(ratio(p[text], p[back]), `${text} ${p[text]} on ${back} ${p[back]}`).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST);
    }
    // The focus ring and the activity glyph, which are not text: WCAG's 3:1.
    for (const back of ['bar', 'tab'] as const) expect(ratio(p.focus, p[back])).toBeGreaterThanOrEqual(3);
    for (const back of ['tab', 'tabActive'] as const) {
      expect(ratio(p.activityBright, p[back])).toBeGreaterThanOrEqual(3);
      expect(ratio(p.activityIdle, p[back])).toBeGreaterThanOrEqual(3);
    }
  });

  it('writes white on a dark or accent bar and black on a light one, as Windows does', () => {
    const lum = (hex: string) => rgb(hex).reduce((a, b) => a + b, 0);
    expect(lum(chromePalette('#202020').text)).toBeGreaterThan(3 * 200);
    expect(lum(chromePalette('#0078d4').text)).toBeGreaterThan(3 * 200);
    expect(lum(chromePalette('#f3f3f3').text)).toBeLessThan(3 * 60);
  });

  it('has the tabs darker than the bar and the active tab lighter', () => {
    const lum = (hex: string) => rgb(hex).reduce((a, b) => a + b, 0);
    for (const colour of ['#202020', '#f3f3f3', '#2c2c2c']) {
      const p = chromePalette(colour);
      expect(lum(p.tab)).toBeLessThan(lum(p.bar));
      expect(lum(p.tabActive)).toBeGreaterThan(lum(p.bar));
    }
  });

  it('takes the fallback for a colour that is not one', () => {
    expect(chromePalette('red').bar).toBe('#202020');
  });
});

describe('the chrome\'s colour', () => {
  it('is the setting\'s, else the platform\'s', () => {
    setPlatformChrome({ active: '#F3F3F3' });
    expect(platformChrome()).toEqual({ active: '#f3f3f3', inactive: '#f3f3f3' });
    expect(chromeColour({})).toBe('#f3f3f3');
    expect(chromeColour({ windowChromeColor: '#123456' })).toBe('#123456');
    // What is not a colour is not taken, from the platform or the setting; nor three digits, which a
    // colour picker cannot show.
    setPlatformChrome({ active: 'nonsense' });
    setPlatformChrome({ active: '#abc' });
    setPlatformChrome('#123456');
    setPlatformChrome(undefined);
    expect(chromeColour({ windowChromeColor: 'blue' })).toBe('#f3f3f3');
    expect(chromeColour({ windowChromeColor: '#abc' })).toBe('#f3f3f3');
  });

  it('is the platform\'s inactive colour while the window is inactive, and the setting\'s either way', () => {
    setPlatformChrome({ active: '#0078d4', inactive: '#202020' });
    setWindowActive(false);
    expect(chromeColour({})).toBe('#202020');
    expect(chromeColour({ windowChromeColor: '#123456' })).toBe('#123456');
    setWindowActive(true);
    expect(chromeColour({})).toBe('#0078d4');
  });

  it('holds a pinned colour against the platform\'s changes, and takes the last of them after', () => {
    setPlatformChrome({ active: '#202020' });
    pinPlatformChrome('#111111');
    expect(chromeColour({})).toBe('#111111');
    setPlatformChrome({ active: '#f3f3f3' });
    expect(chromeColour({})).toBe('#111111');
    pinPlatformChrome(null);
    expect(chromeColour({})).toBe('#f3f3f3');
  });

  it('is stored only when set: settings.json without it has the platform\'s', () => {
    expect(parseSettings('{}').windowChromeColor).toBeUndefined();
    expect(parseSettings('{"windowChromeColor":"#ABCDEF"}').windowChromeColor).toBe('#abcdef');
    expect(parseSettings('{"windowChromeColor":"teal"}').windowChromeColor).toBeUndefined();
    expect(parseSettings('{"windowChromeColor":"#abc"}').windowChromeColor).toBeUndefined();
    expect(parseSettings('{"windowChromeColor":7}').windowChromeColor).toBeUndefined();
  });

  it('colours the title bar row through its tokens, live', () => {
    const root = document.createElement('div');
    setPlatformChrome({ active: '#202020', inactive: '#202020' });
    applyChrome({}, root);
    expect(root.style.getPropertyValue('--tp-chrome-bar')).toBe('#202020');
    applyChrome({ windowChromeColor: '#f3f3f3' }, root);
    expect(root.style.getPropertyValue('--tp-chrome-bar')).toBe('#f3f3f3');
    expect(root.style.getPropertyValue('--tp-chrome-text')).toBe(chromePalette('#f3f3f3').text);
  });
});

describe('the window\'s corners', () => {
  it('are rounded by the desktop\'s radius, and square while maximized', () => {
    setWindowRadius(15);
    expect(windowRadiusNow()).toBe(15);
    expect(document.documentElement.classList.contains('tp-rounded')).toBe(true);
    expect(setWindowSquare(true)).toBe(true);
    expect(windowRadiusNow()).toBe(0);
    expect(document.documentElement.classList.contains('tp-rounded')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--tp-window-radius')).toBe('0px');
    expect(setWindowSquare(true)).toBe(false);
    expect(setWindowSquare(false)).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--tp-window-radius')).toBe('15px');
  });

  it('are the system\'s where it rounds them (Windows, macOS): the page draws none', () => {
    setWindowRadius(0);
    expect(windowRadiusNow()).toBe(0);
    expect(document.documentElement.classList.contains('tp-rounded')).toBe(false);
    expect(setWindowSquare(true)).toBe(false);
    setWindowSquare(false);
    setWindowRadius(undefined);
    expect(windowRadiusNow()).toBe(0);
  });

  it('keep a pane\'s scroll bar thumb above the curve in the corner', () => {
    const win = { width: 1000, height: 800 };
    // GNOME's 15 px corner over a 5 px band: the thumb ends 15 px above the window's bottom.
    expect(trackInsets({ right: 1000, bottom: 800 }, win, 5, 15)).toEqual({ right: 5, bottom: 5, edgeRight: 0, edgeBottom: 10 });
    // Breeze's 5 px corner fits in the band.
    expect(trackInsets({ right: 1000, bottom: 800 }, win, 5, 5)).toEqual({ right: 5, bottom: 5, edgeRight: 0, edgeBottom: 0 });
    // A pane away from the window's right edge, or its bottom: no corner to keep out of.
    expect(trackInsets({ right: 600, bottom: 800 }, win, 5, 15).edgeBottom).toBe(0);
    expect(trackInsets({ right: 1000, bottom: 400 }, win, 5, 15).edgeBottom).toBe(0);
  });
});
