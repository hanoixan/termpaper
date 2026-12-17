import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { BACKGROUND_BOX_ID, BACKGROUND_FRAME_ID, BACKGROUND_SANDBOX, BackgroundPage, hearSound, visiblePart, wantedPage } from '../src/background-page';
import { applyPaneBackgrounds, getSettings, parseSettings, setBackgroundPageShown, transparentPanes, type Settings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';
import { log } from '../src/log';
import { setThemeMode } from '../src/theme';

const flush = () => new Promise((r) => setTimeout(r, 0));
const page = (over: Partial<Settings>): Settings => ({ ...parseSettings('{}'), ...over });
const frame = () => document.getElementById(BACKGROUND_FRAME_ID) as HTMLIFrameElement | null;

/** A frame of sound as the capture sends it (system_sound.rs, sound_features.rs), every value at `v`. */
const soundFrame = (v: number, at?: number) => {
  const range = { level: v, rel: 1, presence: v, flux: 0 };
  return {
    at, level: v, spectrum: Array(32).fill(v),
    ranges: { bass: range, mid: range, midHigh: range, high: range },
    onsets: [], beat: { bpm: 120, confidence: 0.5, phase: 0.25, count: 3, last: 0 }, brightness: v, intensity: v,
  };
};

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

});

describe('the background page\'s frame', () => {
  let root: HTMLElement;
  let pane: HTMLElement;
  let strip: HTMLElement;
  let focused: Mock<() => void>;
  let reported: Mock<(why: string | null) => void>;
  let bg: BackgroundPage;
  const served = { url: 'http://tpbg.localhost/xt1/index.html', served: true };
  /** The page's runtime saying it has run, as it posts to the window. */
  const ready = (f: HTMLIFrameElement) => window.dispatchEvent(new MessageEvent('message', { data: { termpaperBackground: 'ready' }, source: f.contentWindow }));
  const shown = () => document.documentElement.classList.contains('tp-background-page');

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation((cmd: string) => (cmd === 'background_page_open' ? Promise.resolve(served) : Promise.resolve()));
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
    reported = vi.fn();
    bg = new BackgroundPage(root, focused, reported);
    Object.assign(getSettings(), { backgroundColor: '#1e1e2e', backgroundImageOpacity: 100, backgroundImagePath: '' });
  });
  afterEach(() => {
    bg.apply(page({ backgroundType: 'image' }));
    setBackgroundPageShown(false);
  });

  it('is drawn in the window mode, and follows Theme live, so a page that follows prefers-color-scheme does', async () => {
    setThemeMode('light');
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    const f = frame()!;
    expect(f.style.colorScheme).toBe('light');
    setThemeMode('dark');
    expect(f.style.colorScheme).toBe('dark');
  });

  it('is sandboxed, takes no input, sits behind the panes on the background color, and lets them through once it has run', async () => {
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    expect(invoke).toHaveBeenCalledWith('background_page_open', { source: 'C:/bg/index.html', network: false, retry: false, boot: { quality: 0.5, values: {}, seed: expect.any(Number), screen: false, software: false } });
    const f = frame()!;
    expect(f.getAttribute('sandbox')).toBe(BACKGROUND_SANDBOX);
    expect(BACKGROUND_SANDBOX).toBe('allow-scripts');
    expect(f.src).toBe(served.url);
    expect(f.tabIndex).toBe(-1);
    expect(f.inert).toBe(true);
    expect(f.style.pointerEvents).toBe('none');
    // In its box, under the window's content, over the panes' area, which clips it.
    const box = f.parentElement!;
    expect(box.id).toBe(BACKGROUND_BOX_ID);
    expect(box.style.zIndex).toBe('-1');
    expect(box.style.position).toBe('fixed');
    // Clipped, and not a scroller where the engine has `clip`; scrolled anyway, put back.
    expect(['clip', 'hidden']).toContain(box.style.overflow);
    box.scrollTo = vi.fn();
    Object.defineProperty(box, 'scrollTop', { value: 40, configurable: true });
    box.dispatchEvent(new Event('scroll'));
    expect(box.scrollTo).toHaveBeenCalledWith(0, 0);
    expect(box.style.pointerEvents).toBe('none');
    expect(f.style.position).toBe('absolute');
    // Its transparent parts lie on the background color, never the desktop.
    expect(f.style.backgroundColor).toBe('rgb(30, 30, 46)');
    expect(document.body.firstElementChild).toBe(box);
    // Loaded is not enough for a page Termpaper serves (a "Not found" loads too): its runtime must say so.
    f.dispatchEvent(new Event('load'));
    expect(shown()).toBe(false);
    // Another window's message is not its page's.
    window.dispatchEvent(new MessageEvent('message', { data: { termpaperBackground: 'ready' }, source: window }));
    expect(shown()).toBe(false);
    ready(f);
    expect(shown()).toBe(true);
    expect(reported).toHaveBeenLastCalledWith(null);
    // The panes are clear; their root holds the color, once, for them and the space between them.
    expect(pane.style.backgroundColor).toBe('transparent');
    expect(strip.style.backgroundColor).toBe('transparent');
    expect(root.style.backgroundColor).toBe('rgba(30, 30, 46, 0)');
  });

  it('shows a network page in the wrapper once the wrapper has loaded (it has no runtime)', async () => {
    invoke.mockImplementation((cmd: string) => (cmd === 'background_page_open' ? Promise.resolve({ url: 'http://tpbg.localhost/nt2/', served: false }) : Promise.resolve()));
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'https://example.com/', backgroundPageNetwork: true }));
    await flush();
    frame()!.dispatchEvent(new Event('load'));
    expect(shown()).toBe(true);
  });

  it('keeps the background color over the page as the opacity leaves it', async () => {
    getSettings().backgroundImageOpacity = 25;
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    ready(frame()!);
    expect(root.style.backgroundColor).toBe('rgba(30, 30, 46, 0.75)');
    expect(pane.style.backgroundColor).toBe('transparent');
  });

  it('opens again only for another page, network access or a retry, and goes for an image', async () => {
    const s = page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' });
    bg.apply(s);
    bg.apply({ ...s });
    await flush();
    expect(invoke.mock.calls.filter(([c]) => c === 'background_page_open')).toHaveLength(1);
    bg.apply({ ...s, backgroundPageNetwork: true });
    await flush();
    expect(invoke).toHaveBeenLastCalledWith('background_page_open', { source: 'C:/bg/index.html', network: true, retry: false, boot: expect.any(Object) });
    bg.apply({ ...s, backgroundPageNetwork: true }, true);
    await flush();
    expect(invoke).toHaveBeenLastCalledWith('background_page_open', { source: 'C:/bg/index.html', network: true, retry: true, boot: expect.any(Object) });
    ready(frame()!);
    bg.apply({ ...s, backgroundType: 'image' });
    expect(frame()).toBeNull();
    expect(invoke).toHaveBeenLastCalledWith('background_page_close');
    expect(shown()).toBe(false);
    expect(pane.style.backgroundColor).toBe('rgb(30, 30, 46)');
    expect(root.style.backgroundColor).toBe('rgb(30, 30, 46)');
  });

  it('says why a page could not be opened, shows nothing, keeps the panes opaque, and drops a stale answer', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    invoke.mockImplementation((cmd: string) => (cmd === 'background_page_open' ? Promise.reject('not a file: C:/missing.html') : Promise.resolve()));
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/missing.html' }));
    await flush();
    expect(frame()).toBeNull();
    expect(reported).toHaveBeenLastCalledWith('not a file: C:/missing.html');
    expect(warn).toHaveBeenCalledWith('background', 'The background page could not be opened:', 'not a file: C:/missing.html');
    // An answer for a page asked before the last one is not shown.
    let answer: (v: typeof served) => void = () => {};
    invoke.mockImplementation((cmd: string) => (cmd === 'background_page_open' ? new Promise((r) => { answer = r; }) : Promise.resolve()));
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/a.html' }));
    const first = answer;
    bg.apply(page({ backgroundType: 'image' }));
    expect(reported).toHaveBeenLastCalledWith(null);
    first(served);
    await flush();
    expect(frame()).toBeNull();
    warn.mockRestore();
  });

  it('is made again when its frame\'s process ends, a few times a minute at most', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    for (let i = 0; i < 3; i++) {
      const before = frame();
      bg.remake();
      expect(frame()).not.toBe(before);
      expect(frame()!.src).toBe(served.url);
    }
    bg.remake();
    expect(frame()).toBeNull();
    expect(reported).toHaveBeenLastCalledWith('The page kept crashing, so it was taken away.');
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

  it('is drawn again once its window shows, even when the change is not heard', async () => {
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    vi.useFakeTimers();
    try {
      const state = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      expect(frame()!.style.display).toBe('none');
      expect(frame()!.dataset.hiddenWhy).toBe('document hidden');
      // Shown, with no visibilitychange (a new window made hidden, then shown): looked at again within a second.
      state.mockReturnValue('visible');
      vi.advanceTimersByTime(1000);
      expect(frame()!.style.display).toBe('block');
      expect(frame()!.dataset.hiddenWhy).toBe('');
      state.mockRestore();
    } finally {
      vi.useRealTimers();
    }
  });

  it('wants the system sound only while its page listens, Settings lets it and the window shows', async () => {
    const asked = () => invoke.mock.calls.filter(([c]) => c === 'background_sound').map(([, a]) => (a as { on: boolean }).on);
    const said = (f: HTMLIFrameElement, what: string) => window.dispatchEvent(new MessageEvent('message', { data: { termpaperBackground: what }, source: f.contentWindow }));
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html' }));
    await flush();
    const f = frame()!;
    const posted = vi.spyOn(f.contentWindow!, 'postMessage');
    const frameOf = soundFrame(0.25);
    // Settings off: a page that listens is given nothing, and nothing is captured.
    said(f, 'sound-wanted');
    bg.hear(frameOf);
    expect(asked()).toEqual([]);
    expect(posted).not.toHaveBeenCalledWith(expect.objectContaining({ termpaperBackground: 'sound' }), '*');
    bg.apply(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html', backgroundSound: true }));
    expect(asked()).toEqual([true]);
    bg.hear(frameOf);
    expect(posted).toHaveBeenLastCalledWith({ termpaperBackground: 'sound', ...frameOf }, '*');
    // Minimized: not wanted, and given nothing; shown again, wanted again.
    bg.setMinimized(true);
    expect(asked()).toEqual([true, false]);
    posted.mockClear();
    bg.hear(frameOf);
    expect(posted).not.toHaveBeenCalledWith(expect.objectContaining({ termpaperBackground: 'sound' }), '*');
    bg.setMinimized(false);
    expect(asked()).toEqual([true, false, true]);
    // The page stops listening, or goes: not wanted.
    said(f, 'sound-unwanted');
    expect(asked()).toEqual([true, false, true, false]);
    said(f, 'sound-wanted');
    bg.apply(page({ backgroundType: 'image', backgroundSound: true }));
    expect(asked()).toEqual([true, false, true, false, true, false]);
  });

  it('wants sound for the window while a pane\'s own page listens too, until both stop', async () => {
    const asked = () => invoke.mock.calls.filter(([c]) => c === 'background_sound').map(([, a]) => (a as { on: boolean }).on);
    const said = (f: HTMLIFrameElement, what: string) => window.dispatchEvent(new MessageEvent('message', { data: { termpaperBackground: what }, source: f.contentWindow }));
    const paneArea = document.createElement('div');
    document.body.appendChild(paneArea);
    const paneBg = new BackgroundPage(paneArea, focused, reported, document, { pane: 'p1', onShown: () => {} });
    const allowed = page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html', backgroundSound: true });
    bg.apply(allowed);
    paneBg.apply(allowed);
    await flush();
    const frames = [...document.querySelectorAll<HTMLIFrameElement>('iframe')];
    expect(frames).toHaveLength(2);
    // The pane's page listens: the window wants sound, once.
    said(frames[1]!, 'sound-wanted');
    said(frames[0]!, 'sound-wanted');
    expect(asked()).toEqual([true]);
    // Each page that listens is handed the frame.
    const posted = frames.map((f) => vi.spyOn(f.contentWindow!, 'postMessage'));
    hearSound(soundFrame(0.2));
    for (const p of posted) expect(p).toHaveBeenCalledWith(expect.objectContaining({ termpaperBackground: 'sound' }), '*');
    // One stops: still wanted; the pane goes too: not.
    said(frames[0]!, 'sound-unwanted');
    expect(asked()).toEqual([true]);
    paneBg.dispose();
    expect(asked()).toEqual([true, false]);
  });

  it('hands every page the same stamped frames: the last seconds first when the window comes to want sound, in order', async () => {
    const said = (f: HTMLIFrameElement, what: string) => window.dispatchEvent(new MessageEvent('message', { data: { termpaperBackground: what }, source: f.contentWindow }));
    const fr = (at: number) => soundFrame(at / 1e6, at);
    // The capture already runs for another window: wanting sound, this window is handed its last frames.
    let answer: (v: unknown) => void = () => {};
    invoke.mockImplementation((cmd: string) => (cmd === 'background_page_open' ? Promise.resolve(served)
      : cmd === 'background_sound' ? new Promise((r) => { answer = r; }) : Promise.resolve()));
    const paneArea = document.createElement('div');
    document.body.appendChild(paneArea);
    const paneBg = new BackgroundPage(paneArea, focused, reported, document, { pane: 'p2', onShown: () => {} });
    const allowed = page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/index.html', backgroundSound: true });
    bg.apply(allowed);
    paneBg.apply(allowed);
    await flush();
    const frames = [...document.querySelectorAll<HTMLIFrameElement>('iframe')];
    const stamps = (f: HTMLIFrameElement) => vi.mocked(f.contentWindow!.postMessage).mock.calls
      .map(([m]) => m as { termpaperBackground: string; at?: number }).filter((m) => m.termpaperBackground === 'sound').map((m) => m.at);
    for (const f of frames) vi.spyOn(f.contentWindow!, 'postMessage');
    said(frames[0]!, 'sound-wanted');
    // A live frame before the last seconds' are back: held, then given after them, in order.
    hearSound(fr(5000));
    expect(stamps(frames[0]!)).toEqual([]);
    answer([fr(1000), fr(2000), fr(3000)]);
    await flush();
    expect(stamps(frames[0]!)).toEqual([1000, 2000, 3000, 5000]);
    // A frame seen again, or older than the last given, is not given again.
    hearSound(fr(5000));
    hearSound(fr(6000));
    expect(stamps(frames[0]!)).toEqual([1000, 2000, 3000, 5000, 6000]);
    // A second page of the window that comes to listen is given what the window heard, the same frames.
    said(frames[1]!, 'sound-wanted');
    expect(stamps(frames[1]!)).toEqual([1000, 2000, 3000, 5000, 6000]);
    hearSound(fr(7000));
    expect(stamps(frames[0]!).slice(-1)).toEqual([7000]);
    expect(stamps(frames[1]!)).toEqual([1000, 2000, 3000, 5000, 6000, 7000]);
    paneBg.dispose();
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
  it('browses for a page and puts its file:// address in the field', async () => {
    const changed = vi.fn();
    const picks: (string | null)[] = ['file:///C:/Program%20Files/Termpaper/backgrounds/sky.html', null];
    invoke.mockReset();
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'pick_background_page' ? picks.shift() : []));
    const panel = new SettingsPanel(changed);
    panel.loadValues(page({ backgroundType: 'webpage' }));
    const browse = [...panel.element.querySelectorAll('button')].find((b) => b.textContent === 'Browse…')!;
    const url = panel.element.querySelector<HTMLInputElement>('input[data-setting="backgroundPageUrl"]')!;
    expect(browse.parentElement).toBe(url.parentElement);
    browse.click();
    await flush();
    expect(invoke).toHaveBeenCalledWith('pick_background_page');
    expect(url.value).toBe('file:///C:/Program%20Files/Termpaper/backgrounds/sky.html');
    expect(changed).toHaveBeenLastCalledWith('backgroundPageUrl', 'file:///C:/Program%20Files/Termpaper/backgrounds/sky.html');
    // A cancel changes nothing.
    browse.click();
    await flush();
    expect(changed).toHaveBeenCalledTimes(1);
    // Sound is off unless asked for, and shown with the page's rows.
    expect(parseSettings('{}').backgroundSound).toBe(false);
    const sound = panel.element.querySelector<HTMLInputElement>('input[data-setting="backgroundSound"]')!;
    expect(sound.checked).toBe(false);
    expect(sound.closest('[hidden]')).toBeNull();
    panel.loadValues(page({ backgroundType: 'image', backgroundSound: true }));
    expect(sound.checked).toBe(true);
    expect(sound.closest('[hidden]')).not.toBeNull();
  });

  it('says why the page is not shown under its address, with Load again', () => {
    const retry = vi.fn();
    const panel = new SettingsPanel(vi.fn(), { windowOpacity: true, backgroundRetry: retry });
    panel.loadValues(page({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg.html' }));
    const error = panel.element.querySelector<HTMLElement>('.settings-page-error')!;
    expect(error.hidden).toBe(true);
    panel.showBackgroundError('safe mode: this page was open when Termpaper last stopped without quitting');
    expect(error.hidden).toBe(false);
    expect(error.textContent).toContain('safe mode');
    // Load again on a line of its own under the reason, at the field's left edge; a long reason wraps.
    const [why, again] = [...error.children] as HTMLElement[];
    expect(why!.classList.contains('settings-error')).toBe(true);
    expect(again!.tagName).toBe('BUTTON');
    expect(again!.textContent).toBe('Load again');
    expect(error.previousElementSibling?.previousElementSibling?.querySelector('input[data-setting="backgroundPageUrl"]')).not.toBeNull();
    const css = readFileSync(resolve(__dirname, '../src/styles/settings.css'), 'utf8');
    expect(css).toMatch(/\.settings-page-error \{ display: flex; flex-direction: column; align-items: flex-start;/);
    expect(css).toMatch(/\.settings-error \{[^}]*overflow-wrap: anywhere;/);
    panel.showBackgroundError('not a file: ' + 'C:/a/very/long/path/'.repeat(12) + 'index.html');
    expect(why!.textContent).toContain('index.html');
    error.querySelector('button')!.click();
    expect(retry).toHaveBeenCalledOnce();
    panel.showBackgroundError(null);
    expect(error.hidden).toBe(true);
  });
});

describe('the part of a screen space page a window shows', () => {
  const place = { left: -1000, top: -200, width: 3840, height: 1080, scale: 1, capped: false };
  it("is the box over the panes, in the page's CSS px", () => {
    expect(visiblePart({ left: 10, top: 40, width: 800, height: 600 }, place)).toEqual({ x: 1010, y: 240, w: 800, h: 600 });
  });
  it("is in the page's own px where it is scaled, rounded outward, and cut to the page", () => {
    expect(visiblePart({ left: 0.5, top: 0, width: 101, height: 50 }, { ...place, left: 0, top: 0, scale: 0.5 })).toEqual({ x: 1, y: 0, w: 202, h: 100 });
    expect(visiblePart({ left: -50, top: 0, width: 100, height: 100 }, { ...place, left: 0, top: 0 })).toEqual({ x: 0, y: 0, w: 50, h: 100 });
  });
  it('is none (the whole page) where the window shows all of it', () => {
    expect(visiblePart({ left: 0, top: 0, width: 3840, height: 1080 }, { ...place, left: 0, top: 0 })).toBeNull();
  });
});
