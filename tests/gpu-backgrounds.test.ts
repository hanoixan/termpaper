import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The GPU backgrounds installed with Termpaper (backgrounds/, Tauri's resources): each one
 * self-contained page, carrying the kit (scripts/backgrounds/kit.js), cheap by its caps, and the sky's
 * ephemeris where the sky really is. The harness check (harness/checks/gpu-backgrounds.json) runs them.
 */
const dir = resolve(__dirname, '../backgrounds');
const PAGES = [
  'sky-through-the-screen', 'murmuration', 'night-city-flight', 'fractal-flight', 'gyroid', 'growing-garden',
  'kelp-reef', 'firefly-meadow', 'aurora-field', 'fractal-forest', 'swarm-surface', 'phosphor-tunnel',
  'oscilloscope', 'brick-breaker', 'vector-shooter', 'storm-behind-the-trees', 'paper-flight',
];
const SOUND = ['murmuration', 'night-city-flight', 'gyroid', 'aurora-field', 'oscilloscope', 'storm-behind-the-trees'];
const page = (name: string) => readFileSync(resolve(dir, `${name}.html`), 'utf8');
const kit = readFileSync(resolve(__dirname, '../scripts/backgrounds/kit.js'), 'utf8').replace(/\r\n/g, '\n').trimEnd();

describe('the GPU backgrounds', () => {
  it('are the seventeen pages, and nothing else', () => {
    expect(readdirSync(dir).sort()).toEqual(PAGES.map((p) => `${p}.html`).sort());
  });

  it.each(PAGES)('%s is one self-contained page, with the kit, under its caps', (name) => {
    const html = page(name);
    expect(html.startsWith('<!doctype html>')).toBe(true);
    expect(html).toMatch(/<title>[^<]+<\/title>/);
    expect(html).toMatch(/<meta name="description" content="[^"]+">/);
    // Nothing from elsewhere: no files, no network.
    expect(html).not.toMatch(/\s(src|href)\s*=/i);
    expect(html).not.toMatch(/https?:\/\//i);
    expect(html).not.toMatch(/\b(fetch|XMLHttpRequest|WebSocket|EventSource|importScripts|localStorage)\b|\bimport\(/);
    // The kit as it is, and one WebGL2 context (the kit's).
    const begin = html.indexOf('// ---- Termpaper background kit');
    const end = html.indexOf('// ---- end of the kit ----') + '// ---- end of the kit ----'.length;
    expect(html.slice(begin, end)).toBe(kit);
    expect(html.match(/getContext\(/g)).toHaveLength(1);
    const start = html.slice(html.indexOf('Kit.start({'));
    expect(start).toContain(`name: '${name}'`);
    const fps = Number(/\bfps: (\d+)/.exec(start)?.[1]);
    expect(fps).toBeGreaterThan(0);
    expect(fps).toBeLessThanOrEqual(30);
    const pixels = /\bpixels: (\d+) \* (\d+)/.exec(start);
    const lines = /\blines: (\w+)/.exec(start);
    expect(pixels || lines).toBeTruthy();
    if (pixels) expect(Number(pixels[1]) * Number(pixels[2])).toBeLessThanOrEqual(640 * 360);
    expect(/\bstill: '[^']+'/.test(start)).toBe(true);
    expect(/\bsound: true/.test(start)).toBe(SOUND.includes(name));
  });

  it('kits are what scripts/backgrounds/sync-kit.mjs puts in', () => {
    for (const name of PAGES) expect(page(name).includes(kit)).toBe(true);
  });
});

describe('a page with no WebGL2', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    window.history.replaceState(null, '', '/');
    document.body.innerHTML = '';
    document.documentElement.removeAttribute('style');
    delete document.documentElement.dataset.background;
    delete document.documentElement.dataset.error;
  });

  it.each(PAGES)('%s shows its still picture and says so', (name) => {
    // No canvas context here (jsdom's has none): the page's script, run in this window, as a page
    // whose engine has no WebGL2.
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    window.history.replaceState(null, '', '/page.html?fps=5');
    const html = page(name);
    const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));
    new Function(script)();
    const info = (window as unknown as { termpaperInfo: () => { page: string; gl: string; error: string | null; fps: number } }).termpaperInfo();
    expect(info.page).toBe(name);
    expect(info.gl).toBe('none');
    expect(info.error).toBe('no WebGL2');
    expect(info.fps).toBe(5);
    expect(document.documentElement.dataset.background).toBe('none');
    expect(document.documentElement.style.background).not.toBe('');
    expect(document.querySelector('canvas')?.style.display).toBe('none');
  });
});

describe('the sky through the screen', () => {
  const html = page('sky-through-the-screen');
  const code = html.slice(html.indexOf('const RAD = Math.PI / 180;'), html.indexOf('// The bright stars'));
  const sky = (lat: number, lon: number) => new Function('LAT', 'LON', `${code}; return { ephemeris, horizonToEq, toHorizon, altAz, refracted, RAD };`)(lat, lon) as {
    ephemeris: (ms: number) => { sun: number[]; moon: number[]; parallax: number; gmst: number; planets: { name: string; eq: number[] }[] };
    horizonToEq: (gmst: number) => number[][];
    toHorizon: (m: number[][], q: number[]) => number[];
    altAz: (h: number[]) => { alt: number; az: number };
    RAD: number;
  };
  const apart = (a: number[], b: number[]) => Math.acos(Math.min(1, a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!)) * 180 / Math.PI;

  it('puts the sun where it is: high in the south at a midsummer noon in London', () => {
    const s = sky(51.5, 0);
    const e = s.ephemeris(Date.UTC(2026, 5, 21, 12, 0));
    const sun = s.altAz(s.toHorizon(s.horizonToEq(e.gmst), e.sun));
    expect(sun.alt).toBeCloseTo(61.9, 0);
    expect(Math.abs(sun.az - 180)).toBeLessThan(1.5);
  });

  it('covers the sun with the moon, seen from Dallas, at the 2024 eclipse', () => {
    const s = sky(32.78, -96.8);
    const e = s.ephemeris(Date.UTC(2024, 3, 8, 18, 42));
    const m = s.horizonToEq(e.gmst);
    const sun = s.altAz(s.toHorizon(m, e.sun));
    const moon = s.altAz(s.toHorizon(m, e.moon));
    moon.alt -= e.parallax * Math.cos(moon.alt * s.RAD);
    expect(Math.abs(sun.alt - moon.alt)).toBeLessThan(0.4);
    expect(Math.abs(sun.az - moon.az) * Math.cos(sun.alt * s.RAD)).toBeLessThan(0.4);
  });

  it('brings Jupiter and Saturn within a fifth of a degree at their 2020 conjunction', () => {
    const s = sky(0, 0);
    const e = s.ephemeris(Date.UTC(2020, 11, 21, 18, 0));
    const of = (n: string) => e.planets.find((p) => p.name === n)!.eq;
    expect(apart(of('jupiter'), of('saturn'))).toBeLessThan(0.2);
  });

  it('opposes the moon to the sun at the full moon of March 2025', () => {
    const s = sky(0, 0);
    const e = s.ephemeris(Date.UTC(2025, 2, 14, 6, 55));
    expect(apart(e.sun, e.moon)).toBeGreaterThan(179);
  });
});
