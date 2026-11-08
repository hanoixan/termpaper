import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { doubleClickAction, frameNow, pageFrame, setFrame, systemFrame, systemFrameOn } from '../src/frame';
import { chromeColour, setPlatformChrome, setWindowActive } from '../src/chrome';
import { parseSettings } from '../src/settings';
import { newWindowOptions, windowSize } from '../src/window-options';

const root = () => document.documentElement;
const token = (name: string) => root().style.getPropertyValue(name);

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
    // Mica, as Windows draws its own apps' title bars, active and not.
    expect(parseSettings('{}').windowMica).toBe(true);
  });
});

describe('the frame the window has', () => {
  it('is Termpaper\'s until window_platform says, and for anything not the system\'s', () => {
    setFrame(undefined);
    expect(systemFrame()).toBe(false);
    expect(token('--tp-strip-height')).toBe('36px');
    setFrame({ mode: 'termpaper', platform: 'windows', stripHeight: 50, left: 10, right: 10, top: 10 });
    expect(frameNow()).toEqual({ mode: 'termpaper', platform: 'windows', stripHeight: 36, left: 0, right: 0, top: 0 });
    expect(root().classList.contains('tp-frame-system')).toBe(false);
  });

  it('on Windows: the room for DWM\'s buttons and the band, and the strip a real caption', () => {
    strip();
    expect(setFrame({ mode: 'system', platform: 'windows', stripHeight: 36, left: 0, right: 138, top: 8 })).toBe(true);
    expect(systemFrameOn('windows')).toBe(true);
    expect(root().classList.contains('tp-frame-system')).toBe(true);
    expect(root().classList.contains('tp-frame-windows')).toBe(true);
    expect(root().classList.contains('tp-frame-macos')).toBe(false);
    expect([token('--tp-frame-right'), token('--tp-frame-top')]).toEqual(['138px', '8px']);
    // The system's drag, not Termpaper's.
    expect(document.querySelectorAll('[data-tauri-drag-region]').length).toBe(0);
    // Asked again with nothing changed: no change.
    expect(setFrame({ mode: 'system', platform: 'windows', stripHeight: 36, left: 0, right: 138, top: 8 })).toBe(false);
    // Maximized: no band.
    expect(setFrame({ mode: 'system', platform: 'windows', stripHeight: 36, left: 0, right: 138, top: 0 })).toBe(true);
  });

  it('on macOS: AppKit\'s title bar height and the lights\' room, Termpaper\'s drag kept', () => {
    strip();
    setFrame({ mode: 'system', platform: 'macos', stripHeight: 38, left: 78, right: 0, top: 0 });
    expect(systemFrameOn('macos')).toBe(true);
    expect([token('--tp-strip-height'), token('--tp-frame-left')]).toEqual(['38px', '78px']);
    expect(document.querySelectorAll('[data-tauri-drag-region]').length).toBe(2);
  });

  it('takes no length that is not one', () => {
    setFrame({ mode: 'system', platform: 'linux', stripHeight: -1, left: Number.NaN, right: '3', top: Infinity });
    expect(frameNow()).toEqual({ mode: 'system', platform: 'linux', stripHeight: 36, left: 0, right: 0, top: 0 });
  });

  it('hides Termpaper\'s window buttons and gives the strip its room (titlebar.css)', () => {
    const css = readFileSync(resolve(__dirname, '../src/styles/titlebar.css'), 'utf8');
    expect(css).toContain('html.tp-frame-system #titlebar-controls { display: none; }');
    expect(css).toMatch(/#titlebar \{[^}]*height: var\(--tp-strip-height, 36px\)/);
    expect(css).toContain('#termpaper-root { height: calc(100vh - var(--tp-strip-height, 36px))');
    expect(css).toMatch(/html\.tp-frame-windows #titlebar > #titlebar-spacer[^{]*\{[^}]*app-region: drag/);
    expect(css).toMatch(/html\.tp-frame-windows #titlebar > \* \{[^}]*app-region: no-drag/);
  });
});

describe('the windows the frontend opens', () => {
  it('are Termpaper\'s in Termpaper\'s frame, and built for the system\'s in it, per platform', () => {
    const o = (options: object = { decorations: false }) => newWindowOptions(options) as Record<string, unknown>;
    expect(o().decorations).toBe(false);
    // Transparent and shadowless in either frame, as the app's own windows (the platform's corners show).
    expect(o()).toMatchObject({ transparent: true, shadow: false });
    expect(o({ url: 'index.html' }).url).toBe('index.html');
    setFrame({ mode: 'system', platform: 'windows', stripHeight: 36, left: 0, right: 138, top: 8 });
    // Transparent, as the app's own: DWM's frame shows through the strip.
    expect(o()).toMatchObject({ decorations: true, transparent: true });
    expect('titleBarStyle' in o()).toBe(false);
    // In the frame from the first paint (index.html).
    expect(o({ url: 'index.html' }).url).toBe('index.html?tpFrame=system-windows');
    expect(o({ url: 'index.html?claim=x' }).url).toBe('index.html?claim=x&tpFrame=system-windows');
    setFrame({ mode: 'system', platform: 'macos', stripHeight: 38, left: 78, right: 0, top: 0 });
    expect(o()).toMatchObject({ decorations: true, titleBarStyle: 'overlay', hiddenTitle: true, shadow: true, acceptFirstMouse: true });
    setFrame({ mode: 'system', platform: 'linux', stripHeight: 36, left: 0, right: 0, top: 0 });
    expect(o()).toMatchObject({ decorations: true, visible: false });
  });
});

describe('the size a window is saved and opened again at', () => {
  it('is its inner size, in either frame (a new window\'s width and height are)', async () => {
    const win = { innerSize: vi.fn(async () => 'inner'), outerSize: vi.fn(async () => 'outer') } as never;
    expect(await windowSize(win)).toBe('inner');
    setFrame({ mode: 'system', platform: 'linux', stripHeight: 36, left: 0, right: 0, top: 0 });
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
    setFrame({ mode: 'system', platform: 'windows', stripHeight: 36, left: 0, right: 138, top: 8 });
    expect(chromeColour({ windowChromeColor: '#336699' })).toBe('#202020');
    setWindowActive(false);
    expect(chromeColour({ windowChromeColor: '#336699' })).toBe('#2b2b2b');
    setWindowActive(true);
  });
});

describe('a double click on the strip (macOS, the system\'s frame)', () => {
  it('does what System Settings says, zooming by default', () => {
    expect(doubleClickAction('Maximize')).toBe('maximize');
    expect(doubleClickAction('Fill')).toBe('maximize');
    expect(doubleClickAction(null)).toBe('maximize');
    expect(doubleClickAction('Minimize')).toBe('minimize');
    expect(doubleClickAction('None')).toBe('none');
  });
});
