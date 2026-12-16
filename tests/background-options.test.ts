import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { clockAnchor, DEFAULT_QUALITY, forgetManifest, logPositionOf, logValueAt, mergePageOptions, optionsOf, PageOptionsArea, parseManifest, parsePageOptionsMap, removedPage, SCREEN_SPACE_SEED, withoutRemoved, seedOf, withOptions, type PageOptions } from '../src/background-options';
import { BACKGROUND_FRAME_ID, BackgroundPage, paramsFor } from '../src/background-page';
import { parseSettings, type Settings } from '../src/settings';
import { paneSettings } from '../src/pane-backdrop';
import { parsePaneBackground } from '../src/layout';

const flush = () => new Promise((r) => setTimeout(r, 0));
const settings = (over: Partial<Settings>): Settings => ({ ...parseSettings('{}'), ...over });

describe('a background page\'s options', () => {
  it('are kept per address, and only what holds', () => {
    expect(parseSettings('{}').backgroundPageOptions).toEqual({});
    const map = parsePageOptionsMap({
      'C:/bg/sky.html': { quality: 3, values: { lat: 51.5, on: true, name: 'x', '9no': 1, bad: { x: 1 } } },
      'C:/bg/empty.html': { values: {} },
      '  ': { quality: 0.5 },
      'C:/bg/list.html': [1, 2],
    });
    expect(map).toEqual({ 'C:/bg/sky.html': { quality: 1, values: { lat: 51.5, on: true, name: 'x' } } });
    expect(parseSettings(JSON.stringify({ backgroundPageOptions: map })).backgroundPageOptions).toEqual(map);
    expect(optionsOf(map, ' C:/bg/sky.html ')).toEqual(map['C:/bg/sky.html']);
    expect(optionsOf(map, 'C:/bg/other.html')).toEqual({});
    const next = withOptions(map, 'C:/bg/other.html', { quality: 0.2 });
    expect(next['C:/bg/other.html']).toEqual({ quality: 0.2 });
    expect(withOptions(next, 'C:/bg/other.html', {})['C:/bg/other.html']).toBeUndefined();
  });

  it('of a pane fall back to the window\'s, per address and per value', () => {
    const window: Record<string, PageOptions> = { a: { quality: 0.3, values: { lat: 1, lon: 2 } }, b: { quality: 0.9 } };
    const merged = mergePageOptions(window, { a: { values: { lon: 5 } }, c: { quality: 0.1 } });
    expect(merged).toEqual({ a: { quality: 0.3, values: { lat: 1, lon: 5 } }, b: { quality: 0.9 }, c: { quality: 0.1, values: {} } });
    expect(mergePageOptions(window, undefined)).toBe(window);
    // Kept with the pane, and in its settings.
    const own = parsePaneBackground({ pageUrl: 'a', pageOptions: { a: { quality: 0.7 } } })!;
    expect(own.pageOptions).toEqual({ a: { quality: 0.7 } });
    expect(paneSettings(settings({ backgroundPageOptions: window }), own).backgroundPageOptions.a).toEqual({ quality: 0.7, values: { lat: 1, lon: 2 } });
  });

  it('have a seed of the window\'s, 413 in screen space, and a pane\'s own mixed in', () => {
    expect(seedOf('main', null, false)).toBe(seedOf('main', null, false));
    expect(seedOf('main', null, false)).not.toBe(seedOf('termpaper-1', null, false));
    expect(seedOf('main', null, true)).toBe(SCREEN_SPACE_SEED);
    expect(seedOf('termpaper-1', null, true)).toBe(413);
    expect(seedOf('main', 'p1', false)).not.toBe(seedOf('main', null, false));
    expect(seedOf('main', 'p1', false)).not.toBe(seedOf('main', 'p2', false));
    expect(seedOf('main', 'p1', true)).toBe(413);
    for (const s of [seedOf('main', null, false), seedOf('x', 'y', false)]) expect(s >>> 0).toBe(s);
  });

  it('declared by a page are read as they hold', () => {
    const params = parseManifest([
      { id: 'lat', label: 'Latitude', type: 'range', min: -90, max: 90, step: 0.01 },
      { id: 'shape', label: 'Shape', type: 'choice', options: ['a', { value: 'b', label: 'Bee' }], default: 'b' },
      { id: 'tint', label: 'Tint', type: 'color', default: '#ff0000' },
      { id: 'on', label: 'On', type: 'switch', default: true, live: true },
      { id: 'lat', label: 'Twice', type: 'switch' },
      { id: 'bad range', label: 'x', type: 'range', min: 1, max: 0 },
      { id: 'flat', label: 'Flat', type: 'range', min: 1, max: 1 },
      { id: 'what', label: 'What', type: 'text' },
      { id: 'none', label: 'None', type: 'choice', options: [] },
      'nonsense',
    ]);
    expect(params.map((p) => p.id)).toEqual(['lat', 'shape', 'tint', 'on']);
    expect(params[1]!.options).toEqual([{ value: 'a', label: 'a' }, { value: 'b', label: 'Bee' }]);
    expect(params[2]!.type).toBe('color');
    expect(params[3]!.live).toBe(true);
    expect(parseManifest(null)).toEqual([]);
  });
});

describe('the page options area', () => {
  let saved: Record<string, PageOptions>;
  beforeEach(() => {
    invoke.mockReset();
    saved = {};
    forgetManifest('C:/bg/sky.html');
  });

  it('shows Quality and the page\'s settings, and saves them for the address', async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'background_page_manifest'
      ? [{ id: 'deg', label: 'Facing', type: 'range', min: 0, max: 359, step: 1, default: 180 }, { id: 'night', label: 'Night', type: 'switch' }]
      : null));
    const area = new PageOptionsArea((address, o) => { saved = withOptions(saved, address, o); }, (address) => optionsOf(saved, address));
    document.body.appendChild(area.element);
    area.show('C:/bg/sky.html');
    await flush();
    await flush();
    expect(invoke).toHaveBeenCalledWith('background_page_manifest', { source: 'C:/bg/sky.html' });
    const input = (id: string) => area.element.querySelector<HTMLInputElement>(`input[data-page-option="${id}"]`)!;
    expect(Number(input('quality').value)).toBe(DEFAULT_QUALITY);
    expect(Number(input('deg').value)).toBe(180);
    input('quality').value = '0.25';
    input('quality').dispatchEvent(new Event('input'));
    input('deg').value = '90';
    input('deg').dispatchEvent(new Event('input'));
    input('night').checked = true;
    input('night').dispatchEvent(new Event('change'));
    expect(saved['C:/bg/sky.html']).toEqual({ quality: 0.25, values: { deg: 90, night: true } });
    // Its Default takes the saved value away; the manifest is read once.
    area.show('C:/bg/sky.html');
    area.element.querySelector<HTMLButtonElement>('[data-page-option="night"] button')!.click();
    expect(saved['C:/bg/sky.html']).toEqual({ quality: 0.25, values: { deg: 90 } });
    expect(invoke.mock.calls.filter(([c]) => c === 'background_page_manifest')).toHaveLength(1);
    area.element.remove();
  });

  it('keeps an open choice while the panel is shown again unchanged (the window\'s focus going to its list), so a pick other than the first is saved', async () => {
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'background_page_manifest'
      ? [{ id: 'mode', label: 'Pattern', type: 'choice', options: [{ value: 'xy', label: 'X-Y figure' }, { value: 'wave', label: 'Waveform' }, { value: 'knot', label: 'Lissajous knot' }], default: 'xy', live: true },
        { id: 'tint', label: 'Tint', type: 'color' }]
      : null));
    const area = new PageOptionsArea((address, o) => { saved = withOptions(saved, address, o); }, (address) => optionsOf(saved, address));
    document.body.appendChild(area.element);
    area.show('C:/bg/sky.html');
    await flush();
    await flush();
    const select = area.element.querySelector<HTMLSelectElement>('select[data-page-option="mode"]')!;
    const color = area.element.querySelector<HTMLInputElement>('input[data-page-option="tint"]')!;
    expect(select.value).toBe('xy');
    // Its list opens: on KDE the window loses its focus to it, and Settings is shown again with nothing
    // changed (as at every change of the window's focus). The open list and the color's dialog stay.
    select.focus();
    area.show('C:/bg/sky.html');
    area.show('C:/bg/sky.html');
    expect(select.isConnected).toBe(true);
    expect(color.isConnected).toBe(true);
    select.value = 'knot';
    select.dispatchEvent(new Event('change'));
    expect(saved['C:/bg/sky.html']).toEqual({ values: { mode: 'knot' } });
    // The change saved, the area shows it.
    area.show('C:/bg/sky.html');
    expect(area.element.querySelector<HTMLSelectElement>('select[data-page-option="mode"]')!.value).toBe('knot');
    area.element.remove();
  });

  it('shows the address\'s own value while none is saved, and the window\'s in a pane', async () => {
    forgetManifest('C:/bg/sky.html?deg=45');
    invoke.mockImplementation(() => Promise.resolve([{ id: 'deg', label: 'Facing', type: 'range', min: 0, max: 359, step: 1, default: 180 }, { id: 'fov', label: 'Fov', type: 'range', min: 10, max: 120, step: 1, default: 55 }]));
    const area = new PageOptionsArea(() => {}, () => ({}), () => ({ quality: 0.2, values: { fov: 30 } }));
    area.show('C:/bg/sky.html?deg=45');
    await flush();
    await flush();
    const text = area.element.textContent ?? '';
    expect(text).toContain('Facing45 (from the address)');
    expect(text).toContain("Fov30 (the window's)");
    expect(text).toContain("Quality20% (the window's)");
  });
});

describe('a page\'s params', () => {
  afterEach(() => { document.body.innerHTML = ''; });

  it('are its options for the address, with its seed', () => {
    const s = settings({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/sky.html', backgroundPageOptions: { 'C:/bg/sky.html': { quality: 0.3, values: { lat: 10 } } } });
    expect(paramsFor(s, 'C:/bg/sky.html', null, 'main')).toEqual({ quality: 0.3, values: { lat: 10 }, seed: seedOf('main', null, false), screen: false, software: false });
    expect(paramsFor(s, 'C:/bg/other.html', 'p', 'main')).toEqual({ quality: DEFAULT_QUALITY, values: {}, seed: seedOf('main', 'p', false), screen: false, software: false });
    expect(paramsFor({ ...s, backgroundSoftwareGl: true }, 'C:/bg/sky.html', null, 'main').software).toBe(true);
    expect(paramsFor({ ...s, backgroundScreenSpace: true }, 'C:/bg/sky.html', 'p', 'main').seed).toBe(413);
  });

  it('start the page, and reach it as they change, a setting it reads at start loading it again', async () => {
    invoke.mockReset();
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'background_page_open' ? { url: 'http://tpbg.localhost/x/sky.html', served: true } : null));
    const root = document.createElement('div');
    document.body.appendChild(root);
    const bg = new BackgroundPage(root, () => {});
    const at = (o: PageOptions) => settings({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/sky.html', backgroundPageOptions: { 'C:/bg/sky.html': o } });
    bg.apply(at({ quality: 0.5 }));
    await flush();
    const opens = () => invoke.mock.calls.filter(([c]) => c === 'background_page_open');
    expect(opens()).toHaveLength(1);
    expect((opens()[0]![1] as { boot: { quality: number } }).boot.quality).toBe(0.5);
    const frame = document.getElementById(BACKGROUND_FRAME_ID) as HTMLIFrameElement;
    const posted = vi.spyOn(frame.contentWindow!, 'postMessage');
    bg.apply(at({ quality: 0.8 }));
    expect(posted).toHaveBeenCalledWith({ termpaperBackground: 'params', params: expect.objectContaining({ quality: 0.8 }) }, '*');
    expect(opens()).toHaveLength(1);
    // A setting (the manifest not read: read at start) loads the page again with it.
    bg.apply(at({ quality: 0.8, values: { lat: 3 } }));
    await flush();
    expect(opens()).toHaveLength(2);
    expect((opens()[1]![1] as { boot: { values: Record<string, number> } }).boot.values).toEqual({ lat: 3 });
    // Animate without a GPU is read at start too: a change loads the page again with it.
    bg.apply({ ...at({ quality: 0.8, values: { lat: 3 } }), backgroundSoftwareGl: true });
    await flush();
    expect(opens()).toHaveLength(3);
    expect((opens()[2]![1] as { boot: { software: boolean } }).boot.software).toBe(true);
    bg.apply(settings({ backgroundType: 'image' }));
  });

  it('are told to the page once it runs, even those it was opened with', async () => {
    // Two opens of one page in flight (an address, then a value it reads at start) leave the runtime with
    // whichever start the Rust side wrote last: the oscilloscope ran with no pattern (2026-12-15).
    invoke.mockReset();
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'background_page_open' ? { url: 'http://tpbg.localhost/x/scope.html', served: true } : null));
    const root = document.createElement('div');
    document.body.appendChild(root);
    const bg = new BackgroundPage(root, () => {});
    bg.apply(settings({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/scope.html', backgroundPageOptions: { 'C:/bg/scope.html': { values: { mode: 'spectrum' } } } }));
    await flush();
    const frame = document.getElementById(BACKGROUND_FRAME_ID) as HTMLIFrameElement;
    const posted = vi.spyOn(frame.contentWindow!, 'postMessage');
    window.dispatchEvent(new MessageEvent('message', { data: { termpaperBackground: 'ready' }, source: frame.contentWindow }));
    expect(posted).toHaveBeenCalledWith({ termpaperBackground: 'params', params: expect.objectContaining({ values: { mode: 'spectrum' } }) }, '*');
    bg.apply(settings({ backgroundType: 'image' }));
  });

  it("follow a live clock's rate and its anchors without loading the page again", async () => {
    invoke.mockReset();
    forgetManifest('C:/bg/plant.html');
    invoke.mockImplementation((cmd: string) => Promise.resolve(cmd === 'background_page_open' ? { url: 'http://tpbg.localhost/x/plant.html', served: true }
      : cmd === 'background_page_manifest' ? [{ id: 'rate', label: 'Rate', type: 'range', min: 1, max: 100000, scale: 'log', live: true, clock: true }] : null));
    // The manifest read (as Page settings read it).
    const area = new PageOptionsArea(() => {}, () => ({}));
    area.show('C:/bg/plant.html');
    await flush();
    await flush();
    const root = document.createElement('div');
    document.body.appendChild(root);
    const bg = new BackgroundPage(root, () => {});
    const at = (values: Record<string, number>) => settings({ backgroundType: 'webpage', backgroundPageUrl: 'C:/bg/plant.html', backgroundPageOptions: { 'C:/bg/plant.html': { values } } });
    bg.apply(at({ rate: 60 }));
    await flush();
    const opens = () => invoke.mock.calls.filter(([c]) => c === 'background_page_open');
    expect(opens()).toHaveLength(1);
    bg.apply(at({ rate: 10000, 'rate-t0': 1_000_000, 'rate-c0': 60_000 }));
    await flush();
    expect(opens()).toHaveLength(1);
    bg.apply(settings({ backgroundType: 'image' }));
  });
});

describe('a logarithmic range', () => {
  const rate = { min: 1, max: 100000, stops: [1, 10, 60, 300, 1000, 10000, 100000] };
  it('puts its stops at even steps along the slider, and each stop at its own position again', () => {
    for (const [i, v] of rate.stops.entries()) {
      const pos = logPositionOf(rate, v);
      expect(pos).toBe(Math.round(i / 6 * 1000));
      expect(logValueAt(rate, pos)).toBe(v);
    }
    expect(logValueAt(rate, 0)).toBe(1);
    expect(logValueAt(rate, 1000)).toBe(100000);
  });
  it('is even in the logarithm between stops, three significant figures, and never goes back', () => {
    // Halfway from 1000 to 10000 is their geometric mean.
    expect(logValueAt(rate, 750)).toBe(3160);
    let last = 0;
    for (let pos = 0; pos <= 1000; pos++) { const v = logValueAt(rate, pos); expect(v).toBeGreaterThanOrEqual(last); last = v; }
    expect(logValueAt({ min: 1, max: 100 }, 500)).toBe(10);
  });
  it('is read from a manifest with its stops and its clock', () => {
    const [p, q] = parseManifest([
      { id: 'rate', label: 'Rate', type: 'range', min: 1, max: 100000, scale: 'log', stops: [1, 10, 100000], clock: true },
      { id: 'bad', label: 'Bad', type: 'range', min: 0, max: 10, scale: 'log', stops: [5, 1] },
    ]);
    expect(p).toMatchObject({ scale: 'log', stops: [1, 10, 100000], clock: true });
    expect(q!.scale).toBeUndefined();
  });
});

describe("a clock's rate", () => {
  it('keeps the clock where it is at a change: its time at the old rate the new start', () => {
    const first = clockAnchor('rate', {}, 60, 1_000_000);
    expect(first).toEqual({ 'rate-t0': 1_000_000, 'rate-c0': 1000 * 60 });
    const clock = (v: Record<string, number>, r: number, at: number) => v['rate-c0']! + (at - v['rate-t0']!) / 1000 * r;
    // The clock just before the change (old rate) and just after (new rate, new anchor) agree.
    const second = clockAnchor('rate', first, 60, 1_005_000);
    expect(clock(second, 10000, 1_005_000)).toBeCloseTo(clock(first, 60, 1_005_000), 9);
    expect(clock(second, 10000, 1_006_000) - clock(second, 10000, 1_005_000)).toBe(10000);
  });
});

describe("the installed pages that were removed", () => {
  const dir = 'file:///C:/Program%20Files/Termpaper/backgrounds/';
  it("are known by their addresses in a backgrounds folder, whatever the query, and nothing else is", () => {
    expect(removedPage(`${dir}fractal-forest.html?season=autumn`)).toBe(true);
    expect(removedPage('/usr/lib/Termpaper/backgrounds/kelp-reef.html#x')).toBe(true);
    expect(removedPage(`${dir}growing-garden.html`)).toBe(true);
    expect(removedPage('C:\\Program Files\\Termpaper\\backgrounds\\kelp-reef.html')).toBe(true);
    expect(removedPage(`${dir}gyroid.html`)).toBe(false);
    expect(removedPage('file:///C:/mine/kelp-reef.html')).toBe(false);
  });
  it("have what was saved for them dropped as the settings are read, their address left as it is", () => {
    const s = parseSettings(JSON.stringify({ backgroundPageUrl: `${dir}fractal-forest.html`, backgroundPageOptions: { [`${dir}fractal-forest.html`]: { quality: 0.7 }, [`${dir}gyroid.html`]: { quality: 0.3 } } }));
    expect(s.backgroundPageUrl).toBe(`${dir}fractal-forest.html`);
    expect(s.backgroundPageOptions).toEqual({ [`${dir}gyroid.html`]: { quality: 0.3 } });
    expect(withoutRemoved({ [`${dir}kelp-reef.html`]: { quality: 0.2 } })).toEqual({});
  });
});
