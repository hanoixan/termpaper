import { spawnSync } from 'node:child_process';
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
  'sky-through-the-screen', 'murmuration', 'night-city-flight', 'fractal-flight', 'gyroid', 'plant',
  'aquarium', 'firefly-meadow', 'aurora-field', 'topologica', 'swarm-surface', 'phosphor-tunnel',
  'oscilloscope', 'brick-breaker', 'vector-shooter', 'storm-behind-the-trees', 'paper-flight', 'gradient',
  'ant-farm', 'civilization',
  // Not installed (not in ship.json): the page docs/backgrounds.md walks through, kept to the same rules.
  'starter',
];
const page = (name: string) => readFileSync(resolve(dir, `${name}.html`), 'utf8');
const kit = readFileSync(resolve(__dirname, '../scripts/backgrounds/kit.js'), 'utf8').replace(/\r\n/g, '\n').trimEnd();

describe('the GPU backgrounds', () => {
  it('are the twenty pages and the starter, and nothing else', () => {
    expect(readdirSync(dir).filter((n) => n !== 'README.html' && n !== 'ship.json').sort()).toEqual(PAGES.map((p) => `${p}.html`).sort());
  });

  it('say in ship.json which of them the installers ship, each one there (src-tauri/src/ship_backgrounds.rs)', () => {
    const list = JSON.parse(readFileSync(resolve(dir, 'ship.json'), 'utf8')) as { comment: string; ship: string[] };
    expect(Object.keys(list).sort()).toEqual(['comment', 'ship']);
    expect(list.comment).toMatch(/README\.html/);
    expect(new Set(list.ship).size).toBe(list.ship.length);
    for (const name of list.ship) expect(readdirSync(dir)).toContain(name);
  });

  it('come with their guide, README.html, made from docs/backgrounds.md (scripts/backgrounds/readme.mjs)', () => {
    const run = spawnSync(process.execPath, [resolve(__dirname, '../scripts/backgrounds/readme.mjs'), '--check'], { encoding: 'utf8' });
    expect(run.stderr).toBe('');
    expect(run.status).toBe(0);
  });

  it.each(PAGES)('%s is one self-contained page, with the kit, under its frame rate cap', (name) => {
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
    // Its size is the quality's scale of the window's device pixels; a page drawn on a fixed grid of its
    // own (`lines`) is a pixelated one.
    if (/\blines: \d+/.test(start)) expect(/\bpixelated: true/.test(start)).toBe(true);
    expect(/\bstill: '[^']+'/.test(start)).toBe(true);
  });

  it.each(PAGES)('%s keeps the rules (docs/termpaper-usage.md): no clock but the kit\'s, no randomness but the seed\'s, time as phases', (name) => {
    const html = page(name);
    const own = html.slice(html.indexOf('// ---- end of the kit ----'));
    expect(own).not.toMatch(/Math\.random|Date\.now\(|performance\.now\(|new Date\(\)/);
    // Shaders are given time as phases, never as a large number.
    expect(own).not.toMatch(/\buTime\b/);
    // Every page has Sound strength (and Quality, which Termpaper gives every page), each followed live.
    const manifest = JSON.parse(/<script type="application\/termpaper-params">([\s\S]*?)<\/script>/.exec(html)![1]!) as { id: string; live?: boolean }[];
    expect(manifest.map((m) => m.id)).toContain('sound');
    expect(manifest.every((m) => m.live)).toBe(true);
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

describe('the kit', () => {
  const load = (search: string, given: unknown, declared = '') => {
    window.history.replaceState(null, '', `/page.html${search}`);
    document.head.innerHTML = declared ? `<script type="application/termpaper-params">${declared}</script>` : '';
    const changes: ((p: unknown) => void)[] = [];
    (window as unknown as Record<string, unknown>).termpaperParams = given ? { get: () => given, onChange: (f: (p: unknown) => void) => changes.push(f) } : undefined;
    const kit = new Function(`${kit_}\nreturn Kit;`)() as {
      num: (n: string, f: number) => number; param: (n: string, f?: unknown) => unknown; has: (n: string) => boolean;
      rand: (s: number, ...k: unknown[]) => number; now: () => number; seed: number; quality: number;
    };
    return { kit, change: (p: unknown) => { for (const f of changes) f(p); } };
  };
  const kit_ = kit;
  afterEach(() => {
    window.history.replaceState(null, '', '/');
    document.head.innerHTML = '';
    delete (window as unknown as Record<string, unknown>).termpaperParams;
  });

  it('takes a saved setting over the query, and the query over the page\'s default', () => {
    const declared = '[{"id":"deg","label":"Facing","type":"range","min":0,"max":359,"default":180},{"id":"alt","label":"Alt","type":"range","min":0,"max":90,"default":22}]';
    const { kit, change } = load('?deg=90&alt=40', { quality: 0.3, seed: 7, values: { deg: 45 } }, declared);
    expect(kit.num('deg', 0)).toBe(45);
    expect(kit.num('alt', 0)).toBe(40);
    expect(kit.has('deg') && kit.has('alt') && !kit.has('fov')).toBe(true);
    expect(kit.quality).toBe(0.3);
    expect(kit.seed).toBe(7);
    change({ quality: 0.9, seed: 8, values: {} });
    expect(kit.num('deg', 0)).toBe(90);
    expect(kit.quality).toBe(0.9);
    const bare = load('', null, declared).kit;
    expect(bare.num('deg', 0)).toBe(180);
    expect(bare.seed).toBe(413);
    expect(bare.quality).toBe(0.5);
  });

  it('gives a stateless random by seed and keys, and the exact local time, or the forced one', () => {
    const { kit } = load('?t=2026-06-21T12:00:00Z', null);
    expect(kit.rand(1, 'a', 2)).toBe(kit.rand(1, 'a', 2));
    expect(kit.rand(1, 'a', 2)).not.toBe(kit.rand(2, 'a', 2));
    expect(kit.rand(1, 'a', 2)).not.toBe(kit.rand(1, 'a', 3));
    const many = Array.from({ length: 2000 }, (_, i) => kit.rand(413, i));
    expect(Math.min(...many)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...many)).toBeLessThan(1);
    expect(Math.abs(many.reduce((a, b) => a + b, 0) / many.length - 0.5)).toBeLessThan(0.03);
    const utc = Date.UTC(2026, 5, 21, 12);
    expect(kit.now()).toBe(utc - new Date(utc).getTimezoneOffset() * 60000);
    const live = load('', null).kit;
    expect(Math.abs(live.now() - (Date.now() - new Date().getTimezoneOffset() * 60000))).toBeLessThan(1000);
  });
});
