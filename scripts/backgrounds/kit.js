// ---- Termpaper background kit: the same in every page of backgrounds/ (scripts/backgrounds/kit.js;
// node scripts/backgrounds/sync-kit.mjs puts it in each). One WebGL2 context, drawn at a capped frame
// rate into a render target the quality scales against the window's own device pixels (1: one to one,
// 0.5: half each way), remade only once a resize has ended; in screen space only the window's own part
// of the desktop-sized scene is drawn. Paused while hidden, and a still picture where WebGL2 is missing
// or lost, or drawn in software (no GPU) unless Termpaper's Animate without a GPU is on.
//
// The rule for a page: its frame is a pure function of (seed, exact local time, settings, quality, size,
// and the sound's frames). No state carried from one frame to the next, no Math.random, no counting
// frames, no time summed frame by frame, no seeding from the clock: time is `now()` (the exact local
// clock, or the `t` the page was given), randomness is `rand(seed, ...keys)`, and the same inputs draw the
// same picture in every window. The one memory is the record of the sound heard in the last 20 s, from
// which the events, gates and beat are derived, never simulation state. Raw loudness only opens slow gates;
// events are the onsets Termpaper found in each range; each event's effect is a fixed envelope that ends
// within 10 s. Shaders are given time as phases (`loop`, `phase`), never as a large number. ----
const Kit = (() => {
  'use strict';
  const query = new URLSearchParams(location.search);
  // What Termpaper hands the page through its runtime: its quality, its settings' values (saved per page
  // address; over the query's and the page's own defaults) and its seed, and their changes.
  const host = window.termpaperParams && typeof window.termpaperParams.get === 'function' ? window.termpaperParams : null;
  let given = host ? host.get() : null;
  const changed = new Set();
  if (host) host.onChange((p) => { given = p; for (const f of changed) f(); });
  /** The page's own settings and their defaults (its `application/termpaper-params` block). */
  const declared = (() => {
    try {
      const block = document.querySelector('script[type="application/termpaper-params"]');
      return block ? JSON.parse(block.textContent || '[]') : [];
    } catch (e) { return []; }
  })();
  /** Setting `name`: Termpaper's saved value, else the query's, else the page's declared default, else `fallback`. */
  const param = (name, fallback) => {
    const saved = given && given.values ? given.values[name] : undefined;
    if (saved !== undefined) return saved;
    if (query.has(name)) return query.get(name);
    const own = declared.find((d) => d && d.id === name);
    return own && own.default !== undefined ? own.default : fallback;
  };
  /** Switch `name`: on for true, 1, 'true' or 'on'. */
  const flag = (name, fallback = false) => {
    const v = param(name, fallback);
    return v === true || v === 1 || v === '1' || v === 'true' || v === 'on';
  };
  /** Color `name` (#rrggbb) as [r, g, b], 0 to 1. */
  const color = (name, fallback = '#ffffff') => {
    const v = String(param(name, fallback));
    const hex = /^#?([0-9a-f]{6})$/i.exec(v) ? v.replace('#', '') : fallback.replace('#', '');
    return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  };
  /** Whether setting `name` is given (saved, or in the query), not left to the page. */
  const has = (name) => (given && given.values && given.values[name] !== undefined) || query.has(name);
  /** Setting `name` as a number within lo..hi, or `fallback` when it is not given. */
  const num = (name, fallback, lo = -Infinity, hi = Infinity) => {
    const v = parseFloat(String(param(name, '')));
    return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  };
  /**
   * The quality, 0 to 1: Termpaper's, or the `quality` parameter (0.5 by default). It is the render
   * target's scale against the window's device pixels, and picks the page's tier of work (`tier`).
   */
  const quality = () => Math.min(1, Math.max(0, given && Number.isFinite(given.quality) ? given.quality : num('quality', 0.5, 0, 1)));
  /** The tier of work the quality asks for: 0 (under 30%), 1 (to 55%, the default's), 2 (to 80%), 3. */
  const tier = () => { const q = quality(); return q < 0.3 ? 0 : q < 0.55 ? 1 : q < 0.8 ? 2 : 3; };
  /** The page's seed: its window's (Termpaper's), or the `seed` parameter, or 413. */
  const seed = () => (given && Number.isFinite(given.seed) ? given.seed >>> 0 : num('seed', 413) >>> 0);
  /** Local milliseconds of a UTC time (milliseconds since the epoch plus the local offset then), as `now` counts. */
  const localOf = (utc) => utc - new Date(utc).getTimezoneOffset() * 60000;
  /** A time given as an ISO date or milliseconds since the epoch, as UTC ms (NaN when it is neither). */
  const parseTime = (text) => (/^-?\d+$/.test(text) ? Number(text) : Date.parse(text));
  /** The forced time (`t`: an ISO date or milliseconds since the epoch), as the local clock reads it then. */
  const forced = (() => {
    const t = query.get('t');
    if (!t) return null;
    const utc = parseTime(t);
    return Number.isFinite(utc) ? localOf(utc) : null;
  })();
  /** The exact local time, in milliseconds since the epoch plus the local offset (or the forced time). */
  const now = () => (forced !== null ? forced
    : window.termpaperClock ? window.termpaperClock.now() : localOf(Date.now()));
  /**
   * When the page opened, as `now` reads (local): the `opened` parameter (an ISO date or milliseconds
   * since the epoch), or the forced time, or Termpaper's (in screen space the one every window's page
   * shares, told as it joins), or the page's own first look at the clock.
   */
  const openedHost = given && Number.isFinite(given.opened) ? given.opened : null;
  let openedOwn = null;
  const opened = () => {
    const q = query.get('opened');
    const asked = q ? parseTime(q) : NaN;
    if (Number.isFinite(asked)) return localOf(asked);
    if (forced !== null) return forced;
    // Termpaper's current word, else what it said as the page started (a later change may leave it out).
    if (given && Number.isFinite(given.opened)) return localOf(given.opened);
    if (openedHost !== null) return localOf(openedHost);
    if (openedOwn === null) openedOwn = now();
    return openedOwn;
  };
  const html = document.documentElement;
  /** What the page says of itself (Termpaper's runtime hands it to the window as `stats`). */
  const state = {
    // The WebGL renderer as the engine names it (`renderer`), and whether it draws in software (`software`).
    renderer: '', software: false,
    page: '', fps: 0, width: 0, height: 0, gl: 'none', drawn: 0, paused: false, sound: 'none', error: null, gpuMs: null, quality: 0, tier: 0, seed: 0,
    // The render target: the whole scene's size (`full`), the canvas's (`width`, `height`), the part of
    // the page it draws (`part`, CSS px, in screen space), the device pixels a CSS px (`dpr`), the target's
    // pixels a CSS px (`ratio`), and how often the target was remade (`remakes`).
    full: [0, 0], part: null, dpr: 1, ratio: 0, remakes: 0, slices: 1, sliced: false, starsInTurn: null, starsHeard: null,
    pixels: null, pixelsCoarse: null, pixelsSig: null, pixelsEdge: null, partMatch: null, partLinesUp: null, events: { low: 0, mid: 0, high: 0 }, gates: {}, stars: null, probe: null, continuity: null,
    // Whether the page has its scene (one still working it out, in a worker, says not, and the readings
    // of its picture wait).
    ready: true,
    // The page's thread held up: the longest wait between two frames it drew (wall time, ms), from a
    // second after it first had its scene, while it runs; ok while under 200 ms. With it, how long the
    // frame before took to draw (`drawMs`: the rest of the wait was the thread's other work) and which
    // frame it was (`frame`).
    held: { worstMs: 0, drawMs: 0, frame: 0, ok: true },
  };
  let more = () => null;
  window.termpaperInfo = () => ({ ...state, extra: more() });

  /**
   * A number 0..1 from a seed and any keys (numbers or text), the same for the same ones each time: the
   * page's randomness (rand(seed, star, 'x')).
   */
  const rand = (s, ...keys) => {
    let h = (s >>> 0) ^ 0x9e3779b9;
    for (const k of keys) {
      const text = String(k);
      for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
      h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
      h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
      h ^= h >>> 16;
    }
    h = Math.imul(h ^ (h >>> 15), h | 1);
    h ^= h + Math.imul(h ^ (h >>> 7), h | 61);
    return ((h ^ (h >>> 14)) >>> 0) / 4294967296;
  };

  /**
   * A seeded sequence of numbers 0..1, each call the next: for a computation run from a fixed start each
   * time (a game round's plan, from the seed and the round), never carried from frame to frame.
   */
  const stream = (seed) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  // ---- Sound, by the rules: Termpaper hands every window the same frames (system_sound.rs,
  // sound_features.rs): each range's level, the onsets it found in each range with their times and
  // strengths, the beat, and a display spectrum. Raw loudness only opens slow gates, and every effect of
  // an onset is a fixed envelope from its time, its range, its strength and the seed, over at most 10 s.
  //
  // The one memory a page keeps is the record of what it heard: the frames of the last 20 s, stamped with
  // when they were heard, the same for every window. Events, gates and the beat are pure functions of that
  // record and the time, so every window hearing the same sound draws the same picture, give or take a
  // frame. ----
  const BANDS = 32;
  /** The ranges a frame gives, lowest first: bass 30–150 Hz, mid to 1.5 kHz, midHigh to 5 kHz, high to 16 kHz. */
  const RANGES = ['bass', 'mid', 'midHigh', 'high'];
  /** The record holds 20 s: an onset's place in the stars' round counts the onsets of the 10 s before it. */
  const RECORD_MS = 20500;
  const LIFE_MS = 10000;
  /**
   * The sound steadied before a page draws it, so that it moves the page in proportion and never jumps:
   * - SMOOTH: the spectrum's bands and the level follow what is heard, rising over `attack` s and falling
   *   over `release` s.
   * - PEAK: what the spectrum is measured against, its loudest band of the last moments: up at once,
   *   halving every `half` s, never under `floor`, so quiet and loud music draw alike after a few seconds.
   * - BOUND: a sum of envelopes (several onsets close together) is as it is up to `knee`, then eases toward
   *   `most`, never past it: a run of beats does not push a page on and on.
   * - FADE: how fast what was last heard (the ranges, brightness, intensity) dies away once no frame comes (s),
   *   after HOLD.
   */
  const SMOOTH = { bands: { attack: 0.04, release: 0.3 }, level: { attack: 0.1, release: 0.6 } };
  const PEAK = { half: 4, floor: 0.25 };
  const BOUND = { knee: 1, most: 1.5 };
  const FADE = 0.3;
  /**
   * How long the last frame is held as it is before it starts to die away (s): frames come about every
   * 33 ms, a little unevenly, and dying away between two of them would make every bar sag and snap back
   * thirty times a second.
   */
  const HOLD = 0.15;
  /**
   * One step of a follower over `dt` s, from `was` toward `now`: with time constant `attack` while rising,
   * `release` while falling. Exact for any step (two half steps are one whole), so the frame rate does
   * not change it.
   */
  const follow = (was, now, dt, attack, release) => {
    if (!(dt > 0)) return was;
    const tau = now > was ? attack : release;
    return tau > 0 ? now + (was - now) * Math.exp(-dt / tau) : now;
  };
  /** A slowly adapting peak after `dt` s: up to `now` at once, else `was` halving every `half` s; never under `floor`. */
  const peakStep = (was, now, dt, half, floor) => Math.max(floor, now, was * Math.pow(0.5, Math.max(0, dt) / half));
  /**
   * `x` bounded softly: itself up to `knee` (either way), then easing toward `most` and never reaching it;
   * smooth at the knee (its slope 1 there) and never going back.
   */
  const bounded = (x, knee = BOUND.knee, most = BOUND.most) => {
    const a = Math.abs(x);
    if (!(a > knee)) return x;
    const room = most - knee;
    return Math.sign(x) * (knee + room * Math.tanh((a - knee) / room));
  };
  /**
   * A frame of the record steadied (pure: from the frame before's steadied one and this frame): its
   * spectrum and level smoothed (`sb`, `sl`) and the peak they are measured against (`pk`).
   */
  const steadied = (before, at, bands, level) => {
    const dt = before ? Math.min(1, Math.max(0, (at - before.at) / 1000)) : 0;
    const sb = new Float32Array(BANDS);
    let most = 0;
    for (let i = 0; i < BANDS; i++) {
      const v = bands[i] || 0;
      sb[i] = before ? follow(before.sb[i], v, dt, SMOOTH.bands.attack, SMOOTH.bands.release) : v;
      most = Math.max(most, sb[i]);
    }
    const sl = before ? follow(before.sl, level, dt, SMOOTH.level.attack, SMOOTH.level.release) : level;
    const pk = before ? peakStep(before.pk, most, dt, PEAK.half, PEAK.floor) : Math.max(PEAK.floor, most);
    return { at, sb, sl, pk };
  };
  const record = [];
  let recordVersion = 0;
  const unit = (v) => Math.max(0, Math.min(1, +v || 0));
  /** A frame as Termpaper hands it, kept in the record in local time. */
  const keep = (frame) => {
    const at = localOf(frame.at || Date.now());
    if (record.length && at <= record[record.length - 1].at) return;
    const spectrum = Float32Array.from(frame.spectrum || []);
    const level = unit(frame.level);
    const given = frame.ranges || {};
    const ranges = {};
    for (const r of RANGES) {
      const x = given[r] || {};
      ranges[r] = { level: unit(x.level), rel: Math.max(0, Math.min(4, +x.rel || 0)), presence: unit(x.presence), flux: unit(x.flux) };
    }
    const onsets = (Array.isArray(frame.onsets) ? frame.onsets : [])
      .filter((o) => o && RANGES.includes(o.range) && +o.t > 0)
      .map((o) => ({ t: localOf(+o.t), range: o.range, strength: unit(o.strength) }));
    const b = frame.beat || {};
    const beat = { bpm: +b.bpm || 0, confidence: unit(b.confidence), phase: unit(b.phase), count: Math.max(0, Math.floor(+b.count || 0)), last: +b.last > 0 ? localOf(+b.last) : 0 };
    const before = record[record.length - 1];
    record.push({ at, spectrum, level, ranges, onsets, beat, brightness: unit(frame.brightness), intensity: unit(frame.intensity), ...steadied(before, at, spectrum, level) });
    while (record.length && record[0].at < at - RECORD_MS) record.shift();
    recordVersion++;
  };
  let heardOnsets = { version: -1, events: [] };
  /** Every onset known at `at` (local ms): the harness's probe, else the query's made-up ones, else those in the record. */
  const onsetsAt = (at) => {
    if (probe) return probe.events.map((e) => ({ ...e, t: at - e.ago * 1000 }));
    if (forcedEvents) return forcedEvents.map((e) => ({ ...e, t: at - e.ago * 1000 }));
    if (heardOnsets.version !== recordVersion) {
      const events = [];
      for (const f of record) for (const o of f.onsets) events.push(o);
      heardOnsets = { version: recordVersion, events };
    }
    return heardOnsets.events;
  };
  /** What the query sets in place of sound (the harness's): `events` as range:secondsAgo:strength,... */
  const forcedEvents = (() => {
    const text = query.get('events');
    if (text === null) return null;
    return text.split(',').filter(Boolean).map((e) => {
      const [range, ago, strength] = e.split(':');
      return { range, ago: parseFloat(ago) || 0, strength: parseFloat(strength ?? '1') };
    }).filter((e) => RANGES.includes(e.range));
  })();
  const forcedGates = (() => {
    const text = query.get('gates');
    if (text === null) return null;
    return Object.fromEntries(text.split(',').filter(Boolean).map((g) => {
      const [name, v] = g.split(':');
      return [name, Math.max(0, Math.min(1, parseFloat(v ?? '1')))];
    }));
  })();
  /** The query's made-up beat (the harness's): `beat` as bpm:phase, the phase at local time 0. */
  const forcedBeat = (() => {
    const text = query.get('beat');
    if (text === null) return null;
    const [bpm, phase] = text.split(':').map(parseFloat);
    return bpm > 0 ? { bpm: Math.min(200, Math.max(60, bpm)), phase: phase || 0 } : null;
  })();
  /** The harness's probe: what a frame is drawn with in place of sound, while it measures the page. */
  let probe = null;
  /** Sound strength: the page's setting `sound`, 0 to 1 (0, no sound for this page). */
  const strength = () => num('sound', 1, 0, 1);
  /**
   * How much the sound moves the page, 0 to 1, from Sound strength: an effect's size is seen by its ratio
   * (a flash twice as bright looks one step brighter, wherever it starts), so the setting is taken in
   * equal ratios: each 0.1 of it is 3 dB, over STRENGTH_DB in all, and 0 is none. Taken as it is, half
   * strength would look nearly as strong as full and the setting's whole top half would hardly differ.
   */
  const STRENGTH_DB = 30;
  const amountOf = (s) => (s <= 0 ? 0 : Math.pow(10, -STRENGTH_DB * (1 - Math.min(1, s)) / 20));
  const amount = () => amountOf(strength());
  /**
   * How strong an onset must be (0 to 1, as Termpaper found it) for the page to see it, at Sound strength
   * `s`: none at full strength, rising as it falls (0.35 at half, 0.63 at 0.1), so a lower setting answers
   * fewer hits, only the strongest, as well as more faintly: the difference shows at a glance.
   */
  const STRENGTH_FLOOR = 0.7;
  const floorOf = (s) => Math.max(0, 1 - s) * STRENGTH_FLOOR;
  /** The events of the last 10 s at `at` (local ms), oldest first: those over the floor, their strength by the page's. */
  const eventsAt = (at) => {
    const s = amount();
    if (s <= 0) return [];
    const floor = floorOf(strength());
    return onsetsAt(at)
      .filter((e) => e.t <= at && e.t > at - LIFE_MS && e.strength >= floor)
      .sort((a, b) => a.t - b.t)
      .map((e) => ({ ...e, strength: e.strength * s }));
  };
  /** The span of loudness over which a gate goes from shut to open, centered on its `over`. */
  const GATE_RAMP = 0.16;
  /** What a gate reads from a frame of the record: a range's level, the whole level (`all`), or the intensity. */
  const gateValue = (f, name) => (name === 'all' ? f.level : name === 'intensity' ? f.intensity : f.ranges[name] ? f.ranges[name].level : 0);
  /**
   * A slow gate, 0 to 1: a range's loudness (`bass`, `mid`, `midHigh`, `high`), the whole level (`all`) or
   * the intensity (`intensity`), kept up over a second, at any time in the last two (so it holds about
   * 2 s), against `over`: shut GATE_RAMP / 2 under it, open as far over it, smoothly between.
   */
  const gateAt = (at, name, over = 0.4) => {
    if (strength() <= 0) return 0;
    if (probe) return probe.gates[name] ?? 0;
    if (forcedGates) return forcedGates[name] ?? 0;
    let most = 0;
    for (let end = at; end >= at - 2000; end -= 250) {
      let sum = 0, n = 0;
      for (let i = record.length - 1; i >= 0 && record[i].at > end - 1000; i--) {
        if (record[i].at > end) continue;
        sum += gateValue(record[i], name);
        n++;
      }
      // A second needs most of its frames heard to count.
      if (n >= 20) most = Math.max(most, sum / n);
    }
    // Opened in proportion over GATE_RAMP round `over` (a narrow ramp snapped open and shut as music
    // hovered about it).
    const v = Math.max(0, Math.min(1, (most - over + GATE_RAMP / 2) / GATE_RAMP));
    return v * v * (3 - 2 * v) * amount();
  };
  /** The frames heard in the last `ms` before `at`, oldest first (the oscilloscope draws them). */
  const framesAt = (at, ms) => (strength() > 0 && !probe && !forcedEvents ? record.filter((f) => f.at <= at && f.at > at - ms) : []);
  /** The last frame of the record heard by `at` (local ms), or null. */
  const lastAt = (at) => {
    let lo = 0, hi = record.length - 1, f = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (record[mid].at <= at) { f = record[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    return f;
  };
  const silentRanges = () => Object.fromEntries(RANGES.map((r) => [r, { level: 0, rel: 0, presence: 0, flux: 0 }]));
  /**
   * The sound as heard at `at` (local ms): `spectrum` (each band 0 to 1 against the peak, steadied),
   * `level` (smoothed), `ranges` (each `{ level, rel, presence, flux }`), `brightness` and `intensity`. From
   * the last frame heard by then, dying away when none has come since; silence without sound (Sound
   * strength 0, the harness's made-up events or its probe).
   */
  const heardAt = (at) => {
    const out = { spectrum: new Float32Array(BANDS), level: 0, ranges: silentRanges(), brightness: 0, intensity: 0 };
    if (strength() <= 0 || probe || forcedEvents) return out;
    const f = lastAt(at);
    if (!f) return out;
    const since = Math.max(0, (at - f.at) / 1000 - HOLD);
    for (let i = 0; i < BANDS; i++) out.spectrum[i] = Math.min(1, follow(f.sb[i], 0, since, 0, SMOOTH.bands.release) / f.pk);
    out.level = follow(f.sl, 0, since, 0, SMOOTH.level.release);
    const k = Math.exp(-Math.max(0, since) / FADE);
    for (const r of RANGES) {
      const x = f.ranges[r];
      out.ranges[r] = { level: x.level * k, rel: x.rel * k, presence: x.presence * k, flux: x.flux * k };
    }
    out.brightness = f.brightness;
    out.intensity = f.intensity * k;
    return out;
  };
  /** How long the beat is kept once no frame tells it (ms), and how long it then takes to fade. */
  const BEAT_KEPT = 2000;
  const BEAT_FADE = 2000;
  /**
   * The beat at `at` (local ms): `bpm`, `confidence` (0 to 1), `phase` (0 to 1 through the beat; 0 on it)
   * and `count` (the beats since the capture started, the same in every window), carried on from the last
   * frame at its tempo; all 0 without a beat (or without sound). The harness's made-up beat (`beat`) in
   * place of the sound's.
   */
  const beatAt = (at) => {
    const none = { bpm: 0, confidence: 0, phase: 0, count: 0 };
    if (strength() <= 0) return none;
    const made = (probe && probe.beat) || forcedBeat;
    if (made) {
      const x = made.phase + at / (60000 / made.bpm);
      return { bpm: made.bpm, confidence: 1, phase: x - Math.floor(x), count: Math.floor(x) };
    }
    if (probe || forcedEvents) return none;
    const f = lastAt(at);
    if (!f || !(f.beat.bpm > 0)) return none;
    const x = f.beat.phase + (at - f.at) / (60000 / f.beat.bpm);
    const late = at - f.at - BEAT_KEPT;
    const fade = late > 0 ? Math.max(0, 1 - late / BEAT_FADE) : 1;
    return { bpm: f.beat.bpm, confidence: f.beat.confidence * fade, phase: x - Math.floor(x), count: f.beat.count + Math.floor(x) };
  };
  /**
   * Stars: four seeded groups, each lit by triggers, never by a sine or a loop. Without sound (Sound
   * strength 0, or nothing heard for 2 s) each group holds a steady brightness of its own from the seed.
   * With sound, each onset (of any range) triggers the next group in turn (its place in the round is
   * the count of the onsets in the 10 s before it), its flash lifting the group toward full brightness.
   */
  const starsAt = (at, s) => {
    const base = [0, 1, 2, 3].map((g) => 0.42 + 0.3 * rand(s, 'starGroup', g));
    const out = [0, 0, 0, 0];
    const strengthNow = amount();
    const heard = probe || forcedEvents || (strengthNow > 0 && record.length && record[record.length - 1].at > at - 2000);
    if (heard) {
      const all = onsetsAt(at).filter((e) => e.t <= at).sort((a, b) => a.t - b.t);
      for (let i = 0; i < all.length; i++) {
        const e = all[i];
        const age = (at - e.t) / 1000;
        if (age >= 6) continue;
        let rank = 0;
        for (let j = i - 1; j >= 0 && all[j].t >= e.t - LIFE_MS; j--) rank++;
        out[rank % 4] += e.strength * strengthNow * env.flash(age, 0.7, 6);
      }
    }
    const v = out.map((x, g) => base[g] + (1 - base[g]) * Math.min(1.4, x));
    // How far each group is lifted by its triggers, 0 to 1.4 (the harness reads the turn from it).
    v.lift = out.map((x) => Math.min(1.4, x));
    v.heard = !!heard;
    return v;
  };
  let unlisten = null;
  const followListening = () => {
    const want = strength() > 0;
    const s = window.termpaperSound;
    if (want && !unlisten && s && typeof s.listen === 'function') unlisten = s.listen(keep);
    else if (!want && unlisten) {
      unlisten();
      unlisten = null;
      record.length = 0;
      recordVersion++;
    }
    state.sound = want ? (unlisten ? 'listening' : 'none') : 'off';
  };

  /** The envelopes an event's effect follows, from its age in seconds; each is 0 from its life on (at most 10 s). */
  const env = {
    /**
     * A push: up quickly (over about `rise` s), then back to 0 by `life`: smoothly, never faster than it
     * came, or with `rock`, swinging back past 0 that many times as it settles (a sway).
     */
    push(age, { rise = 0.12, life = 8, rock = 0 } = {}) {
      const end = Math.min(life, 10);
      if (!(age >= 0) || age >= end) return 0;
      const up = 1 - Math.exp(-age / rise);
      const x = age / end;
      const down = rock ? Math.cos(Math.PI * 2 * rock * x) * (1 - x) * (1 - x) : 1 - x * x * (3 - 2 * x);
      return up * down;
    },
    /** A flash: at once, then fading (by half every `half` s), to 0 by `life`. */
    flash(age, half = 0.3, life = 3) {
      const end = Math.min(life, 10);
      if (!(age >= 0) || age >= end) return 0;
      const x = age / end;
      return Math.pow(0.5, age / half) * (1 - x * x);
    },
    /** A ripple: the radius it has reached at `speed` a second, and how strong it still is (a flash). */
    ripple(age, speed = 1, half = 0.6, life = 4) {
      return { radius: Math.max(0, age) * speed, strength: env.flash(age, half, life) };
    },
  };

  /**
   * A deterministic path: a point at path time `s` for the seed and a key, a sum of slow sines (`size` each
   * way, `period` the slowest's in seconds). Add pushes to `s` to move a thing along it.
   */
  const path = (seed, key, s, { size = [1, 1, 1], period = 60, parts = 3 } = {}) => size.map((amp, axis) => {
    let v = 0;
    for (let i = 0; i < parts; i++) {
      const f = (1 + i + rand(seed, key, axis, i, 'f')) / period;
      v += amp * Math.sin(2 * Math.PI * (f * s + rand(seed, key, axis, i, 'p'))) / (1 + i);
    }
    return v / 1.6;
  });

  // Column-major 4x4 matrices.
  const m4 = {
    perspective(fovy, aspect, near, far) {
      const f = 1 / Math.tan(fovy / 2);
      const nf = 1 / (near - far);
      return new Float32Array([f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) * nf, -1, 0, 0, 2 * far * near * nf, 0]);
    },
    lookAt(eye, at, up) {
      let zx = eye[0] - at[0], zy = eye[1] - at[1], zz = eye[2] - at[2];
      let l = Math.hypot(zx, zy, zz) || 1;
      zx /= l; zy /= l; zz /= l;
      let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx;
      l = Math.hypot(xx, xy, xz) || 1;
      xx /= l; xy /= l; xz /= l;
      const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      return new Float32Array([
        xx, yx, zx, 0, xy, yy, zy, 0, xz, yz, zz, 0,
        -(xx * eye[0] + xy * eye[1] + xz * eye[2]), -(yx * eye[0] + yy * eye[1] + yz * eye[2]), -(zx * eye[0] + zy * eye[1] + zz * eye[2]), 1,
      ]);
    },
    multiply(a, b) {
      const o = new Float32Array(16);
      for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
        let s = 0;
        for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
        o[c * 4 + r] = s;
      }
      return o;
    },
  };

  const glsl = {
    /** A full-screen triangle with no attributes: vUv 0..1 over the screen. */
    screen: 'out vec2 vUv;\nvoid main() {\n  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));\n  vUv = p;\n  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);\n}\n',
    /** The pixel's place in the whole scene (gl_FragCoord is the canvas's, which may hold only a part). */
    frag: 'uniform vec2 kOrigin;\nvec2 fragPx() { return gl_FragCoord.xy + kOrigin; }\n',
    /**
     * Hashes, value noise, fbm and curl noise. Every hash is the seed's own (`kSeed`, set by the kit from
     * the page's seed as each program is used), so whatever a page scatters or shapes with them differs
     * from window to window, and is the same for the same seed.
     */
    noise: `
uniform vec3 kSeed;
// Integer hashes: a float hash (a fract of products) can come out differently where its coordinates are
// large if the shader is compiled another way (fused multiply-adds, reordering: two windows, or two visits
// in one window, drew the scene's edges a couple of steps of 255 apart), and integers do not. A coordinate
// counts to 1/256; the seed's shift (kSeed) is hashed in.
uint kHashU(uint x) { x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return x; }
uint kSeedU() { return uint(floor(kSeed.x * 1000.0 + 0.5)) * 7919u ^ uint(floor(kSeed.y * 1000.0 + 0.5)) * 104729u ^ uint(floor(kSeed.z * 1000.0 + 0.5)) * 1299709u; }
uint kKey(float v) { return uint(int(floor(v * 256.0))); }
float kU01(uint h) { return float(h >> 8u) / 16777216.0; }
uint kH2(vec2 p) { return kHashU(kKey(p.x) ^ kHashU(kKey(p.y) ^ kHashU(kSeedU()))); }
uint kH3(vec3 p) { return kHashU(kKey(p.x) ^ kHashU(kKey(p.y) ^ kHashU(kKey(p.z) ^ kHashU(kSeedU())))); }
float hash11(float p) { return kU01(kHashU(kKey(p) ^ kHashU(kSeedU() + 17u))); }
float hash12(vec2 p) { return kU01(kH2(p)); }
float hash13(vec3 p) { return kU01(kH3(p)); }
vec2 hash22(vec2 p) { uint h = kH2(p); return vec2(kU01(h), kU01(kHashU(h))); }
vec3 hash33(vec3 p) { uint h = kH3(p), g = kHashU(h); return vec3(kU01(h), kU01(g), kU01(kHashU(g))); }
float noise2(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
float noise3(vec3 p) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(mix(hash13(i), hash13(i + vec3(1, 0, 0)), u.x), mix(hash13(i + vec3(0, 1, 0)), hash13(i + vec3(1, 1, 0)), u.x), u.y),
    mix(mix(hash13(i + vec3(0, 0, 1)), hash13(i + vec3(1, 0, 1)), u.x), mix(hash13(i + vec3(0, 1, 1)), hash13(i + vec3(1, 1, 1)), u.x), u.y),
    u.z);
}
float fbm2(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 5; i++) { s += a * noise2(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
float fbm3(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * noise3(p); p = p * 2.03 + 17.1; a *= 0.5; } return s; }
vec3 noise3v(vec3 p) { return vec3(noise3(p), noise3(p + vec3(31.4, 7.1, 3.3)), noise3(p + vec3(-5.2, 17.8, -11.4))) * 2.0 - 1.0; }
vec3 curl(vec3 p) {
  const float e = 0.1;
  vec3 x0 = noise3v(p - vec3(e, 0, 0)), x1 = noise3v(p + vec3(e, 0, 0));
  vec3 y0 = noise3v(p - vec3(0, e, 0)), y1 = noise3v(p + vec3(0, e, 0));
  vec3 z0 = noise3v(p - vec3(0, 0, e)), z1 = noise3v(p + vec3(0, 0, e));
  return vec3((y1.z - y0.z) - (z1.y - z0.y), (z1.x - z0.x) - (x1.z - x0.z), (x1.y - x0.y) - (y1.x - y0.x)) / (2.0 * e);
}
`,
  };

  const HEAD = '#version 300 es\nprecision highp float;\nprecision highp int;\n';

  /**
   * Renderers that draw in software, by the name the engine gives (ANGLE's names SwiftShader and WARP's
   * Microsoft Basic Render Driver; Mesa's llvmpipe, softpipe and lavapipe). The name alone: a probe with
   * failIfMajorPerformanceCaveat would take a second of the webview's few contexts.
   */
  const SOFTWARE = /swiftshader|llvmpipe|softpipe|lavapipe|basic render|software/i;
  /** The renderer's name: the unmasked one where the engine gives it, else its own. */
  const rendererOf = (gl) => {
    try {
      const debug = gl.getExtension('WEBGL_debug_renderer_info');
      return String(gl.getParameter(debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER) || '');
    } catch (e) { return ''; }
  };
  /** Whether a page animates on software WebGL: Termpaper's setting, or the `software` parameter. */
  const softwareAllowed = () => (given && given.software === true) || flag('software');

  /**
   * Runs the page: `o.name`, its frame rate cap `o.fps` (the `fps` parameter may lower it), `o.lines`
   * with `o.pixelated` for a fixed grid this many pixels tall (else the quality sets the target's scale;
   * the `scale` parameter may lower either), `o.slicePixels` for a costly page (the pixels it draws within
   * one display frame: a larger target is drawn a band of rows at a time, up to 16 bands), `o.pixelated`
   * to scale up without smoothing, `o.depth` for a depth buffer, the still picture `o.still` (CSS) for no
   * WebGL2, and `o.setup(api)`, which returns { draw(t), resize?(w, h) } (`t` in local seconds; `w`, `h`
   * the whole scene's size). The page listens to sound while its Sound strength is above 0.
   */
  function start(o) {
    state.page = o.name;
    const cap = Math.max(1, o.fps || 30);
    const fps = Math.min(cap, num('fps', cap, 1, cap));
    state.fps = fps;
    const scale = num('scale', 1, 0.1, 1);
    let gl = null;
    let app = null;
    /** The time of the frame being drawn (local ms). */
    let frameAt = now();
    let running = false;
    let told = false;
    let timer = 0;
    let raf = 0;
    let due = 0;
    const stop = () => {
      running = false;
      clearTimeout(timer);
      if (raf) cancelAnimationFrame(raf);
      timer = 0;
      raf = 0;
    };
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;left:0;top:0;width:100%;height:100%;display:block'
      + (o.pixelated ? ';image-rendering:crisp-edges;image-rendering:pixelated' : '');
    /** The part of the page this window shows (Termpaper's word, in screen space), in CSS px; null: all. */
    let part = null;
    /** Drawn round the part, for what bleeds over its edge (glow, bokeh), in CSS px. */
    const MARGIN = 24;
    /** The whole scene's size and the canvas's corner in it (from the bottom, as GL counts), in target px. */
    let full = [1, 1];
    let origin = [0, 0];
    document.body.appendChild(canvas);
    const still = (why, kind) => {
      stop();
      state.gl = kind;
      state.error = why;
      canvas.style.display = 'none';
      html.style.background = o.still || '#000';
      html.dataset.background = kind;
      if (why) html.dataset.error = why;
    };
    followListening();
    try {
      gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: !!o.depth, stencil: false, preserveDrawingBuffer: false, powerPreference: 'low-power' });
    } catch (e) { gl = null; }
    if (!gl) return still('no WebGL2', 'none');
    state.renderer = rendererOf(gl);
    // (WebKitGTK names every renderer "Apple GPU": there Termpaper says, as `softwareGl`, what the system has.)
    state.software = SOFTWARE.test(state.renderer) || !!(given && given.softwareGl === true);
    if (state.software && !softwareAllowed()) {
      // No GPU: the still picture, which costs nothing; the context goes back at once.
      const lose = gl.getExtension('WEBGL_lose_context');
      if (lose) lose.loseContext();
      gl = null;
      return still(`WebGL is drawn in software (${state.renderer || 'no GPU'}): a still picture (Animate without a GPU is off)`, 'software');
    }
    /** The target's pixels a CSS px: the device's by the quality (a page on a fixed grid: the grid's). */
    const ratio = () => (o.lines && o.pixelated
      ? o.lines * Math.sqrt(scale) / Math.max(1, innerHeight)
      : (window.devicePixelRatio || 1) * Math.max(0.05, quality()) * scale);
    /** The layout for now: the whole scene's size, and the canvas's rect in it (from the top). */
    const layout = () => {
      const r = ratio();
      const fw = Math.max(1, Math.round(innerWidth * r)), fh = Math.max(1, Math.round(innerHeight * r));
      let x0 = 0, y0 = 0, x1 = fw, y1 = fh;
      if (part) {
        const clamp = (v, hi) => Math.max(0, Math.min(hi, v));
        x0 = clamp(Math.floor((part.x - MARGIN) * r), fw);
        y0 = clamp(Math.floor((part.y - MARGIN) * r), fh);
        x1 = Math.max(x0 + 1, clamp(Math.ceil((part.x + part.w + MARGIN) * r), fw));
        y1 = Math.max(y0 + 1, clamp(Math.ceil((part.y + part.h + MARGIN) * r), fh));
      }
      return { r, fw, fh, x0, y0, x1, y1 };
    };
    /** Set once the viewport is the kit's: the screen's viewport shifted again for a moved corner. */
    let afterLayout = () => {};
    /** Set once the harness's hashing is set up: a new layout is hashed afresh at the next frame. */
    let relaid = () => {};
    const apply = (l) => {
      const cw = l.x1 - l.x0, ch = l.y1 - l.y0;
      const grew = l.fw !== full[0] || l.fh !== full[1];
      full = [l.fw, l.fh];
      origin = [l.x0, l.fh - l.y1];
      if (part) {
        Object.assign(canvas.style, { left: `${l.x0 / l.r}px`, top: `${l.y0 / l.r}px`, width: `${cw / l.r}px`, height: `${ch / l.r}px` });
      } else Object.assign(canvas.style, { left: '0px', top: '0px', width: '100%', height: '100%' });
      state.full = [l.fw, l.fh];
      state.part = part ? [part.x, part.y, part.w, part.h] : null;
      state.dpr = window.devicePixelRatio || 1;
      state.ratio = Math.round(l.r * 10000) / 10000;
      if (cw !== canvas.width || ch !== canvas.height || !state.width) {
        canvas.width = cw;
        canvas.height = ch;
        state.remakes++;
      }
      state.width = cw;
      state.height = ch;
      if (grew && app && app.resize) app.resize(l.fw, l.fh);
      afterLayout();
      relaid();
    };
    // A resize remakes the target only once it has ended (no resize for SETTLE ms): meanwhile the last one
    // is stretched. A move of the part alone (a window moved in screen space) is drawn at once.
    const SETTLE = 300;
    let settle = 0;
    const size = (atOnce) => {
      const l = layout();
      const same = l.x1 - l.x0 === canvas.width && l.y1 - l.y0 === canvas.height && l.fw === full[0] && l.fh === full[1];
      clearTimeout(settle);
      if (atOnce || same || !state.width) apply(l);
      else settle = setTimeout(() => apply(layout()), SETTLE);
    };
    size(true);

    const vao = gl.createVertexArray();
    // The page draws the whole scene's coordinates (`width`, `height`, and its viewports in them); on the
    // screen the kit shifts each viewport by the canvas's corner, so only the part's pixels are drawn, and
    // a program that declares `kOrigin` (glsl.frag's fragPx) is told the shift for its own pixel patterns.
    // While the whole scene is captured (`capture`), the screen is a target of the whole scene's size.
    let capture = null;
    let onScreen = true;
    const rawBind = gl.bindFramebuffer.bind(gl), rawViewport = gl.viewport.bind(gl), rawUse = gl.useProgram.bind(gl);
    // The viewport last asked for, set again (shifted or not) whenever the target changes.
    let asked = [0, 0, 1, 1];
    const setViewport = () => (onScreen && !capture
      ? rawViewport(asked[0] - origin[0], asked[1] - origin[1], asked[2], asked[3])
      : rawViewport(asked[0], asked[1], asked[2], asked[3]));
    gl.bindFramebuffer = (target, fb) => {
      if (target === gl.READ_FRAMEBUFFER) return rawBind(target, fb);
      onScreen = fb === null;
      rawBind(target, fb === null ? (capture ? capture.fbo : slicing ? kept.fbo : null) : fb);
      setViewport();
      if (slicing) { if (onScreen) scissorScreen(); else gl.disable(gl.SCISSOR_TEST); }
    };
    gl.viewport = (x, y, w, h) => { asked = [x, y, w, h]; setViewport(); };
    afterLayout = () => { setViewport(); whole = true; };
    // Progressive drawing, for a costly page whose target holds more pixels than it draws in a display
    // frame (`o.slicePixels`): it is drawn into a kept picture (`kept`) a band of rows at a time, round
    // `slices` bands, and the whole kept picture is shown each frame, so the display keeps its rate and a
    // full-quality picture completes over a few frames. The page's own passes at the whole scene's size
    // are cut to the same band where it says so (`slice`). A new layout, a capture and a probe draw whole.
    let slices = 1, band = 0, kept = null, slicing = false, whole = true;
    const keptFor = () => {
      const w = canvas.width, h = canvas.height;
      if (kept && kept.w === w && kept.h === h) return kept;
      if (kept) { gl.deleteTexture(kept.tex); gl.deleteFramebuffer(kept.fbo); if (kept.depth) gl.deleteRenderbuffer(kept.depth); }
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      const fbo = gl.createFramebuffer();
      rawBind(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      let depth = null;
      if (o.depth) {
        depth = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, w, h);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      }
      rawBind(gl.FRAMEBUFFER, null);
      kept = { tex, fbo, depth, w, h };
      return kept;
    };
    /** This frame's band, as rows of the canvas [y0, y1) from the bottom. */
    const bandRows = () => {
      const h = canvas.height;
      return [Math.floor(band * h / slices), Math.floor((band + 1) * h / slices)];
    };
    const scissorScreen = () => {
      const [y0, y1] = bandRows();
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, y0, canvas.width, y1 - y0);
    };
    gl.useProgram = (p) => {
      rawUse(p);
      const at = p && p.u ? p.u.kOrigin : null;
      if (at) gl.uniform2f(at, capture ? 0 : origin[0], capture ? 0 : origin[1]);
      const own = p && p.u ? p.u.kSeed : null;
      if (own) gl.uniform3fv(own, seedShift());
    };
    // The seed's shift of the shaders' hashes (glsl.noise): three numbers 0 to 97, kept per seed.
    let shiftFor = null, shift = null;
    const seedShift = () => {
      const s = seed();
      if (shiftFor !== s) { shiftFor = s; shift = [0, 1, 2].map((i) => Math.round(rand(s, 'kSeed', i) * 97 * 1000) / 1000); }
      return shift;
    };
    const program = (vs, fs, varyings) => {
      const shader = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, HEAD + src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) {
          throw new Error(`${type === gl.VERTEX_SHADER ? 'vertex' : 'fragment'} shader: ${gl.getShaderInfoLog(s)}`);
        }
        return s;
      };
      const p = gl.createProgram();
      gl.attachShader(p, shader(gl.VERTEX_SHADER, vs));
      gl.attachShader(p, shader(gl.FRAGMENT_SHADER, fs || 'out vec4 o;\nvoid main() { o = vec4(0.0); }\n'));
      if (varyings) gl.transformFeedbackVaryings(p, varyings, gl.INTERLEAVED_ATTRIBS);
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`link: ${gl.getProgramInfoLog(p)}`);
      const found = new Map();
      p.u = new Proxy({}, {
        get: (_, name) => {
          if (!found.has(name)) found.set(name, gl.getUniformLocation(p, name));
          return found.get(name);
        },
      });
      return p;
    };
    const buffer = (data, usage) => {
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, usage || gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      return b;
    };
    /** A vertex array for `prog` from parts: { buffer, layout: [[name, floats]...], divisor }. */
    const mesh = (prog, parts) => {
      const v = gl.createVertexArray();
      gl.bindVertexArray(v);
      for (const part of parts) {
        gl.bindBuffer(gl.ARRAY_BUFFER, part.buffer);
        const stride = part.layout.reduce((s, [, n]) => s + n, 0) * 4;
        let off = 0;
        for (const [name, n] of part.layout) {
          const loc = gl.getAttribLocation(prog, name);
          if (loc >= 0) {
            gl.enableVertexAttribArray(loc);
            gl.vertexAttribPointer(loc, n, gl.FLOAT, false, stride, off);
            gl.vertexAttribDivisor(loc, part.divisor || 0);
          }
          off += n * 4;
        }
      }
      gl.bindVertexArray(null);
      gl.bindBuffer(gl.ARRAY_BUFFER, null);
      return v;
    };
    // A cycle's start for the seed: a fraction of its period (per period), the same for `loop`, `phase`
    // and `lap`, so a count of cycles turns over exactly when its loop does.
    const cycleStart = (period) => rand(seed(), 'cycle', Math.round(period * 1e4));
    // The periods the page's cycles were asked for (the continuity reading checks each one's wrap).
    const periodsAsked = new Set();
    const cycleAt = (period) => {
      periodsAsked.add(period);
      const ms = period * 1000;
      return ((((frameAt % ms) + ms) % ms) / ms + cycleStart(period)) % 1;
    };
    const api = {
      gl, canvas, num, param, flag, color, has, query, rand, stream, m4, glsl, program, buffer, mesh, env, path,
      /** The time of the frame being drawn (local ms). */
      now: () => frameAt,
      /**
       * The frame's time within a cycle of `period` seconds, 0 to 1: precise however late the clock, and
       * started at a point of its own for the seed and the period (so two windows' motions are not in step).
       */
      loop: (period) => cycleAt(period),
      /** The same as an angle, 0 to 2 pi. */
      phase: (period) => 2 * Math.PI * cycleAt(period),
      /**
       * A clock running at the rate setting `id` (a range the manifest marks `clock`), in seconds: kept
       * where it was at each change of rate (Termpaper saves the change's real time, `<id>-t0`, and the
       * clock's time then, `<id>-c0`), so it never jumps; `now x rate` before any change. `at`: the clock
       * at another moment (local ms), by the same rate and change.
       */
      clock: (id, rate, at = frameAt) => {
        const r = num(id, rate);
        const utc = at + new Date(at).getTimezoneOffset() * 60000;
        return num(`${id}-c0`, 0) + (utc - num(`${id}-t0`, 0)) / 1000 * r;
      },
      /** When the page opened (local ms, as `now`): see `opened` above. */
      opened,
      /**
       * How many cycles of `period` seconds have begun: it steps up exactly as `loop(period)` goes back to
       * 0 (a page that counts cycles itself would step at another moment than its loop's: a jump).
       */
      lap: (period) => { periodsAsked.add(period); return Math.floor(frameAt / (period * 1000) + cycleStart(period)); },
      /** The sound's events of the last 10 s at the frame's time, each { t, range, strength }, with its `age` in s. */
      events: () => eventsAt(frameAt).map((e) => ({ ...e, age: (frameAt - e.t) / 1000 })),
      /** A slow gate (see gateAt), 0 to 1, for the frame's time. */
      gate: (name, over) => gateAt(frameAt, name, over),
      /**
       * The sum of pushes (env.push with `shape`) of the events `pick` keeps, each by its strength, bounded
       * (`bounded`): one onset's push as it is, a run of them close together never past 1.5.
       */
      pushes(shape, pick = () => true) {
        let sum = 0;
        for (const e of eventsAt(frameAt)) if (pick(e)) sum += e.strength * env.push((frameAt - e.t) / 1000, shape);
        return bounded(sum);
      },
      /** A sum of envelopes bounded softly: itself up to 1, then easing toward 1.5 (for a page's own sums). */
      bounded,
      /** The frames heard in the last `ms` (the live trace's: raw, as Termpaper sent them). */
      frames: (ms) => framesAt(frameAt, ms),
      /** The sound heard `ago` s before the frame: { spectrum, level, ranges, brightness, intensity } (heardAt). */
      heard: (ago = 0) => heardAt(frameAt - ago * 1000),
      /** The beat at the frame's time: { bpm, confidence, phase, count } (beatAt). */
      beat: () => beatAt(frameAt),
      /**
       * A push (env.push with `shape`) from the last beat, by the beat's confidence and Sound strength: a
       * pulse on every beat that keeps time through a fill or a break; 0 without a beat.
       */
      beatPulse(shape) {
        const b = beatAt(frameAt);
        if (!(b.bpm > 0)) return 0;
        return env.push(b.phase * 60 / b.bpm, shape) * b.confidence * amount();
      },
      /** How much the sound moves the page, 0 to 1: Sound strength taken in equal ratios (amountOf). */
      get strength() { return amount(); },
      get seed() { return seed(); },
      get quality() { return quality(); },
      /** The whole scene's size in target pixels (the canvas may hold only a part of it). */
      get width() { return full[0]; },
      get height() { return full[1]; },
      /** The tier of work (0 to 3) the quality asks for, and the value of a list for it (`tiered(a, b, c, d)`). */
      get tier() { return tier(); },
      tiered: (...v) => v[Math.min(v.length - 1, tier())],
      /** The four star groups' brightness at the frame's time (see starsAt): each 0.42 to 0.72 at rest, lifted toward about 1.2 by onsets. */
      stars: () => {
        const v = starsAt(frameAt, seed());
        state.stars = v.map((x) => Math.round(x * 100) / 100);
        state.starsHeard = v.heard;
        // With made-up onsets (the harness's), whether they lit the groups in turn: the latest's group
        // brightest, each earlier one's dimmer.
        if (forcedEvents && forcedEvents.length) {
          const n = forcedEvents.filter((e) => e.ago < 6).length;
          let inTurn = n > 0;
          for (let i = 1; i < Math.min(n, 4); i++) if (!(v.lift[(n - i) % 4] > v.lift[(n - i - 1) % 4])) inTurn = false;
          state.starsInTurn = inTurn;
        }
        return v;
      },
      /**
       * While drawing progressively, cuts the page's own pass into the frame's band (for a target of the
       * whole scene's size, bound now); `unslice` lifts the cut. Nothing otherwise.
       */
      slice() {
        if (!slicing) return;
        const [y0, y1] = bandRows();
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(0, y0 + origin[1], full[0], y1 - y0);
      },
      unslice() { if (slicing) gl.disable(gl.SCISSOR_TEST); },
      /** What `termpaperInfo` adds of the page's own (`extra`). */
      info(f) { more = f; },
      /** Whether the page has its scene yet (until it has, its picture's readings wait). */
      ready(on) { state.ready = !!on; },
      /** Draws the full-screen triangle (glsl.screen) with the program in use. */
      fullscreen() {
        gl.bindVertexArray(vao);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
    };
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      still('the WebGL context was lost', 'lost');
    });
    try {
      app = o.setup(api);
    } catch (e) {
      return still(String((e && e.message) || e), 'failed');
    }
    state.gl = 'webgl2';
    html.dataset.background = 'running';
    // With the gputime parameter, each frame's GPU time where the engine can tell it (a timer query).
    const gpuTimer = num('gputime', 0) ? gl.getExtension('EXT_disjoint_timer_query_webgl2') : null;
    const timing = [];
    const timed = (draw) => {
      if (!gpuTimer) return draw();
      const q = gl.createQuery();
      gl.beginQuery(gpuTimer.TIME_ELAPSED_EXT, q);
      try { draw(); } finally { gl.endQuery(gpuTimer.TIME_ELAPSED_EXT); }
      timing.push(q);
      while (timing.length && gl.getQueryParameter(timing[0], gl.QUERY_RESULT_AVAILABLE)) {
        const done = timing.shift();
        if (!gl.getParameter(gpuTimer.GPU_DISJOINT_EXT)) {
          const ms = gl.getQueryParameter(done, gl.QUERY_RESULT) / 1e6;
          state.gpuMs = state.gpuMs === null ? ms : Math.round((state.gpuMs * 0.9 + ms * 0.1) * 1000) / 1000;
        }
        gl.deleteQuery(done);
      }
      if (timing.length > 8) gl.deleteQuery(timing.shift());
    };
    // A resize, heard or found at a frame (an engine may hold its event back): each restarts the wait.
    let seen = [innerWidth, innerHeight, window.devicePixelRatio || 1];
    const resized = () => {
      const current = [innerWidth, innerHeight, window.devicePixelRatio || 1];
      if (current.every((v, i) => v === seen[i])) return;
      seen = current;
      if (state.gl === 'webgl2') size(false);
    };
    addEventListener('resize', resized);
    // Termpaper's word of the part this window shows (screen space), or null for the whole page.
    addEventListener('message', (e) => {
      if (e.source !== window.parent || !e.data || e.data.termpaperBackground !== 'part') return;
      const v = e.data.part;
      const next = v && [v.x, v.y, v.w, v.h].every(Number.isFinite) && v.w > 0 && v.h > 0 ? { x: v.x, y: v.y, w: v.w, h: v.h } : null;
      if (JSON.stringify(next) === JSON.stringify(part)) return;
      part = next;
      if (state.gl === 'webgl2') size(false);
    });

    // With the pixelhash parameter, a hash of the whole scene the frame drew (the harness compares
    // windows' with it), drawn again off screen at the whole scene's size every half second; and how
    // much of the canvas matches that scene where it lies in it (`partMatch`: its parts line up).
    const hashing = num('pixelhash', 0) > 0;
    let readBack = new Uint8Array(0);
    const hashOf = (px) => {
      let hash = 0x811c9dc5;
      for (let i = 0; i < px.length; i += 4) hash = Math.imul(hash ^ (px[i] | (px[i + 1] << 8) | (px[i + 2] << 16)), 0x01000193);
      return (hash >>> 0).toString(16);
    };
    /** 32 x 18 blocks' mean light, 0 to 255, of pixels `px` (`w` x `h`, RGBA). */
    const signature = (px, w, h) => {
      const sig = [];
      for (let j = 0; j < 18; j++) for (let i = 0; i < 32; i++) {
        const x0 = Math.floor(i * w / 32), x1 = Math.floor((i + 1) * w / 32), y0 = Math.floor(j * h / 18), y1 = Math.floor((j + 1) * h / 18);
        let sum = 0, n = 0;
        for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) { const q = (y * w + x) * 4; sum += 0.3 * px[q] + 0.59 * px[q + 1] + 0.11 * px[q + 2]; n++; }
        sig.push(n ? Math.round(sum / n * 10) / 10 : 0);
      }
      return sig;
    };
    /**
     * The scene's edges' light, finely: the mean of 8-pixel-deep blocks along each side (32 along the top
     * and bottom, 18 down each side), to a hundredth: where a shader compiled another way first shows.
     */
    const edgeSignature = (px, w, h) => {
      const out = [];
      const block = (x0, y0, x1, y1) => {
        let sum = 0, n = 0;
        for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) { const q = (y * w + x) * 4; sum += 0.3 * px[q] + 0.59 * px[q + 1] + 0.11 * px[q + 2]; n++; }
        out.push(n ? Math.round(sum / n * 100) / 100 : 0);
      };
      for (let i = 0; i < 32; i++) { const x0 = Math.floor(i * w / 32), x1 = Math.floor((i + 1) * w / 32); block(x0, 0, x1, 8); block(x0, h - 8, x1, h); }
      for (let j = 0; j < 18; j++) { const y0 = Math.floor(j * h / 18), y1 = Math.floor((j + 1) * h / 18); block(0, y0, 8, y1); block(w - 8, y0, w, y1); }
      return out;
    };
    /** What the canvas holds now, read back into `readBack` (reused from read to read). */
    const readCanvas = () => {
      const w = canvas.width, h = canvas.height;
      if (readBack.length !== w * h * 4) readBack = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, readBack);
      return readBack;
    };
    /** The signature of what the canvas holds now. */
    const canvasSig = () => signature(readCanvas(), canvas.width, canvas.height);
    /** A hash of the canvas's pixels (every one: a change of a point or a line a pixel wide shows in it). */
    const pixelHash = () => hashOf(readCanvas());
    let capturedAt = -Infinity;
    relaid = () => { capturedAt = -Infinity; };
    const captureWhole = (at) => {
      const [fw, fh] = full;
      const fbo = gl.createFramebuffer();
      const tex = gl.createRenderbuffer();
      rawBind(gl.FRAMEBUFFER, fbo);
      gl.bindRenderbuffer(gl.RENDERBUFFER, tex);
      gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, fw, fh);
      gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, tex);
      let depth = null;
      if (o.depth) {
        depth = gl.createRenderbuffer();
        gl.bindRenderbuffer(gl.RENDERBUFFER, depth);
        gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT24, fw, fh);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, depth);
      }
      const whole = new Uint8Array(fw * fh * 4);
      const mine = new Uint8Array(canvas.width * canvas.height * 4);
      try {
        rawBind(gl.FRAMEBUFFER, null);
        gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, mine);
        capture = { fbo };
        rawBind(gl.FRAMEBUFFER, fbo);
        onScreen = true;
        rawViewport(0, 0, fw, fh);
        gl.clear(gl.COLOR_BUFFER_BIT | (o.depth ? gl.DEPTH_BUFFER_BIT : 0));
        drawAt(at);
        rawBind(gl.FRAMEBUFFER, fbo);
        gl.readPixels(0, 0, fw, fh, gl.RGBA, gl.UNSIGNED_BYTE, whole);
      } finally {
        capture = null;
        rawBind(gl.FRAMEBUFFER, null);
        onScreen = true;
        setViewport();
        gl.deleteFramebuffer(fbo);
        gl.deleteRenderbuffer(tex);
        if (depth) gl.deleteRenderbuffer(depth);
      }
      state.pixels = hashOf(whole);
      // And a coarse one: 16 x 16 blocks' mean colors, to a 32nd (what a picture is, not its last bits).
      {
        let hc = 0x811c9dc5;
        for (let by = 0; by < fh; by += 16) for (let bx = 0; bx < fw; bx += 16) {
          let r = 0, g = 0, b = 0, n = 0;
          for (let y = by; y < Math.min(fh, by + 16); y++) for (let x = bx; x < Math.min(fw, bx + 16); x++) { const i = (y * fw + x) * 4; r += whole[i]; g += whole[i + 1]; b += whole[i + 2]; n++; }
          hc = Math.imul(hc ^ (((r / n) >> 3) | (((g / n) >> 3) << 5) | (((b / n) >> 3) << 10)), 0x01000193);
        }
        state.pixelsCoarse = (hc >>> 0).toString(16);
        // And a signature: 32 x 18 blocks' mean light, 0 to 255 (the harness compares windows' within a
        // tolerance: a GPU may draw the same frame twice a few last bits apart).
        state.pixelsSig = signature(whole, fw, fh);
        state.pixelsEdge = edgeSignature(whole, fw, fh);
      }
      let same = 0, n = 0;
      const [ox, oy] = origin;
      for (let y = 0; y < canvas.height; y += 2) for (let x = 0; x < canvas.width; x += 2) {
        const a = (y * canvas.width + x) * 4, b = ((y + oy) * fw + x + ox) * 4;
        n++;
        if (Math.abs(mine[a] - whole[b]) <= 3 && Math.abs(mine[a + 1] - whole[b + 1]) <= 3 && Math.abs(mine[a + 2] - whole[b + 2]) <= 3) same++;
      }
      state.partMatch = n ? Math.round(same / n * 1000) / 1000 : null;
      state.partLinesUp = state.partMatch !== null && state.partMatch >= 0.995;
    };
    /** A frame drawn for local time `at` (ms): the page's draw, with the time and sound of that moment. */
    const drawAt = (at) => {
      frameAt = at;
      const events = eventsAt(at);
      const counts = { bass: 0, mid: 0, midHigh: 0, high: 0 };
      for (const e of events) counts[e.range]++;
      state.events = counts;
      app.draw(at / 1000);
    };
    // With the probe parameter (the harness's), the page measured once: its picture with no sound, with an
    // onset of each range 50 ms ago, and with all four 10.5 s ago (which must be the no-sound picture).
    const probing = num('probe', 0) > 0;
    const measure = () => {
      const at = now();
      const one = (events) => {
        probe = { events, gates: {} };
        drawAt(at);
        return pixelHash();
      };
      const result = {};
      try {
        result.none = one([]);
        for (const r of RANGES) result[r] = one([{ range: r, ago: 0.05, strength: 1 }]);
        result.old = one(RANGES.map((r) => ({ range: r, ago: 10.5, strength: 1 })));
        // The verdicts: each range's onset changes the picture within 100 ms, and 10 s after the last
        // event the picture is the no-sound one again.
        result.reacts = Object.fromEntries(RANGES.map((r) => [r, result[r] !== result.none]));
        result.settles = result.old === result.none;
      } finally {
        probe = null;
      }
      drawAt(at);
      state.probe = result;
    };
    // With the continuity parameter (the harness's), the page drawn without sound at its own frame steps
    // over 4 s from now, and how much its picture changes from each frame to the next (the mean of its
    // signature's blocks' changes): a frame changing far more than the frames round it is a jump (a
    // cycle counted apart from its loop, a value re-picked, a wrap), where a motion speeding up changes
    // each frame a little more than the last. `continuity` says how it went: the median and largest
    // change, the largest spike (a change over the mean of the two before and the two after it, counted
    // only where it changes the picture at all: more than 0.08 of 255) and where it is (ms from the
    // start); then each cycle the page asked for (`loop`, `phase`, `lap`) across its next wrap, a spike
    // there (`wraps`); and `smooth`: no spike of 3 or more.
    const continuing = num('continuity', 0) > 0;
    /** A change `c` against the mean of the changes `round` it, where it changes the picture at all (over 0.08 of 255). */
    const spikeOf = (c, round) => {
      const near = round.reduce((sum, v) => sum + v, 0) / round.length;
      return c > 0.08 ? c / Math.max(near, 0.02) : 0;
    };
    const measureContinuity = () => {
      const at = now(), step = 1000 / fps, n = Math.round(4000 / step);
      const changes = [];
      let last = null;
      try {
        probe = { events: [], gates: {} };
        for (let i = 0; i <= n; i++) {
          drawAt(at + i * step);
          const sig = canvasSig();
          if (last) changes.push(sig.reduce((sum, v, j) => sum + Math.abs(v - last[j]), 0) / sig.length);
          last = sig;
        }
      } finally {
        probe = null;
      }
      // Each cycle the page asked for, across its next wrap (a phase scaled by a fraction, or counted
      // apart from its loop, steps there): the change over the wrap against the changes either side.
      const wraps = [];
      try {
        probe = { events: [], gates: {} };
        for (const period of [...periodsAsked].filter((v) => v * 1000 > step * 4).sort((a, b) => a - b).slice(0, 24)) {
          const ms = period * 1000;
          const from = ((((at % ms) + ms) % ms) / ms + cycleStart(period)) % 1;
          const wrapAt = at + Math.ceil((1 - from) * ms);
          const sigs = [-2, -1, 0, 1].map((i) => { drawAt(wrapAt + i * step); return canvasSig(); });
          const ch = [1, 2, 3].map((i) => sigs[i].reduce((sum, v, j) => sum + Math.abs(v - sigs[i - 1][j]), 0) / sigs[i].length);
          wraps.push({ period, spike: +spikeOf(ch[1], [ch[0], ch[2]]).toFixed(1) });
        }
      } finally {
        probe = null;
      }
      drawAt(at);
      const sorted = [...changes].sort((a, b) => a - b);
      const median = sorted[Math.floor(sorted.length / 2)];
      const largest = sorted[sorted.length - 1];
      let spike = 0, spikeAt = -1;
      changes.forEach((c, i) => {
        const round = [changes[i - 2], changes[i - 1], changes[i + 1], changes[i + 2]].filter((v) => v !== undefined);
        const r = spikeOf(c, round);
        if (r > spike) { spike = r; spikeAt = i; }
      });
      state.continuity = {
        frames: changes.length, stepMs: +step.toFixed(1),
        median: +median.toFixed(3), largest: +largest.toFixed(3),
        spike: +spike.toFixed(1), atMs: spikeAt < 0 ? null : Math.round((spikeAt + 1) * step),
        wraps, smooth: spike < 3 && wraps.every((w) => w.spike < 3),
        changes: changes.map((c) => +c.toFixed(2)),
      };
    };
    // A change of quality or settings: the size follows, listening follows Sound strength; the page hears
    // it (`onParams`).
    changed.add(() => {
      followListening();
      state.quality = quality();
      state.tier = tier();
      state.seed = seed();
      if (state.gl === 'webgl2') size(true);
    });
    state.quality = quality();
    state.tier = tier();
    state.seed = seed();
    const interval = 1000 / fps;
    const plan = () => {
      timer = setTimeout(() => {
        timer = 0;
        raf = requestAnimationFrame(frame);
      }, Math.max(0, due - performance.now() - 4));
    };
    let heldFrom = null, lastWall = null, lastDraw = 0;
    const frame = (stamp) => {
      raf = 0;
      if (!running) return;
      {
        const wall = performance.now();
        if (heldFrom === null && state.ready) heldFrom = wall + 1000;
        if (heldFrom !== null && wall > heldFrom && lastWall !== null && wall - lastWall > state.held.worstMs) state.held = { worstMs: Math.round(wall - lastWall), drawMs: Math.round(lastDraw), frame: state.drawn, ok: wall - lastWall < 200 };
        lastWall = wall;
      }
      resized();
      try {
        const at = now();
        // How many bands: the canvas's pixels over what the page draws in a frame (at most 16).
        // The harness may ask for a smaller share (`slicepixels`) to see the bands at any size.
        const per = num('slicepixels', o.slicePixels || 0, 0);
        slices = per > 0 ? Math.max(1, Math.min(16, Math.ceil(canvas.width * canvas.height / per))) : 1;
        state.slices = slices;
        state.sliced = slices > 1;
        if (slices > 1) {
          keptFor();
          slicing = !whole;
          band = state.drawn % slices;
          if (!slicing) { slicing = true; band = 0; slices = 1; }
          rawBind(gl.FRAMEBUFFER, kept.fbo);
          onScreen = true;
          setViewport();
          if (slices > 1) scissorScreen(); else gl.disable(gl.SCISSOR_TEST);
          try { timed(() => drawAt(at)); } finally {
            gl.disable(gl.SCISSOR_TEST);
            slicing = false;
            whole = false;
            // The whole kept picture onto the screen.
            rawBind(gl.READ_FRAMEBUFFER, kept.fbo);
            rawBind(gl.DRAW_FRAMEBUFFER, null);
            gl.blitFramebuffer(0, 0, kept.w, kept.h, 0, 0, kept.w, kept.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
            rawBind(gl.READ_FRAMEBUFFER, null);
            rawBind(gl.FRAMEBUFFER, null);
            onScreen = true;
            setViewport();
          }
        } else timed(() => drawAt(at));
        if (hashing && state.ready && performance.now() - capturedAt > 500) {
          capturedAt = performance.now();
          captureWhole(at);
        }
        if (probing && state.ready && !state.probe) measure();
        if (continuing && state.ready && !state.continuity) measureContinuity();
      } catch (e) {
        return still(String((e && e.message) || e), 'failed');
      }
      state.drawn++;
      if (lastWall !== null) lastDraw = performance.now() - lastWall;
      due = Math.max(due + interval, stamp + interval * 0.5);
      plan();
    };
    // Paused while the page is hidden, or Termpaper says its window is (hide and show).
    const followVisibility = () => {
      if (told || document.visibilityState === 'hidden') {
        stop();
        state.paused = true;
        lastWall = null;
      } else if (!running && state.gl === 'webgl2') {
        running = true;
        state.paused = false;
        due = performance.now();
        plan();
      }
    };
    document.addEventListener('visibilitychange', followVisibility);
    addEventListener('message', (e) => {
      if (e.source !== window.parent || !e.data) return;
      const what = e.data.termpaperBackground;
      if (what !== 'hide' && what !== 'show') return;
      told = what === 'hide';
      followVisibility();
    });
    followVisibility();
  }

  /** Calls `f` at each change of the page's quality, settings or seed; a function that stops it. */
  const onParams = (f) => { changed.add(f); return () => changed.delete(f); };

  return { start, num, param, has, query, rand, stream, now, onParams, m4, glsl, env, path, RANGES, starsAt,
    /** @internal The sound's record, for the kit's tests. */
    sound: { keep, localOf, onsetsAt, heardAt, beatAt, gateAt, eventsAt }, amountOf, follow, peakStep, bounded, steadied, SMOOTH, PEAK, get seed() { return seed(); }, get quality() { return quality(); } };
})();
// ---- end of the kit ----
