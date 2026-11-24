/**
 * The window's background webpage (Settings' Background type: Webpage): one sandboxed frame behind every
 * pane of the window, which takes no mouse or keyboard. Its document comes through Termpaper's own scheme
 * (src-tauri/src/background_page.rs), which keeps a local page to its folder and, with network access off,
 * keeps the page off the network. docs/termpaper-usage.md ("Webpage backgrounds") says what a page may do.
 *
 * - Behind the panes: the frame is under the window's content (z-index -1), on the background colour (its
 *   own backstop: a page's transparent parts never show the desktop), and while it shows the panes' colours
 *   let it through as they do the background image (settings.ts `setBackgroundPageShown`). It shows once
 *   a page Termpaper serves says its runtime has run (`ready`: a "Not found" never does), or for a network
 *   page in Termpaper's wrapper once the wrapper has loaded.
 * - No input: it takes no pointer (`pointer-events: none`), is inert and never focusable; a focus its own
 *   script takes is turned back (frame-focus.ts `guardFrame`), so it is never in the focus model's routing.
 * - No browser surface: sandboxed with scripts alone (no popups, no navigating the window, no dialogs, no
 *   downloads), and the page's own menus, drags and selection are off (the scheme's runtime). Its frame's
 *   process ending (Windows) makes it again (`remake`), rather than leave the engine's crashed-frame face.
 * - Paused while the window is hidden or minimised: the frame is not rendered (`display: none`), and a page
 *   Termpaper serves pauses its animations and media itself (told so, as WebView2 keeps a minimised window's
 *   page visible: `setMinimized`). A network page in the wrapper has only the first.
 * - Sound: a page Termpaper serves that listens (its runtime's `termpaperSound`) is given the system's
 *   spectrum and level (`hear`, from system_sound.rs) while Settings' "Backgrounds may react to sound" is on
 *   and the window shows; the window wants it captured (`background_sound`) only then.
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
 */
import { invoke } from './invoke';
import { log } from './log';
import { guardFrame } from './frame-focus';
import { setBackgroundPageShown, shownBackgroundColor, type Settings } from './settings';
import { onScreenGeometry, pagePlacement, screenGeometry } from './screen-space';

/**
 * The frame's sandbox: scripts alone, with no origin of its own (background_page.rs says why).
 * @internal Exported for its tests.
 */
export const BACKGROUND_SANDBOX = 'allow-scripts';

/** The id of the box the frame lies in, which clips it to the panes' area. */
export const BACKGROUND_BOX_ID = 'tp-background-box';

/** The frame's id, by which the dev harness and the app suite find it. */
export const BACKGROUND_FRAME_ID = 'tp-background-page';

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
 * Where the page is laid out: over the window's panes (`area`, the panes' root), the whole of it; in screen
 * space, the whole desktop's (`pagePlacement`), shown over `area` alone (its box). The one place the page's
 * position and size are decided.
 * @internal Exported for its tests.
 */
export function backgroundRect(area: DOMRect): FramePlace {
  const g = screenGeometry();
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

/** A frame of the system's sound (system_sound.rs): 32 bands and a level, each 0 to 1. */
export interface SoundFrame {
  bands: number[];
  level: number;
}

/** The window's background page (main.ts makes one), for the dev harness (`background.stats`). */
let made: BackgroundPage | null = null;
export const windowBackground = (): BackgroundPage | null => made;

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
  /** The window is minimised (main.ts asks after a resize; WebKit hides the page itself too). */
  private minimized = false;
  /** The colour under the page: the background colour. */
  private backstop = '';
  /** The desktop has been said to be too large for the page's layout (`pagePlacement`'s cap), once. */
  private saidCapped = false;
  /** When frames were made again (`remake`), within the last minute. */
  private remakes: number[] = [];
  /** Settings let pages react to sound. */
  private soundAllowed = false;
  /** The frame's page listens for sound. */
  private soundWanted = false;
  /** What the window last told the Rust side: it wants sound captured. */
  private soundOn = false;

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
  ) {
    made = this;
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.place());
    this.resize?.observe(area);
    const win = doc.defaultView;
    win?.addEventListener('resize', () => this.place());
    // Screen space: at each move of the window, and as it begins or ends.
    onScreenGeometry(() => this.place());
    doc.addEventListener('visibilitychange', () => this.showWhileVisible());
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
    });
  }

  /** Follows the settings: the page they name, or none; `retry` loads a page left out for safety. */
  apply(s: Settings, retry = false): void {
    // The background colour as the window shows it (Settings' Color override applied).
    this.backstop = shownBackgroundColor();
    if (this.frame) this.frame.style.backgroundColor = this.backstop;
    this.soundAllowed = s.backgroundSound;
    this.followSound();
    const wanted = wantedPage(s);
    const key = wanted ? `${wanted.network ? 'on' : 'off'} ${wanted.source}` : null;
    if (key === this.key && !retry) return;
    this.key = key;
    const ask = ++this.asked;
    if (!wanted) {
      this.remove();
      this.report(null);
      invoke('background_page_close').catch((e) => log.warn('background', 'background_page_close failed:', e));
      return;
    }
    invoke<Opened>('background_page_open', { ...wanted, retry })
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
    // A new page: it asks for sound itself if it listens.
    this.soundWanted = false;
    const frame = this.doc.createElement('iframe');
    frame.id = BACKGROUND_FRAME_ID;
    frame.setAttribute('sandbox', BACKGROUND_SANDBOX);
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.inert = true;
    Object.assign(frame.style, {
      position: 'absolute', border: '0', margin: '0', padding: '0', pointerEvents: 'none',
      // Under the page's transparent parts: the background colour, never the desktop.
      backgroundColor: this.backstop,
    });
    const box = this.doc.createElement('div');
    box.id = BACKGROUND_BOX_ID;
    box.setAttribute('aria-hidden', 'true');
    Object.assign(box.style, {
      position: 'fixed', overflow: 'hidden', zIndex: '-1', pointerEvents: 'none', margin: '0', padding: '0',
    });
    // Clipped without being a scroller where the engine has `clip` (a page's scrollIntoView or #fragment
    // could scroll a hidden-overflow box, and move its picture against the desktop); `hidden` stays
    // where it has not. Scrolled anyway, it is put back.
    box.style.overflow = 'clip';
    box.addEventListener('scroll', () => {
      if (box.scrollLeft !== 0 || box.scrollTop !== 0) box.scrollTo(0, 0);
    });
    box.appendChild(frame);
    frame.addEventListener('load', () => {
      // A network page in the wrapper has no runtime to say it ran: its load is all there is.
      if (this.frame === frame && !opened.served) this.shown(frame);
    });
    frame.src = opened.url;
    this.frame = frame;
    this.box = box;
    this.place();
    this.showWhileVisible();
    this.doc.body.prepend(box);
    guardFrame(frame, this.focusPane);
  }

  private shown(frame: HTMLIFrameElement): void {
    setBackgroundPageShown(true);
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
    setBackgroundPageShown(false);
  }

  /** The box over the panes' area, and the frame in it where `backgroundRect` says. */
  private place(): void {
    if (!this.frame || !this.box) return;
    const area = this.area.getBoundingClientRect();
    const r = backgroundRect(area);
    if (r.capped && !this.saidCapped) {
      this.saidCapped = true;
      log.info('background', `The desktop is larger than a page is laid out at: the screen space page is laid out at ${Math.round(r.width)} x ${Math.round(r.height)} CSS px and scaled`);
    }
    Object.assign(this.box.style, {
      left: `${area.left}px`, top: `${area.top}px`, width: `${area.width}px`, height: `${area.height}px`,
    });
    Object.assign(this.frame.style, {
      left: `${r.left - area.left}px`, top: `${r.top - area.top}px`, width: `${r.width}px`, height: `${r.height}px`,
      transform: r.scale === 1 ? '' : `scale(${r.scale})`,
      transformOrigin: r.scale === 1 ? '' : '0 0',
    });
  }

  /** The window has been minimised (`on`) or shown again. */
  setMinimized(on: boolean): void {
    if (on === this.minimized) return;
    this.minimized = on;
    this.showWhileVisible();
  }

  /**
   * Not rendered while the window is hidden or minimised, and a page Termpaper serves told to pause (the
   * scheme's runtime: its animations and media); the page pauses where the engine allows.
   */
  private showWhileVisible(): void {
    if (!this.frame) return;
    const hidden = this.hidden();
    this.frame.style.display = hidden ? 'none' : 'block';
    this.frame.contentWindow?.postMessage({ termpaperBackground: hidden ? 'hide' : 'show' }, '*');
    this.followSound();
  }

  private hidden(): boolean {
    return this.minimized || this.doc.visibilityState === 'hidden';
  }

  /**
   * The window wants the system's sound captured while its page listens, Settings lets it, and the window
   * shows; told to the Rust side as that changes (it captures while any window wants it).
   */
  private followSound(): void {
    const on = !!this.frame && this.soundAllowed && this.soundWanted && !this.hidden();
    if (on === this.soundOn) return;
    this.soundOn = on;
    invoke('background_sound', { on }).catch((e) => log.warn('background', 'background_sound failed:', e));
  }

  /** A frame of the system's sound, for the page (only while the window wants it: `followSound`). */
  hear(frame: SoundFrame): void {
    if (!this.soundOn || !Array.isArray(frame?.bands)) return;
    this.frame?.contentWindow?.postMessage({ termpaperBackground: 'sound', bands: frame.bands, level: frame.level }, '*');
  }
}
