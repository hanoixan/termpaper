import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { frameNow, pageFrame, setFrame, systemFrame, systemFrameOn } from '../src/frame';
import { chromeColour, setPlatformChrome, setWindowActive } from '../src/chrome';
import { parseSettings } from '../src/settings';
import { newWindowOptions, windowSize } from '../src/window-options';

const root = () => document.documentElement;

/** The strip's drag regions, as index.html has them. */
function strip(): void {
  document.body.innerHTML = '<div id="titlebar"><div id="titlebar-spacer" data-tauri-drag-region></div>'
    + '<div id="titlebar-settings-gap" data-tauri-drag-region></div></div>';
}

afterEach(() => {
  setFrame(undefined);
  document.body.innerHTML = '';
});

describe('the Window frame setting', () => {
  it("is the system's by default, and Termpaper's only for 'termpaper'", () => {
    expect(parseSettings('{}').windowFrame).toBe('system');
    expect(parseSettings('{"windowFrame":"system"}').windowFrame).toBe('system');
    expect(parseSettings('{"windowFrame":"termpaper"}').windowFrame).toBe('termpaper');
    for (const other of ['"Termpaper"', 'true', '1', '"native"']) expect(parseSettings(`{"windowFrame":${other}}`).windowFrame).toBe('system');
    // A settings file from before keeps nothing of Mica's (the standard title bar has no backdrop).
    expect('windowMica' in parseSettings('{"windowMica":true}')).toBe(false);
  });
});

describe('the frame the window has', () => {
  it('is Termpaper\'s until window_platform says, and for anything not the system\'s', () => {
    setFrame(undefined);
    expect(systemFrame()).toBe(false);
    setFrame({ mode: 'termpaper', platform: 'windows' });
    expect(frameNow()).toEqual({ mode: 'termpaper', platform: 'windows' });
    expect(root().classList.contains('tp-frame-system')).toBe(false);
  });

  it('is the system\'s standard title bar on each platform, the strip below it with Termpaper\'s drag kept', () => {
    for (const platform of ['windows', 'macos', 'linux']) {
      strip();
      setFrame({ mode: 'system', platform });
      expect(systemFrameOn(platform)).toBe(true);
      expect(root().classList.contains('tp-frame-system')).toBe(true);
      expect(root().classList.contains(`tp-frame-${platform}`)).toBe(true);
      expect(document.querySelectorAll('[data-tauri-drag-region]').length).toBe(2);
      // Asked again with nothing changed: no change.
      expect(setFrame({ mode: 'system', platform })).toBe(false);
    }
  });

  it('hides Termpaper\'s window buttons, and lays nothing else out for the frame (titlebar.css)', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles/titlebar.css'), 'utf8');
    expect(css).toContain('html.tp-frame-system #titlebar-controls { display: none; }');
    expect(css).toMatch(/#titlebar \{[^}]*height: var\(--tp-strip-height, 36px\)/);
    expect(css).not.toMatch(/tp-frame-(left|right|top)|tp-frame-windows|app-region/);
  });
});

describe('the windows the frontend opens', () => {
  it('are Termpaper\'s in Termpaper\'s frame, and built for the system\'s in it, per platform', () => {
    const o = (options: object = { decorations: false }) => newWindowOptions(options) as Record<string, unknown>;
    expect(o().decorations).toBe(false);
    // Transparent and shadowless in either frame, as the app's own windows (the platform's corners show).
    expect(o()).toMatchObject({ transparent: true, shadow: false });
    expect(o({ url: 'index.html' }).url).toBe('index.html');
    setFrame({ mode: 'system', platform: 'windows' });
    // A standard decorated window with the system's shadow.
    expect(o()).toMatchObject({ decorations: true, shadow: true });
    expect('titleBarStyle' in o()).toBe(false);
    // In the frame from the first paint (index.html).
    expect(o({ url: 'index.html' }).url).toBe('index.html?tpFrame=system-windows');
    expect(o({ url: 'index.html?claim=x' }).url).toBe('index.html?claim=x&tpFrame=system-windows');
    setFrame({ mode: 'system', platform: 'macos' });
    // A standard titled window: no overlay, no hidden title; a first click acts.
    expect(o()).toMatchObject({ decorations: true, shadow: true, acceptFirstMouse: true });
    expect('titleBarStyle' in o() || 'hiddenTitle' in o()).toBe(false);
    setFrame({ mode: 'system', platform: 'linux' });
    expect(o()).toMatchObject({ decorations: true, visible: false });
  });
});

describe('the size a window is saved and opened again at', () => {
  it('is its inner size, in either frame (a new window\'s width and height are)', async () => {
    const win = { innerSize: vi.fn(async () => 'inner'), outerSize: vi.fn(async () => 'outer') } as never;
    expect(await windowSize(win)).toBe('inner');
    setFrame({ mode: 'system', platform: 'linux' });
    expect(await windowSize(win)).toBe('inner');
  });
});

describe('the frame a page goes by where window_platform cannot say', () => {
  it('is the one its first paint took from its query, else none (Termpaper\'s)', () => {
    const root = document.createElement('html');
    expect(pageFrame(root)).toBeUndefined();
    root.classList.add('tp-frame-system', 'tp-frame-macos');
    expect(pageFrame(root)).toEqual({ mode: 'system', platform: 'macos' });
    setFrame(pageFrame(root));
    expect(systemFrameOn('macos')).toBe(true);
  });
});

describe('the page\'s first paint (index.html)', () => {
  it('takes the frame from its query', () => {
    const html = readFileSync(resolve(__dirname, '../index.html'), 'utf8');
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)![1]!;
    const run = (search: string) => {
      document.documentElement.className = '';
      new Function('location', script)({ search });
      return document.documentElement.className;
    };
    expect(run('?tpFrame=system-windows')).toBe('tp-frame-system tp-frame-windows');
    expect(run('?claim=x&tpFrame=system-macos')).toBe('tp-frame-system tp-frame-macos');
    expect(run('?shell=x')).toBe('');
    expect(run('?tpFrame=system-windowsx')).toBe('');
  });
});

describe('the strip\'s colour in the system\'s frame', () => {
  it('is the platform\'s, whatever Window chrome color says', () => {
    setPlatformChrome({ active: '#202020', inactive: '#2b2b2b' });
    setWindowActive(true);
    expect(chromeColour({ windowChromeColor: '#336699' })).toBe('#336699');
    setFrame({ mode: 'system', platform: 'windows' });
    expect(chromeColour({ windowChromeColor: '#336699' })).toBe('#202020');
    setWindowActive(false);
    expect(chromeColour({ windowChromeColor: '#336699' })).toBe('#2b2b2b');
    setWindowActive(true);
  });
});
