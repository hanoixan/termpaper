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
  follow: (was: number, now: number, dt: number, attack: number, release: number) => number;
  peakStep: (was: number, now: number, dt: number, half: number, floor: number) => number;
  bounded: (x: number, knee?: number, most?: number) => number;
  steadied: (before: Steady | null, at: number, bands: ArrayLike<number>, level: number) => Steady;
}
interface Steady { at: number; sb: Float32Array; sl: number; pk: number }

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

describe("the kit's steadying of the sound", () => {
  it('follows with its own attack and release, the same whatever the frame rate', () => {
    const kit = load();
    // Rising over its attack: 63% of the way after one attack's time; falling over its release.
    expect(kit.follow(0, 1, 0.05, 0.05, 0.5)).toBeCloseTo(1 - Math.exp(-1), 6);
    expect(kit.follow(1, 0, 0.5, 0.05, 0.5)).toBeCloseTo(Math.exp(-1), 6);
    // Quicker up than down.
    expect(kit.follow(0, 1, 0.1, 0.05, 0.5)).toBeGreaterThan(1 - kit.follow(1, 0, 0.1, 0.05, 0.5));
    // Two half steps are one whole step (30 or 60 frames a second follow alike).
    const half = kit.follow(kit.follow(0.2, 0.9, 0.05, 0.1, 0.4), 0.9, 0.05, 0.1, 0.4);
    expect(half).toBeCloseTo(kit.follow(0.2, 0.9, 0.1, 0.1, 0.4), 9);
    // No time, no change; no attack, at once; never past where it is going.
    expect(kit.follow(0.3, 1, 0, 0.1, 0.4)).toBe(0.3);
    expect(kit.follow(0.3, 1, 0.01, 0, 0.4)).toBe(1);
    for (const dt of [0.01, 0.1, 1, 10]) expect(kit.follow(0.3, 1, dt, 0.1, 0.4)).toBeLessThanOrEqual(1);
  });

  it('keeps a peak that rises at once, halves by its half-life and never falls under its floor', () => {
    const kit = load();
    expect(kit.peakStep(0.4, 0.9, 0.03, 4, 0.25)).toBe(0.9);
    expect(kit.peakStep(0.8, 0.1, 4, 4, 0.25)).toBeCloseTo(0.4, 9);
    expect(kit.peakStep(0.8, 0.1, 8, 4, 0.25)).toBeCloseTo(0.25, 9);
    expect(kit.peakStep(0.3, 0, 100, 4, 0.25)).toBe(0.25);
  });

  it('bounds a sum softly: itself to the knee, then easing toward the most and never past it', () => {
    const kit = load();
    for (const x of [-1, -0.4, 0, 0.3, 1]) expect(kit.bounded(x)).toBe(x);
    const ys = Array.from({ length: 400 }, (_, i) => kit.bounded(1 + i * 0.05));
    for (let i = 1; i < ys.length; i++) expect(ys[i]!).toBeGreaterThanOrEqual(ys[i - 1]!);
    expect(Math.max(...ys)).toBeLessThanOrEqual(1.5);
    expect(kit.bounded(3)).toBeLessThan(1.5);
    expect(kit.bounded(5)).toBeGreaterThan(1.49);
    // Smooth at the knee: its slope 1 there.
    expect((kit.bounded(1.001) - kit.bounded(1)) / 0.001).toBeCloseTo(1, 2);
    expect(kit.bounded(-3)).toBeCloseTo(-kit.bounded(3), 12);
  });

  /** The steadied frames of `bands(i, t)` heard for `seconds` at 30 a second. */
  const steady = (kit: Kit, seconds: number, bands: (i: number, t: number) => number) => {
    const out: Steady[] = [];
    for (let t = 0; t < seconds; t += 1 / 30) {
      out.push(kit.steadied(out[out.length - 1] ?? null, 1_000_000 + Math.round(t * 1000), Array.from({ length: 32 }, (_, i) => bands(i, t)), 0.4));
    }
    return out;
  };
  const against = (f: Steady) => Array.from(f.sb, (v) => Math.min(1, v / f.pk));
  const spread = (v: number[]) => {
    const m = v.reduce((a, b) => a + b, 0) / v.length;
    return Math.sqrt(v.reduce((a, b) => a + (b - m) ** 2, 0) / v.length);
  };

  it('takes the jitter out of each band, rising to a beat quickly and dying away gently', () => {
    const kit = load();
    const r = numbers(11);
    // A steady sound whose bands swing at random by up to 0.15 from frame to frame.
    const raw: number[] = [];
    const jittery = steady(kit, 6, (i) => {
      const v = 0.5 + (r() - 0.5) * 0.3;
      if (i === 0) raw.push(v);
      return v;
    });
    expect(spread(jittery.slice(60).map((f) => f.sb[0]!))).toBeLessThan(spread(raw.slice(60)) / 2);
    // A beat: most of the way up within 100 ms, still there 100 ms after it ends, gone half a second on.
    const beat = steady(kit, 2, (_, t) => (t >= 1 && t < 1.3 ? 0.8 : 0.2));
    const at = (s: number) => beat[Math.round(s * 30)]!.sb[0]!;
    expect(at(1.1)).toBeGreaterThan(0.7);
    expect(at(1.4)).toBeGreaterThan(0.4);
    expect(at(1.9)).toBeLessThan(0.3);
  });

  it('draws quiet and loud music alike after a few seconds: each band against a slowly adapting peak', () => {
    const kit = load();
    const music = (scale: number) => (i: number, t: number) => scale * (0.4 + 0.3 * Math.sin(t * 7 + i) * Math.exp(-i / 20));
    const last = (f: Steady[]) => against(f[f.length - 1]!);
    const quiet = last(steady(kit, 8, music(0.6)));
    const loud = last(steady(kit, 8, music(1)));
    for (let i = 0; i < 32; i++) expect(quiet[i]!).toBeCloseTo(loud[i]!, 1);
    // Every band 0 to 1, and the loudest near the top.
    for (const v of loud) expect(v >= 0 && v <= 1).toBe(true);
    expect(Math.max(...loud)).toBeGreaterThan(0.8);
    // A loud passage, then a quieter one: the peak comes down over seconds, not at once.
    const step = steady(kit, 12, (_, t) => (t < 4 ? 0.9 : 0.45));
    const pk = (s: number) => step[Math.round(s * 30)]!.pk;
    expect(pk(4.5)).toBeGreaterThan(0.8);
    expect(pk(8)).toBeLessThan(0.6);
    expect(pk(8)).toBeGreaterThan(0.45);
  });

  it('gives an onset its strength against the biggest of its group just before: the strongest 1, the rest in proportion', () => {
    const kit = load();
    const r = numbers(7);
    // Kicks every half second, big and small in turn.
    const kicks = frames(6, (i, t) => {
      const base = 0.35 + (r() - 0.5) * 0.02;
      const n = Math.floor((t - 0.5) / 0.5), since = t - 0.5 - n * 0.5;
      const size = t < 0.5 ? 0 : n % 2 === 0 ? 0.5 : 0.3;
      return Math.min(1, base + (i < 8 ? size * Math.exp(-since * 8) : 0));
    });
    const found = kit.onsets(kicks).filter((e) => e.group === 'low');
    expect(found.length).toBeGreaterThan(6);
    for (const e of found) expect(e.strength >= 0.3 && e.strength <= 1).toBe(true);
    expect(Math.max(...found.map((e) => e.strength))).toBeCloseTo(1, 6);
    // The small kicks weaker than the big ones, never full.
    const big = found.filter((e) => Math.floor((e.t - 1_000_500) / 500) % 2 === 0).map((e) => e.strength);
    const small = found.filter((e) => Math.floor((e.t - 1_000_500) / 500) % 2 === 1).map((e) => e.strength);
    expect(big.length && small.length).toBeTruthy();
    expect(Math.min(...big)).toBeGreaterThan(Math.max(...small));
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

  it('pushes a page on no further than the bound, however many onsets come together', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(fakeGl() as unknown as RenderingContext);
    vi.spyOn(window, 'setTimeout').mockImplementation(((f: () => void) => { f(); return 0; }) as unknown as typeof setTimeout);
    let frames = 0;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((f) => { if (frames++ < 1) f(0); return 0; });
    // Sixteen full-strength onsets over the last 8 s: summed as they are, about eight pushes at once.
    const many = Array.from({ length: 16 }, (_, i) => `low:${(0.5 + i * 0.5).toFixed(1)}:1`).join(',');
    let push = 0;
    load(`?t=2026-06-21T12:00:00Z&events=${many}`).start({
      name: 'pushes', fps: 30,
      setup: (k: Record<string, (...a: unknown[]) => number>) => ({ draw: () => { push = k.pushes!({ rise: 0.3, life: 9 }); } }),
    });
    document.body.innerHTML = '';
    expect(push).toBeGreaterThan(1);
    expect(push).toBeLessThan(1.5);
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
