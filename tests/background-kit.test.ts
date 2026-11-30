import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The background pages' kit (scripts/backgrounds/kit.js): its sound (onsets judged against the other bands,
 * slow gates, envelopes that end within 10 s) and the rule that a frame is a pure function of its inputs.
 */
const source = readFileSync(resolve(__dirname, '../scripts/backgrounds/kit.js'), 'utf8');

interface Onset { t: number; group: string; strength: number; pan: number }
interface Kit {
  onsets: (frames: { at: number; bands: number[] }[]) => Onset[];
  env: {
    push: (age: number, shape?: { rise?: number; life?: number; rock?: number }) => number;
    flash: (age: number, half?: number, life?: number) => number;
  };
  start: (o: Record<string, unknown>) => void;
  starsAt: (at: number, seed: number) => number[] & { lift: number[] };
  amountOf: (strength: number) => number;
}

const load = (search = ''): Kit => {
  window.history.replaceState(null, '', `/page.html${search}`);
  return new Function(`${source}\nreturn Kit;`)() as Kit;
};

/** A seeded number stream for the made-up spectra. */
const numbers = (seed: number) => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 4294967296;
};

/** Frames 33 ms apart for `seconds`, each band from `band(i, t)`. */
const frames = (seconds: number, band: (i: number, t: number) => number) => {
  const out: { at: number; bands: number[] }[] = [];
  for (let t = 0; t < seconds; t += 1 / 30) out.push({ at: 1_000_000 + Math.round(t * 1000), bands: Array.from({ length: 32 }, (_, i) => band(i, t)) });
  return out;
};

afterEach(() => {
  window.history.replaceState(null, '', '/');
  vi.restoreAllMocks();
});

describe('the kit\'s sound', () => {
  it('takes Sound strength in equal ratios: each step the same factor, 0 none and 1 all', () => {
    const kit = load();
    expect(kit.amountOf(0)).toBe(0);
    expect(kit.amountOf(1)).toBe(1);
    // Each 0.1 of the setting is the same ratio (3 dB), wherever it is, so the top half is not wasted.
    const ratio = (a: number, b: number) => kit.amountOf(b) / kit.amountOf(a);
    for (const s of [0.1, 0.3, 0.5, 0.8]) expect(ratio(s, s + 0.1)).toBeCloseTo(ratio(0.9, 1), 6);
    expect(20 * Math.log10(ratio(0.9, 1))).toBeCloseTo(3, 6);
    expect(kit.amountOf(0.5)).toBeLessThan(0.2);
    expect(kit.amountOf(0.05)).toBeGreaterThan(0);
  });

  it('finds no onset in white noise, whatever its level and however it changes', () => {
    const kit = load();
    const r = numbers(3);
    // Silence, then noise stepping through levels every 1.5 s (quiet, loud, very loud, back), each band a
    // little off the others as a measured spectrum is.
    const levels = [0, 0.15, 0.45, 0.95, 0.3, 0.7, 0.05, 0.6];
    const noise = frames(12, (_, t) => {
      const level = levels[Math.min(levels.length - 1, Math.floor(t / 1.5))]!;
      return Math.max(0, Math.min(1, level + (r() - 0.5) * 0.06));
    });
    expect(kit.onsets(noise)).toEqual([]);
  });

  it('finds an isolated kick as one low onset, and a hat as a high one', () => {
    const kit = load();
    const r = numbers(5);
    const music = frames(4, (i, t) => {
      const base = 0.35 + (r() - 0.5) * 0.04;
      const kick = t >= 1.5 && i < 8 ? 0.5 * Math.exp(-(t - 1.5) * 6) : 0;
      const hat = t >= 3 && i >= 20 ? 0.45 * Math.exp(-(t - 3) * 10) : 0;
      return Math.min(1, base + kick + hat);
    });
    const found = kit.onsets(music);
    expect(found.map((e) => e.group)).toEqual(['low', 'high']);
    expect(found[0]!.t - 1_001_500).toBeLessThanOrEqual(40);
    expect(found[0]!.strength).toBeGreaterThan(0.3);
    expect(found[0]!.pan).toBeLessThan(0);
    expect(found[1]!.pan).toBeGreaterThan(0);
  });

  it('pushes up quickly and is back to 0 within its life, smoothly or rocking', () => {
    const kit = load();
    for (const shape of [{ life: 8 }, { life: 2, rock: 2 }, { life: 30 }]) {
      const life = Math.min(10, shape.life);
      // Up quickly: most of the way in a few tenths of a second (a rocking one swings at once).
      expect(Math.max(...[0.1, 0.2, 0.3, 0.4].map((a) => Math.abs(kit.env.push(a, shape))))).toBeGreaterThan(0.3);
      expect(Math.abs(kit.env.push(life - 0.01, shape))).toBeLessThan(0.001);
      for (const age of [life, life + 1, 11, -1]) expect(kit.env.push(age, shape)).toBe(0);
    }
    // Smooth: never below 0 (it never slides back past where it would be); rocking: it swings past.
    const smooth = Array.from({ length: 100 }, (_, i) => kit.env.push(i * 0.08, { life: 8 }));
    expect(Math.min(...smooth)).toBeGreaterThanOrEqual(0);
    const rocking = Array.from({ length: 100 }, (_, i) => kit.env.push(i * 0.02, { life: 2, rock: 2 }));
    expect(Math.min(...rocking)).toBeLessThan(-0.05);
    expect(kit.env.flash(0)).toBeCloseTo(1);
    expect(kit.env.flash(3)).toBe(0);
  });
});

describe('a frame', () => {
  /** A WebGL2 context that does nothing, so a page's draw runs here. */
  const fakeGl = () => new Proxy({} as Record<string | symbol, unknown>, {
    get: (target, key) => {
      if (key in target) return target[key];
      if (typeof key === 'string' && /^[A-Z_0-9]+$/.test(key)) return 1;
      return (...args: unknown[]) => (key === 'getShaderParameter' || key === 'getProgramParameter' ? true : key === 'getAttribLocation' ? -1 : args.length >= 0 ? {} : undefined);
    },
  });

  it('is drawn from the same inputs for the same seed, time and events, in any window', () => {
    const drawn: string[] = [];
    for (let run = 0; run < 2; run++) {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeGl() as unknown as RenderingContext);
      const timers = vi.spyOn(window, 'setTimeout').mockImplementation(((f: () => void) => { f(); return 0; }) as unknown as typeof setTimeout);
      let frames = 0;
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((f) => { if (frames++ < 1) f(0); return 0; });
      const kit = load('?t=2026-06-21T12:00:00Z&seed=9&events=low:0.5:1,high:3:0.6&gates=high:1');
      kit.start({
        name: 'probe', fps: 30,
        setup: (k: Record<string, (...a: unknown[]) => unknown> & { seed: number }) => ({
          draw: (t: number) => drawn.push(JSON.stringify({
            t, seed: k.seed, loop: k.loop!(60), events: k.events!(), gate: k.gate!('high'),
            push: k.pushes!({ life: 8 }), path: k.path!(k.seed, 'flock', t, { size: [1, 2, 3] }),
            r: [k.rand!(k.seed, 1, 'x'), k.rand!(k.seed, 2, 'x')],
          })),
        }),
      });
      timers.mockRestore();
      vi.restoreAllMocks();
      document.body.innerHTML = '';
    }
    expect(drawn).toHaveLength(2);
    expect(drawn[0]).toBe(drawn[1]);
    const frame = JSON.parse(drawn[0]!) as { events: { group: string; age: number }[]; gate: number; push: number; seed: number };
    expect(frame.seed).toBe(9);
    expect(frame.events.map((e) => [e.group, e.age])).toEqual([['high', 3], ['low', 0.5]]);
    expect(frame.gate).toBe(1);
    expect(frame.push).toBeGreaterThan(0);
  });

  it("starts each loop and phase, and shifts the shaders' hashes, at a point of the seed's own", () => {
    const seen: string[] = [];
    for (const seed of [9, 9, 10]) {
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeGl() as unknown as RenderingContext);
      vi.spyOn(window, 'setTimeout').mockImplementation(((f: () => void) => { f(); return 0; }) as unknown as typeof setTimeout);
      let frames = 0;
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((f) => { if (frames++ < 1) f(0); return 0; });
      load(`?t=2026-06-21T12:00:00Z&seed=${seed}`).start({
        name: 'cycles', fps: 30,
        setup: (k: Record<string, (...a: unknown[]) => number>) => ({ draw: () => seen.push(JSON.stringify([k.loop!(60), k.loop!(7), k.phase!(60) / (2 * Math.PI)])) }),
      });
      vi.restoreAllMocks();
      document.body.innerHTML = '';
    }
    const [a, b, c] = seen.map((x) => JSON.parse(x) as number[]);
    expect(a).toEqual(b);
    expect(a![0]).not.toBeCloseTo(c![0]!, 3);
    expect(a![0]).toBeCloseTo(a![2]!, 9);
    expect(a![0]).not.toBeCloseTo(a![1]!, 3);
    for (const v of a!) expect(v >= 0 && v < 1).toBe(true);
    expect((load('') as unknown as { glsl: { noise: string } }).glsl.noise).toMatch(/uniform vec3 kSeed;[\s\S]*uint kSeedU\(\)[\s\S]*float hash12\(vec2 p\) \{ return kU01\(kH2\(p\)\); \}/);
  });

  it('counts a cycle (lap) exactly as its loop goes back to 0', () => {
    const at = (t: string) => {
      let out: number[] = [];
      vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeGl() as unknown as RenderingContext);
      vi.spyOn(window, 'setTimeout').mockImplementation(((f: () => void) => { f(); return 0; }) as unknown as typeof setTimeout);
      let frames = 0;
      vi.spyOn(window, 'requestAnimationFrame').mockImplementation((f) => { if (frames++ < 1) f(0); return 0; });
      load(`?t=${t}&seed=9`).start({
        name: 'laps', fps: 30,
        setup: (k: Record<string, (...a: unknown[]) => number>) => ({ draw: () => { out = [k.loop!(4), k.lap!(4)]; } }),
      });
      vi.restoreAllMocks();
      document.body.innerHTML = '';
      return out;
    };
    const t0 = Date.parse('2026-06-21T12:00:00Z');
    const [l0] = at(new Date(t0).toISOString());
    // The moment this loop next goes back to 0, and 20 ms either side of it.
    const wrap = t0 + Math.round((1 - l0!) * 4000);
    const [before, lapBefore] = at(new Date(wrap - 20).toISOString());
    const [after, lapAfter] = at(new Date(wrap + 20).toISOString());
    expect(before).toBeGreaterThan(0.99);
    expect(after).toBeLessThan(0.01);
    expect(lapAfter).toBe(lapBefore! + 1);
  });

  it('keeps every gate shut in silence', () => {
    const gates: number[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeGl() as unknown as RenderingContext);
    vi.spyOn(window, 'setTimeout').mockImplementation(((f: () => void) => { f(); return 0; }) as unknown as typeof setTimeout);
    let frames = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((f) => { if (frames++ < 1) f(0); return 0; });
    load('?t=2026-06-21T12:00:00Z').start({
      name: 'silent', fps: 30,
      setup: (k: Record<string, (...a: unknown[]) => number>) => ({ draw: () => gates.push(...['low', 'mid', 'high', 'all'].map((g) => k.gate!(g, 0.4))) }),
    });
    document.body.innerHTML = '';
    expect(gates).toEqual([0, 0, 0, 0]);
  });
});

describe("the kit's stars", () => {
  it('lights the four groups in turn, one onset each, and never by a sine', () => {
    // Four onsets 1.5 s apart (made-up events): the first lights group 0, the next 1, then 2, then 3.
    const at = 1_000_000;
    const kit = load('?events=low:6:1,high:4.5:1,mid:3:1,low:1.5:1');
    const v = kit.starsAt(at, 413).lift;
    // The latest (1.5 s old) lifted most, in group 3; the oldest, 6 s old, over.
    expect(v[3]!).toBeGreaterThan(v[2]!);
    expect(v[2]!).toBeGreaterThan(v[1]!);
    // The oldest (6 s old) is over: its group at its own steady brightness, as with no onsets at all.
    expect(v[0]!).toBe(0);
  });

  it('without sound, holds each group steady at a brightness of its own from the seed', () => {
    const kit = load('?sound=0');
    const a = Array.from({ length: 50 }, (_, i) => kit.starsAt(5_000_000 + i * 997, 413));
    // The same at every moment, the groups not all alike, and another seed's not the same.
    for (const v of a) expect(v).toEqual(a[0]);
    expect(new Set(a[0]).size).toBeGreaterThan(1);
    expect(kit.starsAt(5_000_000, 7)).not.toEqual(a[0]);
  });
});
