import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { frameNow, onTopBandPress, pageFrame, setFrame, systemFrame, systemFrameOn } from '../src/frame';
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
    expect(parseSettings('{}').windowMica).toBe(false);
  });
});

describe('the frame the window has', () => {
  it('is Termpaper\'s until window_platform says, and for anything not the system\'s', () => {
    setFrame(undefined);
    expect(systemFrame()).toBe(false);
    expect(token('--tp-strip-height')).toBe('36px');
    setFrame({ mode: 'termpaper', platform: 'windows', stripHeight: 50, left: 10, right: 10, top: 10 });
    expect(frameNow()).toEqual({ mode: 'termpaper', platform: 'windows', stripHeight: 36, left: 0, right: 0, top: 0, hang: 0 });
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
    expect(token('--tp-frame-hang')).toBe('0px');
    // Maximized, its client's top border off the screen: the page says how far down the screen's top is
    // (the full screen mode's top edge reaches past it, titlebar.css).
    expect(setFrame({ mode: 'system', platform: 'windows', stripHeight: 36, left: 0, right: 138, top: 0, hang: 8 })).toBe(true);
    expect(token('--tp-frame-hang')).toBe('8px');
    expect(frameNow().hang).toBe(8);
  });

  it('on Windows: a top band over the tabs whose press starts the resize from the top, its corner from the top left', () => {
    strip();
    const presses: string[] = [];
    onTopBandPress((part) => presses.push(part));
    setFrame({ mode: 'system', platform: 'windows', stripHeight: 30, left: 0, right: 138, top: 8 });
    const band = document.getElementById('titlebar-resize-top')!;
    expect(band).not.toBeNull();
    band.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    band.querySelector('.titlebar-resize-corner')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    band.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2 }));
    expect(presses).toEqual(['top', 'left']);
    // One band, however often the frame is asked; none in another frame.
    setFrame({ mode: 'system', platform: 'windows', stripHeight: 30, left: 0, right: 140, top: 8 });
    expect(document.querySelectorAll('#titlebar-resize-top').length).toBe(1);
    setFrame({ mode: 'system', platform: 'macos', stripHeight: 28, left: 0, right: 0, top: 0 });
    expect(document.getElementById('titlebar-resize-top')).toBeNull();
    const css = readFileSync(resolve(__dirname, '../src/styles/titlebar.css'), 'utf8');
    expect(css).toMatch(/#titlebar-resize-top \{[^}]*height: var\(--tp-frame-top/);
    expect(css).not.toMatch(/titlebar-tab \{[^}]*margin-top: var\(--tp-frame-top/);
  });

  it('on macOS: the standard title bar above the strip, which keeps its height and has no room laid out; Termpaper\'s drag kept', () => {
    strip();
    setFrame({ mode: 'system', platform: 'macos', stripHeight: 36, left: 0, right: 0, top: 0 });
    expect(systemFrameOn('macos')).toBe(true);
    expect([token('--tp-strip-height'), token('--tp-frame-left')]).toEqual(['36px', '0px']);
    expect(document.querySelectorAll('[data-tauri-drag-region]').length).toBe(2);
  });

  it('takes no length that is not one', () => {
    setFrame({ mode: 'system', platform: 'linux', stripHeight: -1, left: Number.NaN, right: '3', top: Infinity });
    expect(frameNow()).toEqual({ mode: 'system', platform: 'linux', stripHeight: 36, left: 0, right: 0, top: 0, hang: 0 });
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
    setFrame({ mode: 'system', platform: 'macos', stripHeight: 36, left: 0, right: 0, top: 0 });
    // A standard titled window: no overlay, no hidden title; a first click acts.
    expect(o()).toMatchObject({ decorations: true, shadow: true, acceptFirstMouse: true });
    expect('titleBarStyle' in o() || 'hiddenTitle' in o()).toBe(false);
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
