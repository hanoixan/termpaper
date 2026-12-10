/**
 * A frame-timing log for finding a stall (TERMPAPER_TRACE_FRAMES=1 in the app's environment;
 * window_platform says so at start). Off by default: then nothing here runs but a flag check (and a
 * closure) where the timed code runs. On, each second in which the window drew a frame, or its main thread
 * was held, writes one line to termpaper.log:
 *
 * - frames: those in which any animation-frame callback ran (xterm draws in one; a frame with none is
 *   the engine's alone and is not seen), the longest of them (from the frame's start to its last
 *   callback's end), and the longest gap between two of them (under 5 s: a longer one is the window
 *   at rest);
 * - the engine's rendering after a frame's callbacks (style, layout, paint, compositing), the longest:
 *   how long after the frame's last callback a message posted from its first one ran;
 * - the longest the main thread was held: how late a 100 ms timer ran. A long gap between frames with
 *   the main thread free was spent outside the page's thread (the engine's compositing, the GPU, the
 *   window server). A hold of a second or more is written at once, with the trail of the last things
 *   that ran before it (timed parts as `name+` and `name-ms`, frames, wheel events, renderings), each
 *   at its time in ms;
 * - the main thread's time, and how many times, in each of: the scroll bar's draws; the mini split's
 *   sync with its pane (opening it included), and its own steps: open, fill (the pane's screen written
 *   to it), place, its wheel handler, close; xterm's parsing (each terminal's `_innerWrite`); xterm's
 *   renders (each pane's and mini split's `_renderRows`, the WebGL draw included); xterm's wheel handling (a flood of momentum wheel events shows here and in the
 *   wheel count); making a WebGL context (a pane's or a mini split's addon); xterm's texture atlas
 *   being made again (`_refreshCharAtlas`) and glyphs drawn into it (`_drawToCache`); a freeze's
 *   capture (src/freeze, the macOS snapshot included);
 * - WebGL contexts lost, wheel and scroll events;
 * - each shown pane's renderer, and the mini splits open; whether a background image is set; whether
 *   the window was hidden (its timers throttled: no hold is counted then) or focused; whether
 *   the mini split is off by TERMPAPER_NO_MINI_SPLIT.
 *
 * A quiet second writes nothing, so the log grows only while the window draws.
 */
import type { Terminal } from '@xterm/xterm';
import { log } from './log';

const BUCKETS = [
  'scrollBar', 'miniSplit', 'miniOpen', 'miniFill', 'miniPlace', 'miniWheel', 'miniClose',
  'render', 'parse', 'wheel', 'context', 'atlas', 'glyphs', 'capture',
] as const;
type Bucket = typeof BUCKETS[number];
const LABELS: Record<Bucket, string> = {
  scrollBar: 'scroll bar', miniSplit: 'mini split sync', miniOpen: 'mini split open', miniFill: 'mini split fill',
  miniPlace: 'mini split place', miniWheel: 'mini split wheel', miniClose: 'mini split close', render: 'xterm render',
  parse: 'xterm parse', wheel: 'xterm wheel', context: 'WebGL context made', atlas: 'atlas made again', glyphs: 'glyphs drawn',
  capture: 'capture',
};

let on = false;
const spent = Object.fromEntries(BUCKETS.map((b) => [b, { ms: 0, times: 0 }])) as Record<Bucket, { ms: number; times: number }>;
let contextsLost = 0;
/** The last things that ran, for a long hold's line: name and when (ms), newest last. */
const trail: string[] = [];
const TRAIL = 16;

function note(what: string): void {
  trail.push(`${what}@${Math.round(performance.now())}`);
  if (trail.length > TRAIL) trail.shift();
}

/** `fn`, its time counted in `bucket` while the trace is on. */
export function timed<T>(bucket: Bucket, fn: () => T): T {
  if (!on) return fn();
  const start = performance.now();
  note(`${bucket}+`);
  try {
    return fn();
  } finally {
    const took = performance.now() - start;
    spent[bucket].ms += took;
    spent[bucket].times++;
    note(`${bucket}-${Math.round(took)}`);
  }
}

/** `promise`, the time until it settles counted in `bucket` while the trace is on (a capture's wait). */
export function timedAsync<T>(bucket: Bucket, promise: () => Promise<T>): Promise<T> {
  if (!on) return promise();
  const start = performance.now();
  return promise().finally(() => {
    spent[bucket].ms += performance.now() - start;
    spent[bucket].times++;
  });
}

/** A WebGL context was lost (pane-renderer.ts). */
export function contextLost(): void {
  if (on) contextsLost++;
}

/** A hold this long is written at once, with the trail of what ran before it. */
const LONG_HOLD_MS = 1000;
/** A gap longer than this is the window at rest, not a stall. */
const REST_MS = 5000;
/** How often the main thread's hold is sampled. */
const PROBE_MS = 100;

interface Traced {
  /** The terminals to time: the panes', and their mini splits'. */
  terminals(): Terminal[];
  /** The renderer of each pane shown, and of each mini split open ('mini split ' and its mode). */
  renderers(): string[];
  /** Whether a background image is set. */
  backgroundImage(): boolean;
  /** Whether the mini split is off by TERMPAPER_NO_MINI_SPLIT. */
  miniSplitOff(): boolean;
}

/** The terminal's xterm parts, timed: set by startFrameTrace (`traceTerminal`). */
let patchTerminal: ((terminal: Terminal) => void) | null = null;

/** Time `terminal`'s xterm parts from now (a mini split's, just made), not from the next second's look. */
export function traceTerminal(terminal: Terminal): void {
  if (on) patchTerminal?.(terminal);
}

type Method = (...args: never[]) => unknown;

/** `owner[name]`, timed in `bucket`, once per owner. */
function wrap(owner: Record<string, unknown> | undefined, name: string, bucket: Bucket, done: WeakSet<object>): void {
  const method = owner?.[name];
  if (!owner || typeof method !== 'function' || done.has(owner)) return;
  done.add(owner);
  owner[name] = (...args: never[]) => timed(bucket, () => (method as Method).apply(owner, args));
}

/**
 * Starts the trace, for good (the variable is read once, at start).
 * @internal Exported for its tests.
 */
export function startFrameTrace(traced: Traced, write: (line: string) => void = (line) => log.warn('frames', line)): () => void {
  // Started once: a second start would count every frame, wheel and stall twice.
  if (on) return () => {};
  on = true;
  trail.length = 0;
  let frames = 0;
  let longestFrame = 0;
  let longestGap = 0;
  let lastFrame: number | null = null;
  let frameStart = 0;
  let frameEnd = 0;
  let held = 0;
  let wheels = 0;
  let scrolls = 0;
  let afterFrame = 0;
  const done: Record<'rows' | 'parse' | 'wheel' | 'atlas' | 'glyphs', WeakSet<object>> = {
    rows: new WeakSet(), parse: new WeakSet(), wheel: new WeakSet(), atlas: new WeakSet(), glyphs: new WeakSet(),
  };
  // The engine's rendering after a frame's callbacks (style, layout, paint, compositing): a message
  // posted from the frame's first callback runs once it is done.
  const ping = new MessageChannel();
  ping.port1.onmessage = () => {
    const took = performance.now() - frameEnd;
    afterFrame = Math.max(afterFrame, took);
    note(`rendered-${Math.round(took)}`);
  };

  const raf = window.requestAnimationFrame.bind(window);
  window.requestAnimationFrame = (callback) => raf((time) => {
    if (time !== lastFrame) {
      if (lastFrame !== null) {
        longestFrame = Math.max(longestFrame, frameEnd - frameStart);
        if (time - lastFrame < REST_MS) longestGap = Math.max(longestGap, time - lastFrame);
      }
      frames++;
      lastFrame = time;
      frameStart = time;
      note('frame');
      ping.port2.postMessage(0);
    }
    try {
      callback(time);
    } finally {
      frameEnd = performance.now();
    }
  });

  const onWheel = () => { wheels++; note('wheel'); };
  const onScroll = () => { scrolls++; };
  window.addEventListener('wheel', onWheel, { capture: true, passive: true });
  document.addEventListener('scroll', onScroll, { capture: true, passive: true });

  let expected = performance.now() + PROBE_MS;
  const probe = setInterval(() => {
    const now = performance.now();
    const late = now - expected;
    expected = now + PROBE_MS;
    // A hidden window's timers are throttled (WebView2's occlusion, App Nap): its lateness is no stall.
    if (document.visibilityState === 'hidden') return;
    held = Math.max(held, late);
    if (late >= LONG_HOLD_MS) write(`main thread held ${late.toFixed(0)} ms, until ${Math.round(now)}; before it: ${trail.join(' ')}`);
  }, PROBE_MS);

  /** xterm's parts of a terminal, as its current renderer has them (a new WebGL addon has a new one). */
  const patch = (terminal: Terminal) => {
    type Obj = Record<string, unknown>;
    const core = (terminal as unknown as { _core?: Obj })._core;
    const service = core?._renderService as Obj | undefined;
    wrap(service, '_renderRows', 'render', done.rows);
    wrap(core?._writeBuffer as Obj | undefined, '_innerWrite', 'parse', done.parse);
    wrap(core?.viewport as Obj | undefined, 'handleWheel', 'wheel', done.wheel);
    const renderer = (service?._renderer as { value?: Obj } | undefined)?.value;
    wrap(renderer, '_refreshCharAtlas', 'atlas', done.atlas);
    wrap(renderer?._charAtlas as Obj | undefined, '_drawToCache', 'glyphs', done.glyphs);
  };

  patchTerminal = patch;
  const timer = setInterval(() => {
    for (const terminal of traced.terminals()) patch(terminal);
    if (frames === 0 && held < PROBE_MS) {
      held = 0;
      return;
    }
    longestFrame = Math.max(longestFrame, frameEnd - frameStart);
    const ms = (v: number) => v.toFixed(1);
    const parts = BUCKETS.map((b) => `${LABELS[b]} ${ms(spent[b].ms)} ms/${spent[b].times}`).join(', ');
    const renderers = traced.renderers();
    write(`${frames} frames, longest ${ms(longestFrame)} ms, longest gap ${ms(longestGap)} ms; rendering after a frame up to ${ms(afterFrame)} ms; `
      + `main thread held up to ${ms(held)} ms; `
      + `${parts}; ${contextsLost} contexts lost; ${wheels} wheel, ${scrolls} scroll events; `
      + `renderers: ${renderers.length ? renderers.join(', ') : 'none shown'}; background image ${traced.backgroundImage() ? 'set' : 'none'}; `
      + `window ${document.visibilityState === 'hidden' ? 'hidden' : document.hasFocus() ? 'focused' : 'not focused'}`
      + `${traced.miniSplitOff() ? '; mini split off (TERMPAPER_NO_MINI_SPLIT)' : ''}`);
    frames = 0;
    longestFrame = 0;
    longestGap = 0;
    held = 0;
    afterFrame = 0;
    wheels = 0;
    scrolls = 0;
    contextsLost = 0;
    for (const b of BUCKETS) spent[b].ms = spent[b].times = 0;
  }, 1000);

  return () => {
    on = false;
    patchTerminal = null;
    ping.port1.close();
    clearInterval(timer);
    clearInterval(probe);
    window.requestAnimationFrame = raf;
    window.removeEventListener('wheel', onWheel, { capture: true });
    document.removeEventListener('scroll', onScroll, { capture: true });
  };
}
