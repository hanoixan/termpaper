/**
 * The window's background webpage (Settings' Background type: Webpage): one sandboxed frame behind every
 * pane of the window, which takes no mouse or keyboard. Its document comes through Termpaper's own scheme
 * (src-tauri/src/background_page.rs), which keeps a local page to its folder and, with network access off,
 * keeps the page off the network.
 *
 * - Behind the panes: the frame is under the window's content (z-index -1), and while it shows the panes'
 *   colours let it through as they do the background image (settings.ts `setBackgroundPageShown`).
 * - No input: it takes no pointer (`pointer-events: none`), is inert and never focusable; a focus its own
 *   script takes is turned back (frame-focus.ts `guardFrame`), so it is never in the focus model's routing.
 * - No browser surface: sandboxed with scripts alone (no popups, no navigating the window, no dialogs, no
 *   downloads), and the page's own menus, drags and selection are off (the scheme's runtime).
 * - Paused while the window is hidden or minimised: the frame is not rendered (`display: none`), and a page
 *   Termpaper serves pauses its animations and media itself (told so, as WebView2 keeps a minimised window's
 *   page visible: `setMinimized`).
 */
import { invoke } from './invoke';
import { log } from './log';
import { guardFrame } from './frame-focus';
import { setBackgroundPageShown, type Settings } from './settings';

/**
 * The frame's sandbox: scripts alone, with no origin of its own (background_page.rs says why).
 * @internal Exported for its tests.
 */
export const BACKGROUND_SANDBOX = 'allow-scripts';

/** How long after the page shows or goes its terminals are drawn once more (`redrawSoon`). */
const REDRAW_AGAIN_MS = 250;

/** The frame's id, by which the dev harness and the app suite find it. */
export const BACKGROUND_FRAME_ID = 'tp-background-page';

/** A rectangle in the window's CSS pixels. */
interface FrameRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Where the page is laid out and shown: over the window's panes (`area`, the panes' root), the whole of it.
 * The one place the page's position and size are decided.
 * @internal Exported for its tests.
 */
export function backgroundRect(area: DOMRect): FrameRect {
  return { left: area.left, top: area.top, width: area.width, height: area.height };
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

export class BackgroundPage {
  private frame: HTMLIFrameElement | null = null;
  /** What the frame shows (its page and network access), or is being opened for. */
  private key: string | null = null;
  /** Each open asked counts up: an answer to an older one is dropped. */
  private asked = 0;
  private readonly resize: ResizeObserver | null;
  /** The window is minimised (main.ts asks at each resize; WebKit hides the page itself too). */
  private minimized = false;

  /**
   * `area`: the panes' root, which the page lies under. `focusPane`: gives the keyboard to the window's
   * pane when the frame took it with nothing to give it back to. `redraw`: draws the panes' terminals again
   * once the page shows or goes (WebKitGTK on perfbox at times kept showing a terminal's last drawing, in its
   * old colour, over the page until the terminal drew again).
   */
  constructor(
    private readonly area: HTMLElement,
    private readonly focusPane: () => void,
    private readonly redraw: () => void = () => {},
    private readonly doc: Document = document,
  ) {
    this.resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => this.place());
    this.resize?.observe(area);
    doc.defaultView?.addEventListener('resize', () => this.place());
    doc.addEventListener('visibilitychange', () => this.showWhileVisible());
  }

  /** The frame, while there is one. */
  get element(): HTMLIFrameElement | null {
    return this.frame;
  }

  /** Follows the settings: the page they name, or none. */
  apply(s: Settings): void {
    const wanted = wantedPage(s);
    const key = wanted ? `${wanted.network ? 'on' : 'off'} ${wanted.source}` : null;
    if (key === this.key) return;
    this.key = key;
    const ask = ++this.asked;
    if (!wanted) {
      this.remove();
      invoke('background_page_close').catch((e) => log.warn('background', 'background_page_close failed:', e));
      return;
    }
    invoke<{ url: string }>('background_page_open', wanted)
      .then(({ url }) => {
        if (ask === this.asked) this.show(url);
      })
      .catch((e) => {
        if (ask !== this.asked) return;
        log.warn('background', 'The background page could not be opened:', e);
        this.remove();
      });
  }

  /** A new frame for `url` in place of any before; the panes let it through once it has loaded. */
  private show(url: string): void {
    this.remove();
    const frame = this.doc.createElement('iframe');
    frame.id = BACKGROUND_FRAME_ID;
    frame.setAttribute('sandbox', BACKGROUND_SANDBOX);
    frame.setAttribute('referrerpolicy', 'no-referrer');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.inert = true;
    Object.assign(frame.style, { position: 'fixed', border: '0', margin: '0', padding: '0', zIndex: '-1', pointerEvents: 'none', background: 'transparent' });
    frame.addEventListener('load', () => {
      if (this.frame !== frame) return;
      setBackgroundPageShown(true);
      this.redrawSoon();
      // Hidden as it loaded: the page pauses now.
      if (frame.style.display === 'none') this.showWhileVisible();
    });
    frame.src = url;
    this.frame = frame;
    this.place();
    this.showWhileVisible();
    this.doc.body.prepend(frame);
    guardFrame(frame, this.focusPane);
  }

  private remove(): void {
    if (!this.frame) return;
    this.frame.remove();
    this.frame = null;
    setBackgroundPageShown(false);
    this.redrawSoon();
  }

  /**
   * The terminals drawn again now, and once more a moment later: on perfbox WebKitGTK at times kept showing
   * a canvas's drawing from before the change after the first, as WSLg does every drawing (late-frames.ts).
   */
  private redrawSoon(): void {
    this.redraw();
    setTimeout(() => this.redraw(), REDRAW_AGAIN_MS);
  }

  /** The frame laid where `backgroundRect` says. */
  private place(): void {
    if (!this.frame) return;
    const r = backgroundRect(this.area.getBoundingClientRect());
    Object.assign(this.frame.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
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
    const hidden = this.minimized || this.doc.visibilityState === 'hidden';
    this.frame.style.display = hidden ? 'none' : 'block';
    this.frame.contentWindow?.postMessage({ termpaperBackground: hidden ? 'hide' : 'show' }, '*');
  }
}
