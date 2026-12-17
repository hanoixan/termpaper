/**
 * The window's background webpage (Settings' Background type: Webpage): one sandboxed frame behind every
 * pane of the window, which takes no mouse or keyboard. Its document comes through Termpaper's own scheme
 * (src-tauri/src/background_page.rs), which keeps a local page to its folder and, with network access off,
 * keeps the page off the network. docs/termpaper-usage.md ("Webpage backgrounds") says what a page may do.
 *
 * - Behind the panes: the frame is under the window's content (z-index -1), on the background color (its
 *   own backstop: a page's transparent parts never show the desktop), and while it shows the panes' colors
 *   let it through as they do the background image (settings.ts `setBackgroundPageShown`). It shows once
 *   a page Termpaper serves says its runtime has run (`ready`: a "Not found" never does), or for a network
 *   page in Termpaper's wrapper once the wrapper has loaded.
 * - No input: it takes no pointer (`pointer-events: none`), is inert and never focusable; a focus its own
 *   script takes is turned back (frame-focus.ts `guardFrame`), so it is never in the focus model's routing.
 * - No browser surface: sandboxed with scripts alone (no popups, no navigating the window, no dialogs, no
 *   downloads), and the page's own menus, drags and selection are off (the scheme's runtime). Its frame's
 *   process ending (Windows) makes it again (`remake`), rather than leave the engine's crashed-frame face.
 * - In the window's mode: the frame's color-scheme is Theme's (theme.ts `frameColorScheme`), which the page's
 *   prefers-color-scheme follows, live; a network page's wrapper hands it on.
 * - Paused while the window is hidden or minimized: the frame is not rendered (`display: none`), and a page
 *   Termpaper serves pauses its animations and media itself (told so, as WebView2 keeps a minimized window's
 *   page visible: `setMinimized`). A network page in the wrapper has only the first.
 * - Sound: a page Termpaper serves that listens (its runtime's `termpaperSound`) is given the system's
 *   frames (`hear`: the ranges' levels and onsets, the beat and a display spectrum, from system_sound.rs) while Settings' "Backgrounds may react to sound" is on
 *   and the window shows; the window wants it captured (`background_sound`) only then. Every window is
 *   sent the same frames with the same stamps; a window that comes to want sound is handed the last
 *   seconds' frames first, and a page that comes to listen is given the window's (`recentSound`), so every
 *   page holds the same record of what was heard and finds the same onsets at the same times.
 * - A page that could not be opened, or was left out for safety (background_page.rs `SAFE_MODE`), is said
 *   so in Settings (`report`), which offers to load it again (`apply` with `retry`).
 * - In a box of its own (`BACKGROUND_BOX_ID`) over the panes' area, which clips it: the frame fills the box,
 *   or in screen space (screen-space.ts) is laid out at the whole desktop's size, at the desktop's place, and
 *   the box shows the part over the panes, so each window shows its part of one page. A box's overflow, not
 *   a clip-path on the frame: WebKitGTK on Wayland drew a clip-pathed frame nowhere on the screen (its
 *   snapshot had it), and the window's desktop showed through. Its page is laid out
 *   alike in every window (in the page's CSS px, `pageUnitsPerCss`), and scaled to this window's where its
 *   monitor's DPI is not the primary one's (Windows). The engine draws only what shows of it, but a page
 *   that sizes a canvas to its viewport has one the desktop's size in each window: the cost of a portal.
 * - A pane with a background of its own (Pane Settings' Background, pane-backdrop.ts) has a page of its own
 *   (`pane`): its box is in the pane, under its text (the pane isolates it), clipped to the pane, with the
 *   background color over it as much as the pane's opacity leaves (its overlay), and its showing is the
 *   pane's alone (`onShown`), not the window's.
 */
import { invoke } from './invoke';
import { log } from './log';
import { guardFrame } from './frame-focus';
import { frameColorScheme } from './theme';
import { overlayColor, setBackgroundPageShown, shownBackgroundColor, type Settings } from './settings';
import { onScreenGeometry, pagePlacement, screenGeometry, screenSpaceOff } from './screen-space';
import { DEFAULT_QUALITY, knownManifest, optionsOf, seedOf, type ParamValue } from './background-options';

/**
 * The frame's sandbox: scripts alone, with no origin of its own (background_page.rs says why).
 * @internal Exported for its tests.
 */
export const BACKGROUND_SANDBOX = 'allow-scripts';

/** The id of the box the frame lies in, which clips it to the panes' area. */
export const BACKGROUND_BOX_ID = 'tp-background-box';

/** The frame's id, by which the dev harness and the app suite find it. */
export const BACKGROUND_FRAME_ID = 'tp-background-page';

/** A pane's own page's frame's class (a pane's page has no id: a window may have many). */
const PANE_FRAME_CLASS = 'tp-pane-background-page';

/** How many times a minute a frame whose process ended is made again, at most. */
const REMAKES_A_MINUTE = 3;

/** A rectangle in the window's CSS pixels. */
interface FrameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Where the frame is laid out (`FrameRect`, the window's CSS px), and what it is scaled by. */
interface FramePlace extends FrameRect {
  scale: number;
  /** Laid out at a larger unit than asked: the desktop is too large for a page (screen-space.ts). */
  capped: boolean;
}

/**
 * Where the page is laid out: over the window's panes (`area`, the panes' root, or a pane), the whole of it;
 * in screen space (`screen`, while the window follows its place), the whole desktop's (`pagePlacement`),
 * shown over `area` alone (its box). The one place the page's position and size are decided.
 * @internal Exported for its tests.
 */
export function backgroundRect(area: DOMRect, screen = true): FramePlace {
  const g = screen ? screenGeometry() : null;
  if (!g) return { left: area.left, top: area.top, width: area.width, height: area.height, scale: 1, capped: false };
  const p = pagePlacement(g);
  return { left: p.left, top: p.top, width: p.width, height: p.height, scale: p.scale, capped: p.capped };
}

/**
 * What the settings ask for: the page and its network access, or null for none.
 * @internal Exported for its tests.
 */
export function wantedPage(s: Settings): { source: string; network: boolean } | null {
  const source = s.backgroundPageUrl.trim();
  if (s.backgroundType !== 'webpage' || !source) return null;
  return { source, network: s.backgroundPageNetwork };
}

/** One range of a sound frame (sound_features.rs): each 0 to 1 but `rel`, 0 to 4. */
export interface SoundRange {
  /** Its loudness, smoothed. */
  level: number;
  /** Its level against its own norm of the last seconds: 1 normal, over 1.3 loud. */
  rel: number;
  /** How much it has sounded over the last second or so. */
  presence: number;
  /** How strongly it is hitting now. */
  flux: number;
}

/** The ranges of a sound frame: bass 30–150 Hz, mid to 1.5 kHz, midHigh to 5 kHz, high to 16 kHz. */
export type SoundRangeName = 'bass' | 'mid' | 'midHigh' | 'high';

/**
 * A frame of the system's sound (system_sound.rs, sound_features.rs; docs/termpaper-usage.md, "Backgrounds
 * that react to sound"): what the hops since the frame before came to.
 */
export interface SoundFrame {
  /** When it was heard (ms since the epoch, UTC): the same for every window. */
  at?: number;
  /** The whole loudness, 0 to 1. */
  level: number;
  /** 32 bands, 30 Hz to 16 kHz, for display only: held, smeared and rounded so it cannot rebuild what was heard. */
  spectrum: number[];
  ranges: Record<SoundRangeName, SoundRange>;
  /** The onsets since the frame before: when (ms since the epoch), in which range, how strong (0 to 1). */
  onsets: { t: number; range: SoundRangeName; strength: number }[];
  /** The beat: tempo (60 to 200), its steadiness (0 to 1), how far through the beat `at` is (0 to 1), the beats so far, and when the last was. */
  beat: { bpm: number; confidence: number; phase: number; count: number; last: number };
  /** The spectrum's center, 0 (dark) to 1 (bright). */
  brightness: number;
  /** How intense the music has been over the last seconds, 0 to 1. */
  intensity: number;
}

/** A part of a page, in its CSS px. */
interface PagePart {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * The part of a page placed at `r` that the box over `area` shows, in the page's CSS px (whole px, round
 * outward), or null where it shows all of it.
 * @internal Exported for its tests.
 */
export function visiblePart(area: { left: number; top: number; width: number; height: number }, r: FramePlace): PagePart | null {
  const k = r.scale > 0 ? r.scale : 1;
  const x0 = Math.max(0, Math.floor((area.left - r.left) / k));
  const y0 = Math.max(0, Math.floor((area.top - r.top) / k));
  const x1 = Math.min(r.width, Math.ceil((area.left + area.width - r.left) / k));
  const y1 = Math.min(r.height, Math.ceil((area.top + area.height - r.top) / k));
  if (x1 <= x0 || y1 <= y0) return { x: 0, y: 0, w: 1, h: 1 };
  if (x0 <= 0 && y0 <= 0 && x1 >= r.width && y1 >= r.height) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** The window's background page (window/settings.ts makes one), for the dev harness (`background.stats`). */
let made: BackgroundPage | null = null;
export const windowBackground = (): BackgroundPage | null => made;

/** The window's pages (its own and its panes') that want the system's sound now (`followSound`). */
const hearing = new Set<BackgroundPage>();
/** What the window last told the Rust side: it wants sound captured. */
let windowWantsSound = false;
/** How long the window keeps what it heard: a little more than a page's record (the kit keeps 20.5 s). */
const RECENT_MS = 21_000;
/** The frames the window heard in the last RECENT_MS, oldest first, by their stamps. */
const recentSound: SoundFrame[] = [];
/** Asked for sound, and the last seconds' frames not yet handed back: the pages wait for them. */
let soundBackfill = false;
/** Each ask for sound's number: a backfill that comes after a later ask (off, then on again) holds nothing up. */
let soundAsk = 0;

/** A frame kept among the recent ones, in its stamp's place (once: a stamp seen is not kept again). */
function keepSound(frame: SoundFrame): void {
  const at = frame.at ?? 0;
  let i = recentSound.length;
  while (i > 0 && (recentSound[i - 1]!.at ?? 0) > at) i--;
  if (i > 0 && recentSound[i - 1]!.at === at) return;
  recentSound.splice(i, 0, frame);
  const newest = recentSound[recentSound.length - 1]!.at ?? 0;
  while (recentSound.length && (recentSound[0]!.at ?? 0) < newest - RECENT_MS) recentSound.shift();
}

/** Each page that listens given the frames it has not had, in order (none while the backfill is awaited). */
function passSound(): void {
  if (soundBackfill) return;
  for (const page of hearing) page.catchUp(recentSound);
}

/**
 * The window wants sound while any of its pages does (system_sound.rs captures while any window does).
 * Wanting it, it is handed the frames of the last seconds (when the capture already ran): kept, and given
 * to its pages before the frames that follow.
 */
function tellSound(): void {
  const on = hearing.size > 0;
  if (on === windowWantsSound) return;
  windowWantsSound = on;
  if (!on) {
    recentSound.length = 0;
    soundBackfill = false;
    soundAsk++;
    invoke('background_sound', { on }).catch((e) => log.warn('background', 'background_sound failed:', e));
    return;
  }
  soundBackfill = true;
  const ask = ++soundAsk;
  invoke<SoundFrame[]>('background_sound', { on })
    .then((frames) => { if (ask === soundAsk) for (const f of Array.isArray(frames) ? frames : []) keepSound(f); })
    .catch((e) => log.warn('background', 'background_sound failed:', e))
    .finally(() => {
      if (ask !== soundAsk) return;
      soundBackfill = false;
      passSound();
    });
}

/** A frame of the system's sound (system_sound.rs `EVENT`), for each page of the window that wants it. */
export function hearSound(frame: SoundFrame): void {
  if (!windowWantsSound) return;
  // (a frame without a stamp, as none of the capture's is, passed on as it is)
  if (typeof frame?.at !== 'number') {
    for (const page of hearing) page.hear(frame);
    return;
  }
  keepSound(frame);
  passSound();
}

/** The window's label, for its pages' seed (window/chrome.ts sets it). */
let windowLabel = 'main';
export function setBackgroundWindowLabel(label: string): void {
  windowLabel = label;
}

/**
 * What a page is handed through its runtime (`termpaperParams`): its quality, its settings' values, its seed;
 * and whether it is in screen space (then every window's page shares one opening time: the Rust side's).
 */
interface PageParams {
  quality: number;
  values: Record<string, ParamValue>;
  seed: number;
  screen: boolean;
  /** Animate where WebGL is software (settings' backgroundSoftwareGl); else the page shows its still picture. */
  software: boolean;
  /** In screen space, the shared opening time (ms since the epoch), once the Rust side has said it. */
  opened?: number;
}

/**
 * The page's params as the settings have them for `source` (its options saved per address; for a pane,
 * its own over the window's), with its seed: the window's, a pane's own mixed in, or 413 in screen space.
 * @internal Exported for its tests.
 */
export function paramsFor(s: Settings, source: string, pane: string | null, label = windowLabel): PageParams {
  const own = optionsOf(s.backgroundPageOptions, source);
  const screen = s.backgroundScreenSpace && !screenSpaceOff();
  return {
    quality: own.quality ?? DEFAULT_QUALITY,
    values: own.values ?? {},
    seed: seedOf(label, pane, screen),
    screen,
    software: s.backgroundSoftwareGl,
  };
}

/**
 * The values a page reads only as it starts (its settings not marked live; all of them until its manifest
 * is read), as text: a change loads the page again.
 */
function startValues(source: string, values: Record<string, ParamValue>): string {
  const manifest = knownManifest(source);
  // (A live clock's rate's anchors, saved with it, are as live as it.)
  const live = new Set((manifest ?? []).filter((p) => p.live).flatMap((p) => (p.clock ? [p.id, `${p.id}-t0`, `${p.id}-c0`] : [p.id])));
  const fixed = Object.keys(values).filter((k) => !live.has(k)).sort().map((k) => [k, values[k]]);
  return fixed.length ? JSON.stringify(fixed) : '';
}

/** What background_page_open gives the frame. */
interface Opened {
  url: string;
  /** Termpaper serves the page itself: its runtime says when it has run. */
  served: boolean;
}

export class BackgroundPage {
  private frame: HTMLIFrameElement | null = null;
  /** The box the frame lies in: the panes' area, clipping it. */
  private box: HTMLDivElement | null = null;
  /** The frame's page, while there is one: what `remake` loads again. */
  private opened: Opened | null = null;
  /** What the frame shows (its page and network access), or is being opened for. */
  private key: string | null = null;
  /** Each open asked counts up: an answer to an older one is dropped. */
  private asked = 0;
  private readonly resize: ResizeObserver | null;
  /** The window is minimized (window/settings.ts asks after a resize; WebKit hides the page itself too). */
  private minimized = false;
  /** While the page is hidden: the timer that looks again (`showWhileVisible`). */
  private recheck: ReturnType<typeof setInterval> | null = null;
  /** The color under the page: the background color. */
  private backstop = '';
  /** The desktop has been said to be too large for the page's layout (`pagePlacement`'s cap), once. */
  private saidCapped = false;
  /** When frames were made again (`remake`), within the last minute. */
  private remakes: number[] = [];
  /** What the page was opened with, and what its runtime has been told since. */
  private params: PageParams | null = null;
  private booted = '';
  private told = '';
  /** The part of the page last told it (`tellPart`), as text. */
  private toldPart = '';
  /** Settings let pages react to sound. */
  private soundAllowed = false;
  /** The frame's page listens for sound. */
  private soundWanted = false;
  /** What the window last told the Rust side: it wants sound captured. */
  private soundOn = false;
  /** The stamp of the last frame of sound the page was given: it is given the ones after it, in order. */
  private soundUpTo = -Infinity;
  /** The settings ask for screen space. */
  private screen = false;
  /** A pane's page: the color over it (the pane's opacity), in its own layer over the frame. */
  private overlay: HTMLDivElement | null = null;
  private overlayColor = '';
  /** What it listens to, until `dispose`. */
  private readonly listening = new AbortController();
  private readonly unlistenGeometry: () => void;
  /** A pane's page: the pane's id (the app keeps its page by it), and where its showing is told. */
  private readonly pane: string | null;
  private readonly onShown: ((on: boolean) => void) | null;

  /**
   * `area`: the panes' root, which the page lies under. `focusPane`: gives the keyboard to the window's
   * pane when the frame took it with nothing to give it back to. `report`: why the page is not shown (null
   * once it is, or none is asked for).
   */
  constructor(
    private readonly area: HTMLElement,
    private readonly focusPane: () => void,
    private readonly report: (why: string | null) => void = () => {},
    private readonly doc: Document = document,
    own: { pane: string; onShown: (on: boolean) => void } | null = null,
  ) {
    if (!own) made = this;
    this.pane = own?.pane ?? null;
    this.onShown = own?.onShown ?? null;
    const { signal } = this.listening;
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.place());
    this.resize?.observe(area);
    const win = doc.defaultView;
    win?.addEventListener('resize', () => this.place(), { signal });
    // Screen space: at each move of the window, and as it begins or ends.
    this.unlistenGeometry = onScreenGeometry(() => this.place());
    doc.addEventListener('visibilitychange', () => this.showWhileVisible(), { signal });
    // A page Termpaper serves has run: the panes let it through.
    win?.addEventListener('message', (e) => {
      const frame = this.frame;
      if (!frame || e.source !== frame.contentWindow || !this.opened?.served) return;
      const what = (e.data as { termpaperBackground?: unknown } | null)?.termpaperBackground;
      if (what === 'ready') this.shown(frame);
      else if (what === 'sound-wanted' || what === 'sound-unwanted') {
        this.soundWanted = what === 'sound-wanted';
        this.followSound();
      }
    }, { signal });
  }

  /**
   * A pane's page, gone with its pane: its frame, what it listened to, and the app's page unless `close` is
   * false (a pane of the same id has it now: a pane restarted in another shell).
   */
  dispose(close = true): void {
    if (close) this.apply(null);
    else {
      this.asked++;
      this.key = null;
      this.remove();
    }
    this.soundWanted = false;
    this.followSound();
    this.listening.abort();
    if (this.recheck !== null) clearInterval(this.recheck);
    this.recheck = null;
    this.unlistenGeometry();
    this.resize?.disconnect();
  }

  /** The app's page for this frame, by its pane where it is a pane's. */
  private get paneArg(): { pane?: string } {
    return this.pane ? { pane: this.pane } : {};
  }

  /**
   * Follows the settings (a pane's: the window's with its own over them; null, none): the page they name,
   * or none; `retry` loads a page left out for safety.
   */
  apply(s: Settings | null, retry = false): void {
    // The background color as the window shows it (Settings' Color override applied).
    this.backstop = shownBackgroundColor();
    if (this.frame) this.frame.style.backgroundColor = this.backstop;
    this.soundAllowed = !!s?.backgroundSound;
    this.followSound();
    if (s && this.pane) {
      this.overlayColor = overlayColor(s.backgroundImageOpacity);
      if (this.overlay) this.overlay.style.backgroundColor = this.overlayColor;
    }
    const screen = !!s?.backgroundScreenSpace;
    if (screen !== this.screen) {
      this.screen = screen;
      this.place();
    }
    const wanted = s ? wantedPage(s) : null;
    const params = s && wanted ? paramsFor(s, wanted.source, this.pane) : null;
    // A page reads whether it may animate on software WebGL as it starts: a change loads it again.
    const key = wanted && params
      ? `${wanted.network ? 'on' : 'off'} ${params.software ? 'sw' : 'gpu'} ${wanted.source} ${startValues(wanted.source, params.values)}`
      : null;
    if (key === this.key && !retry) {
      // The same page: its quality, its live settings and its seed told to it as they change; in screen
      // space with the opening every window's page shares (the first to open or join it).
      if (params && params.screen && wanted) {
        invoke<number>('background_page_opened', { source: wanted.source })
          .then((opened) => { if (key === this.key) this.tellParams({ ...params, opened }); })
          .catch(() => { if (key === this.key) this.tellParams(params); });
      } else if (params) this.tellParams(params);
      return;
    }
    this.key = key;
    this.params = params;
    this.booted = params ? JSON.stringify(params) : '';
    const ask = ++this.asked;
    if (!wanted) {
      this.remove();
      this.report(null);
      (this.pane ? invoke('background_page_close', { pane: this.pane }) : invoke('background_page_close'))
        .catch((e) => log.warn('background', 'background_page_close failed:', e));
      return;
    }
    invoke<Opened>('background_page_open', { ...wanted, retry, ...this.paneArg, boot: params })
      .then((opened) => {
        if (ask !== this.asked) return;
        this.report(null);
        this.show(opened);
      })
      .catch((e) => {
        if (ask !== this.asked) return;
        log.warn('background', 'The background page could not be opened:', e);
        this.report(String(e));
        this.remove();
      });
  }

  /** The frame's process ended: its page made again, a few times a minute at most. */
  remake(): void {
    if (!this.opened) return;
    const now = Date.now();
    this.remakes = this.remakes.filter((t) => now - t < 60_000);
    if (this.remakes.length >= REMAKES_A_MINUTE) {
      log.warn('background', 'The background page\'s frame keeps ending: it is not made again');
      this.remove();
      this.report('The page kept crashing, so it was taken away.');
      return;
    }
    this.remakes.push(now);
    this.show(this.opened);
  }

  /** A new frame for the page in place of any before; the panes let it through once it has run. */
  private show(opened: Opened): void {
    this.remove();
    this.opened = opened;
    // Its runtime starts with what it was opened with (a change since is told once it runs: `shown`).
    this.told = this.booted;
    // A new page: it asks for sound itself if it listens.
    this.soundWanted = false;
    const frame = this.doc.createElement('iframe');
    if (this.pane) frame.className = PANE_FRAME_CLASS;
    else frame.id = BACKGROUND_FRAME_ID;
    frame.setAttribute('sandbox', BACKGROUND_SANDBOX);
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.inert = true;
    // In the window's mode (theme.ts): a page that follows prefers-color-scheme follows Settings' Theme. Its
    // backstop is opaque, so a page whose own scheme is another is drawn on that, not the engine's backdrop.
    frameColorScheme(frame);
    Object.assign(frame.style, {
      position: 'absolute', border: '0', margin: '0', padding: '0', pointerEvents: 'none',
      // Under the page's transparent parts: the background color, never the desktop.
      backgroundColor: this.backstop,
    });
    const box = this.doc.createElement('div');
    if (!this.pane) box.id = BACKGROUND_BOX_ID;
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, {
      // A pane's: in the pane, under its text (the pane isolates it: pane-backdrop.ts).
      position: this.pane ? 'absolute' : 'fixed', overflow: 'hidden', zIndex: '-1', pointerEvents: 'none', margin: '0', padding: '0',
    });
    // Clipped without being a scroller where the engine has `clip` (a page's scrollIntoView or #fragment
    // could scroll a hidden-overflow box, and move its picture against the desktop); `hidden` stays
    // where it has not. Scrolled anyway, it is put back.
    box.style.overflow = 'clip';
    box.addEventListener('scroll', () => {
      if (box.scrollLeft !== 0 || box.scrollTop !== 0) box.scrollTo(0, 0);
    });
    box.appendChild(frame);
    // A pane's: the background color over the page, as much as the pane's opacity leaves.
    this.overlay = null;
    if (this.pane) {
      const overlay = this.doc.createElement('div');
      Object.assign(overlay.style, { position: 'absolute', inset: '0', pointerEvents: 'none', backgroundColor: this.overlayColor });
      box.appendChild(overlay);
      this.overlay = overlay;
    }
    frame.addEventListener('load', () => {
      // A network page in the wrapper has no runtime to say it ran: its load is all there is.
      if (this.frame === frame && !opened.served) this.shown(frame);
    });
    frame.src = opened.url;
    this.frame = frame;
    this.box = box;
    this.place();
    this.showWhileVisible();
    if (this.pane) this.area.prepend(box);
    else this.doc.body.prepend(box);
    guardFrame(frame, this.focusPane);
  }

  private shown(frame: HTMLIFrameElement): void {
    // Told all of them, even those it was opened with: two opens of the page in flight (an address, then a
    // value read at start) can leave its runtime started with the first's.
    this.told = '';
    if (this.params) this.tellParams(this.params);
    this.toldPart = '';
    this.place();
    if (this.onShown) this.onShown(true);
    else setBackgroundPageShown(true);
    // Hidden as it ran: the page pauses now.
    if (frame.style.display === 'none') this.showWhileVisible();
  }

  private remove(): void {
    this.opened = null;
    if (!this.frame) return;
    this.frame.remove();
    this.box?.remove();
    this.frame = null;
    this.box = null;
    this.soundWanted = false;
    this.followSound();
    this.overlay = null;
    if (this.onShown) this.onShown(false);
    else setBackgroundPageShown(false);
  }

  /** The box over the panes' area, and the frame in it where `backgroundRect` says. */
  private place(): void {
    if (!this.frame || !this.box) return;
    const area = this.area.getBoundingClientRect();
    const r = backgroundRect(area, this.screen);
    if (r.capped && !this.saidCapped) {
      this.saidCapped = true;
      log.info('background', `The desktop is larger than a page is laid out at: the screen space page is laid out at ${Math.round(r.width)} x ${Math.round(r.height)} CSS px and scaled`);
    }
    // A pane's box is in the pane, at its top left; the window's is fixed over the panes' area.
    Object.assign(this.box.style, {
      left: this.pane ? '0px' : `${area.left}px`, top: this.pane ? '0px' : `${area.top}px`, width: `${area.width}px`, height: `${area.height}px`,
    });
    Object.assign(this.frame.style, {
      left: `${r.left - area.left}px`, top: `${r.top - area.top}px`, width: `${r.width}px`, height: `${r.height}px`,
      transform: r.scale === 1 ? '' : `scale(${r.scale})`,
      transformOrigin: r.scale === 1 ? '' : '0 0',
    });
    this.tellPart(this.screen ? visiblePart(area, r) : null);
  }

  /**
   * The part of the page this window shows, in the page's CSS px (screen space; null: the whole page),
   * told to it so it draws only that part (the kit, scripts/backgrounds/kit.js).
   */
  private tellPart(part: PagePart | null): void {
    const text = JSON.stringify(part);
    if (text === this.toldPart || !this.frame) return;
    this.toldPart = text;
    this.frame.contentWindow?.postMessage({ termpaperBackground: 'part', part }, '*');
  }

  /** The window has been minimized (`on`) or shown again. */
  setMinimized(on: boolean): void {
    if (on === this.minimized) return;
    this.minimized = on;
    this.showWhileVisible();
  }

  /**
   * Not rendered while the window is hidden or minimized, and a page Termpaper serves told to pause (the
   * scheme's runtime: its animations and media); the page pauses where the engine allows.
   */
  private showWhileVisible(): void {
    if (!this.frame) return;
    const hidden = this.hidden();
    this.frame.style.display = hidden ? 'none' : 'block';
    // Why it is not drawn, for the harness (background.screen `hiddenWhy`).
    this.frame.dataset.hiddenWhy = this.minimized ? 'minimized' : hidden ? 'document hidden' : '';
    // Hidden, it is looked at again each second as well as at each change heard: a window made hidden and
    // then shown (as a new one is) whose change was not heard would otherwise keep its page undrawn.
    if (hidden && this.recheck === null) {
      this.recheck = setInterval(() => {
        if (this.frame && this.hidden()) return;
        if (this.recheck !== null) clearInterval(this.recheck);
        this.recheck = null;
        this.showWhileVisible();
      }, 1000);
    } else if (!hidden && this.recheck !== null) {
      clearInterval(this.recheck);
      this.recheck = null;
    }
    this.frame.contentWindow?.postMessage({ termpaperBackground: hidden ? 'hide' : 'show' }, '*');
    this.followSound();
  }

  private hidden(): boolean {
    return this.minimized || this.doc.visibilityState === 'hidden';
  }

  /**
   * The page wants the system's sound while it listens, Settings lets it, and the window shows; the window
   * wants it while any of its pages does (`tellSound`).
   */
  private followSound(): void {
    const on = !!this.frame && this.soundAllowed && this.soundWanted && !this.hidden();
    if (on === this.soundOn) return;
    this.soundOn = on;
    // (a page that comes to listen is given the window's recent frames first, as every page has them)
    this.soundUpTo = -Infinity;
    if (on) hearing.add(this);
    else hearing.delete(this);
    tellSound();
    passSound();
  }

  /** The page's params, told to its runtime when they are not what it has. */
  private tellParams(params: PageParams): void {
    this.params = params;
    const text = JSON.stringify(params);
    if (text === this.told || !this.frame) return;
    this.told = text;
    this.frame.contentWindow?.postMessage({ termpaperBackground: 'params', params }, '*');
  }

  /** The frames of `recent` after the last the page was given, in order (only while it listens: `followSound`). */
  catchUp(recent: readonly SoundFrame[]): void {
    if (!this.soundOn) return;
    for (const frame of recent) {
      const at = frame.at ?? 0;
      if (at <= this.soundUpTo) continue;
      this.soundUpTo = at;
      this.hear(frame);
    }
  }

  /** A frame of the system's sound, for the page (only while the window wants it: `followSound`). */
  hear(frame: SoundFrame): void {
    if (!this.soundOn || !Array.isArray(frame?.spectrum)) return;
    const { at, level, spectrum, ranges, onsets, beat, brightness, intensity } = frame;
    this.frame?.contentWindow?.postMessage({ termpaperBackground: 'sound', at, level, spectrum, ranges, onsets, beat, brightness, intensity }, '*');
  }
}
