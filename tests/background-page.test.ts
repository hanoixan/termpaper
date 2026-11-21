import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { BACKGROUND_FRAME_ID, BACKGROUND_SANDBOX, BackgroundPage, backgroundRect, wantedPage } from '../src/background-page';
import { applyPaneBackgrounds, getSettings, parseSettings, setBackgroundPageShown, transparentPanes, type Settings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';
import { log } from '../src/log';

const flush = () => new Promise((r) => setTimeout(r, 0));
const page = (over: Partial<Settings>): Settings => ({ ...parseSettings('{}'), ...over });
const frame = () => document.getElementById(BACKGROUND_FRAME_ID) as HTMLIFrameElement | null;

describe('the background type and its page', () => {
  it('is an image unless the settings say webpage', () => {
    expect(parseSettings('{}').backgroundType).toBe('image');
    expect(parseSettings('{"backgroundType":"webpage"}').backgroundType).toBe('webpage');
    expect(parseSettings('{"backgroundType":"video"}').backgroundType).toBe('image');
    expect(parseSettings('{}').backgroundPageNetwork).toBe(false);
  });

  it('asks for a page only as a webpage with an address', () => {
    expect(wantedPage(page({ backgroundType: 'image', backgroundPageUrl: 'C:/bg/index.html' }))).toBeNull();
    expect(wantedPage(page({ backgroundType: 'webpage', backgroundPageUrl: '  ' }))).toBeNull();
    expect(wantedPage(page({ backgroundType: 'webpage', backgroundPageUrl: ' C:/bg/index.html ', backgroundPageNetwork: true })))
      .toEqual({ source: 'C:/bg/index.html', network: true });
  });

  it('draws the panes\' text over it as over an image', () => {
    expect(transparentPanes(page({ backgroundType: 'webpage', backgroundPageUrl: 'https://example.com/' }))).toBe(true);
    expect(transparentPanes(page({ backgroundType: 'webpage', backgroundPageUrl: '' }))).toBe(false);
    expect(transparentPanes(page({ backgroundType: 'webpage', backgroundImagePath: 'C:/a.png' }))).toBe(false);
    expect(transparentPanes(page({ backgroundType: 'image', backgroundImagePath: 'C:/a.png' }))).toBe(true);
  });

  it('is laid over the whole of the panes\' area, from one place', () => {
    expect(backgroundRect(new DOMRect(0, 36, 900, 564))).toEqual({ left: 0, top: 36, width: 900, height: 564 });
  });
});

describe('the background page\'s frame', () => {
  let root: HTMLElement;
  let pane: HTMLElement;
  let strip: HTMLElement;
  let focused: ReturnType<typeof vi.fn>;
  let redrawn: ReturnType<typeof vi.fn>;
  let bg: BackgroundPage;

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((cmd: string) => (cmd === 'background_page_open' ? Promise.resolve({ url: 'http://tpbg.localhost/t1/index.html' }) : Promise.resolve()));
    document.body.innerHTML = '';
    root = document.createElement('div');
    root.id = 'termpaper-root';
    pane = document.createElement('div');
    pane.className = 'split-view-leaf';
    strip = document.createElement('div');
    strip.className = 'mini-split';
    pane.appendChild(strip);
    root.appendChild(pane);
    document.body.appendChild(root);
    focused = vi.fn();
    redrawn = vi.fn();
    bg = new BackgroundPage(root, focused, redrawn);
    Object.assign(getSettings(), { backgroundColor: '#1e1e2e', backgroundImageOpacity: 100, backgroundImagePath: '' });
  });
  afterEach(() => {
    bg.apply(page({ backgroundType: 'image' }));
    setBackgroundPageShown(false);
  });

  it('is sandboxed, takes no input, sits behind the panes, and lets them through once loaded', async () => {
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    expect(invoke).toHaveBeenCalledWith('background_page_open', { source: 'C:/bg/index.html', network: false });
    const f = frame()!;
    expect(f.getAttribute('sandbox')).toBe(BACKGROUND_SANDBOX);
    expect(BACKGROUND_SANDBOX).toBe('allow-scripts');
    expect(f.src).toBe('http://tpbg.localhost/t1/index.html');
    expect(f.tabIndex).toBe(-1);
    expect(f.inert).toBe(true);
    expect(f.style.pointerEvents).toBe('none');
    expect(f.style.zIndex).toBe('-1');
    expect(f.style.position).toBe('fixed');
    expect(document.body.firstElementChild).toBe(f);
    // Not yet loaded: the panes keep their own colour, never showing the desktop.
    expect(document.documentElement.classList.contains('tp-background-page')).toBe(false);
    expect(redrawn).not.toHaveBeenCalled();
    f.dispatchEvent(new Event('load'));
    expect(document.documentElement.classList.contains('tp-background-page')).toBe(true);
    // The terminals draw again over it (their last drawing was over the opaque colour), and once more soon.
    expect(redrawn).toHaveBeenCalledOnce();
    await new Promise((r) => setTimeout(r, 300));
    expect(redrawn).toHaveBeenCalledTimes(2);
    expect(pane.style.backgroundColor).toBe('rgba(30, 30, 46, 0)');
    expect(strip.style.backgroundColor).toBe('transparent');
    expect(root.style.backgroundColor).toBe('transparent');
  });

  it('keeps the background colour over the page as the opacity leaves it', async () => {
    getSettings().backgroundImageOpacity = 25;
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    frame()!.dispatchEvent(new Event('load'));
    expect(pane.style.backgroundColor).toBe('rgba(30, 30, 46, 0.75)');
  });

  it('opens again only for another page or network access, and goes for an image', async () => {
    const s = page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' });
    bg.apply(s);
    bg.apply({ ...s });
    await flush();
    expect(invoke.mock.calls.filter(([c]) => c === 'background_page_open')).toHaveLength(1);
    bg.apply({ ...s, backgroundPageNetwork: true });
    await flush();
    expect(invoke).toHaveBeenLastCalledWith('background_page_open', { source: 'C:/bg/index.html', network: true });
    frame()!.dispatchEvent(new Event('load'));
    bg.apply({ ...s, backgroundType: 'image' });
    expect(frame()).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith('background_page_close');
    expect(document.documentElement.classList.contains('tp-background-page')).toBe(false);
    expect(pane.style.backgroundColor).toBe('rgb(30, 30, 46)');
  });

  it('shows nothing, the panes opaque, for a page that could not be opened, and drops a stale answer', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    invoke.mockImplementation((cmd: string) => (cmd === 'background_page_open' ? Promise.reject(new Error('not a file')) : Promise.resolve()));
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/missing.html' }));
    await flush();
    expect(frame()).toBeNull();
    expect(warn).toHaveBeenCalledWith('background', 'The background page could not be opened:', new Error('not a file'));
    // An answer for a page asked before the last one is not shown.
    let answer: (v: { url: string }) => void = () => {};
    invoke.mockImplementation((cmd: string) => (cmd === 'background_page_open' ? new Promise((r) => { answer = r; }) : Promise.resolve()));
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/a.html' }));
    const first = answer;
    bg.apply(page({ backgroundType: 'image' }));
    first({ url: 'http://tpbg.localhost/t2/a.html' });
    await flush();
    expect(frame()).toBeNull();
    warn.mockRestore();
  });

  it('is not rendered while the window is hidden', async () => {
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frame()!.style.display).toBe('none');
    state.mockReturnValue('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(frame()!.style.display).toBe('block');
    state.mockRestore();
  });
});

describe('the image under a page', () => {
  it('is not drawn while the page shows, and the strip hides the pane\'s text under it by its clip', () => {
    document.body.innerHTML = '<div class="split-view-leaf"></div>';
    setBackgroundPageShown(true);
    applyPaneBackgrounds();
    expect(document.documentElement.classList.contains('tp-background-image')).toBe(false);
    setBackgroundPageShown(false);
    const css = readFileSync(resolve(__dirname, '../src/styles/panes.css'), 'utf8');
    expect(css).toMatch(/html\.tp-background-page \.xterm-viewport \{ background-color: transparent !important; \}/);
    expect(css).toMatch(/html\.tp-background-page \.xterm\.tp-under-mini-split \{ clip-path: inset\(0 0 var\(--tp-mini-split-clip, 0px\) 0\); \}/);
  });
});

describe('Settings\' background', () => {
  // The fonts and shells the panel lists: none here.
  beforeEach(() => invoke.mockImplementation(async () => []));
  const rowsShown = (panel: SettingsPanel) => {
    const shown = (label: string) => {
      const el = [...panel.element.querySelectorAll<HTMLElement>('.settings-label, .settings-row > span')].find((e) => e.textContent === label)!;
      return !el.closest('[hidden]');
    };
    return { image: shown('Background image'), page: shown('Background webpage'), network: shown('Background has network access') };
  };

  it('shows the image\'s file or the page\'s address and network access, by Background type', () => {
    const panel = new SettingsPanel(vi.fn());
    panel.loadValues(page({}));
    expect(rowsShown(panel)).toEqual({ image: true, page: false, network: false });
    panel.loadValues(page({ backgroundType: 'webpage', backgroundPageUrl: 'https://example.com/', backgroundPageNetwork: true }));
    expect(rowsShown(panel)).toEqual({ image: false, page: true, network: true });
    const url = panel.element.querySelector<HTMLInputElement>('input[data-setting="backgroundPageUrl"]')!;
    expect(url.value).toBe('https://example.com/');
    expect(panel.element.querySelector<HTMLInputElement>('input[data-setting="backgroundPageNetwork"]')!.checked).toBe(true);
    // The opacity is the page's too.
    const opacity = [...panel.element.querySelectorAll('.settings-label')].find((e) => e.textContent === 'Background opacity')!.closest('.settings-block')!;
    expect(opacity.classList.contains('settings-block-disabled')).toBe(false);
  });

  it('takes the address as it is committed, not at each key', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    panel.loadValues(page({ backgroundType: 'webpage' }));
    const url = panel.element.querySelector<HTMLInputElement>('input[data-setting="backgroundPageUrl"]')!;
    url.value = ' C:\\bg\\index.html ';
    url.dispatchEvent(new Event('input'));
    expect(changed).not.toHaveBeenCalled();
    url.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('backgroundPageUrl', 'C:\\bg\\index.html');
    const type = [...panel.element.querySelectorAll('select')].find((s) => [...s.options].some((o) => o.value === 'webpage'))!;
    type.value = 'image';
    type.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('backgroundType', 'image');
  });
});
