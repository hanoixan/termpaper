/**
 * A pane's scroll bar: Termpaper's own, over the right edge of the terminal,
 * in place of the engine's (hidden in base.css). It is a track the scroll bar
 * width wide, and a thumb in it that is 2 px wide, at the track's right,
 * until the mouse comes over the track: then it widens to the track's width
 * over a quarter second. Half a second after the mouse leaves, it narrows
 * again. With Hide scroll bar on, the narrow thumb is transparent, except
 * while the pane scrolls (the wheel, keys, output) and for half a second
 * after; it fades as it narrows.
 *
 * The track keeps out of the band inside the window's edges where a press
 * resizes the window (the platform's `inset`, scrollbar.rs): on Linux the
 * window manager holds the pointer from such a press to its release, which
 * the page never gets, so the engine's own scroll bar, under the band, went
 * on dragging after it. The thumb's drag here ends at the release, at a
 * cancel, when the pointer capture is lost, when the window loses the focus
 * or the page is hidden, and at a move with no button held (a release that
 * never came), as Settings' sliders do (slider.ts).
 *
 * A press on the track beside the thumb scrolls a page toward it. The
 * press is the scroll bar's: the terminal never sees it (no selection, no
 * report to a program reading the mouse), and the keyboard stays where it was.
 */
import type { Terminal } from '@xterm/xterm';
import { timed } from './frame-trace';
import { windowRadiusNow } from './chrome';
import { clipOffsetPx } from './terminal-screen';

/** The scroll bar width's range in Settings, in px. */
export const MIN_WIDTH_PX = 2;
export const MAX_WIDTH_PX = 16;
/**
 * How long after the mouse leaves the track the thumb narrows, and how long after the pane stops
 * scrolling a hidden thumb fades. Each change itself takes a quarter second (the transitions on
 * .pane-scroll-bar-thumb in panes.css).
 * @internal Exported for its tests.
 */
export const LEAVE_MS = 500;
/** @internal Exported for its tests. */
export const SCROLL_LINGER_MS = 500;
/**
 * The space the terminal leaves at its right for the scroll bar, in px. With the engine's scroll bar xterm
 * left 15 (its fallback) in a pane opened before it was laid out (a tab's first), and 7 (the bar's width)
 * in one opened into a laid-out tab; every pane leaves 15 now. The track lies over it, and over the
 * padding beside it, so text clears even the wide thumb at the default padding.
 */
export const TEXT_GUTTER_PX = 15;
/** The thumb's least height, so a long scrollback still has one to take. */
const MIN_THUMB_PX = 20;

/** The scroll bar as the platform has its own (window_platform in lib.rs). Lengths in CSS px. */
export interface PlatformScrollBar {
  /** The platform's scroll bar width. */
  width: number;
  /** The band inside the window's edges where a press resizes the window, at the scale it was read at. */
  inset: number;
  /**
   * Where the band grows with the scale (Linux: 5 px at each step of GTK's whole-number scale), its
   * width at scale 1; the band is then this times the scale now (`resizeInset`), so it follows the
   * window to a screen of another scale. Null or absent elsewhere.
   */
  insetPerScale?: number | null;
  /** The platform's scroll bars hide while they are not used. */
  hide: boolean;
}

/** The platform's, until window_platform says (and where it cannot): shown, 12 px (scrollbar.rs's
 * MODERN_WIDTH), no band. */
let platform: PlatformScrollBar = { width: 12, inset: 0, insetPerScale: null, hide: false };

export function setPlatformScrollBar(metrics: Partial<PlatformScrollBar> | undefined): void {
  if (!metrics) return;
  const number = (v: unknown, fallback: number) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : fallback);
  const perScale = metrics.insetPerScale;
  platform = {
    width: number(metrics.width, platform.width),
    inset: number(metrics.inset, platform.inset),
    insetPerScale: typeof perScale === 'number' && Number.isFinite(perScale) && perScale >= 0 ? perScale : null,
    hide: typeof metrics.hide === 'boolean' ? metrics.hide : platform.hide,
  };
  showResizeInset();
}

/**
 * The least space between the drawn thumb and the window's edge, in px: the thumb is never flush with
 * the edge. Where no band takes a press there (macOS, whose window resizes outside its frame; a
 * maximized window), the track, which takes the mouse, still runs to the edge, so a mouse thrown to the
 * screen's edge lands on the bar.
 * @internal Exported for its tests.
 */
export const MIN_EDGE_INSET_PX = 4;

/**
 * The band inside the window's edges where a press resizes the window, in CSS px, now: 0 while the window
 * is maximized. Where it grows with the scale it is taken at the page's device pixel ratio: on Linux
 * WebKitGTK's is GTK's scale, the whole number tauri-runtime-wry and tao multiply their band by.
 * @internal Exported for its tests.
 */
export function resizeInset(): number {
  return maximized ? 0 : platformInset();
}

/** The band the platform has while the window is not maximized: `resizeInset`'s, maximized or not. */
function platformInset(): number {
  const perScale = platform.insetPerScale;
  if (typeof perScale !== 'number') return Math.ceil(platform.inset);
  return Math.ceil(perScale * Math.max(1, Math.round(window.devicePixelRatio || 1)));
}

/**
 * The window is maximized: it has no band then (neither Tauri's resize window on Windows nor its press
 * handler on Linux resizes a maximized window), so the scroll bars' tracks go to the screen's edge.
 */
let maximized = false;

/** Whether the window's maximized state matters here: only where the platform has a band. */
export function bandFollowsMaximized(): boolean {
  return platformInset() > 0;
}

/** Say whether the window is maximized; true if that changed the band (the scroll bars then go again). */
export function setWindowMaximized(on: boolean): boolean {
  if (on === maximized) return false;
  maximized = on;
  showResizeInset();
  return true;
}

/**
 * The band as `--tp-resize-inset`, which the Settings panel's scroll bar keeps out of (settings.css), and
 * at least MIN_EDGE_INSET_PX: the engine's bar there takes the mouse where it is drawn.
 */
function showResizeInset(): void {
  document.documentElement.style.setProperty('--tp-resize-inset', `${Math.max(MIN_EDGE_INSET_PX, resizeInset())}px`);
}

/**
 * Calls `changed` whenever the page's device pixel ratio changes (the window moved to a screen of
 * another scale, the scale changed), after the band is measured again; a stop function.
 */
export function watchScale(changed: () => void): () => void {
  let stopped = false;
  const query = () => matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  let list = query();
  const onChange = () => {
    list.removeEventListener('change', onChange);
    if (stopped) return;
    list = query();
    list.addEventListener('change', onChange);
    showResizeInset();
    changed();
  };
  list.addEventListener('change', onChange);
  return () => {
    stopped = true;
    list.removeEventListener('change', onChange);
  };
}

/** The platform's, as Settings shows them for its defaults: the width clamped to the setting's range. */
export function platformScrollBar(): PlatformScrollBar {
  return { ...platform, width: clampWidth(platform.width), inset: resizeInset() };
}

/**
 * A scroll bar width as Settings has it: whole px, from MIN_WIDTH_PX to MAX_WIDTH_PX.
 * @internal Exported for its tests.
 */
export function clampWidth(px: number): number {
  return Math.max(MIN_WIDTH_PX, Math.min(MAX_WIDTH_PX, Math.round(px)));
}

/** What the panes' scroll bars look like: the settings, each one absent taking the platform's. */
interface ScrollBarLook {
  width: number;
  hide: boolean;
  inset: number;
  /** The window's corner radius, where the page rounds it (chrome.ts), else 0. */
  corner: number;
}

export function scrollBarLook(settings: { hideScrollbar?: boolean; scrollbarWidth?: number }): ScrollBarLook {
  const width = typeof settings.scrollbarWidth === 'number' && Number.isFinite(settings.scrollbarWidth) ? settings.scrollbarWidth : platform.width;
  return { width: clampWidth(width), hide: settings.hideScrollbar ?? platform.hide, inset: resizeInset(), corner: windowRadiusNow() };
}

/**
 * Where the track goes in its host (`host`, the terminal's box), in a window `win` wide and tall:
 * - `right` and `bottom`: how far its right and bottom keep inside the host, out of the band `inset` px
 *   inside the window's edges (a host away from the window's edge keeps none);
 * - `edgeRight` and `edgeBottom`: how far the drawn thumb keeps inside the track besides, so that it is
 *   MIN_EDGE_INSET_PX from the window's edge at least, the track (the mouse's) running on to the edge;
 *   and, in a window whose corners are rounded by `corner` px (chrome.ts), so that a thumb within that of
 *   the window's right edge ends above the corner's curve.
 * @internal Exported for its tests.
 */
export function trackInsets(
  host: { right: number; bottom: number },
  win: { width: number; height: number },
  inset: number,
  corner = 0,
): { right: number; bottom: number; edgeRight: number; edgeBottom: number } {
  const right = Math.max(0, Math.ceil(inset - (win.width - host.right)));
  const bottom = Math.max(0, Math.ceil(inset - (win.height - host.bottom)));
  const fromRight = win.width - host.right + right;
  const fromBottom = win.height - host.bottom + bottom;
  return {
    right,
    bottom,
    edgeRight: Math.max(0, Math.ceil(MIN_EDGE_INSET_PX - fromRight)),
    edgeBottom: Math.max(0, Math.ceil(MIN_EDGE_INSET_PX - fromBottom), fromRight < corner ? Math.ceil(corner - fromBottom) : 0),
  };
}

/**
 * The thumb in a track `track` px tall, for a buffer of `rows` rows shown, `baseY` lines above them at
 * most, and the view `viewportY` lines down: its top and height in px, or null when there is nothing to
 * scroll.
 * @internal Exported for its tests.
 */
export function thumbGeometry(track: number, rows: number, baseY: number, viewportY: number): { top: number; height: number } | null {
  if (baseY <= 0 || track <= 0 || rows <= 0) return null;
  const height = Math.min(track, Math.max(Math.min(MIN_THUMB_PX, track), (track * rows) / (baseY + rows)));
  const at = Math.max(0, Math.min(baseY, viewportY));
  return { top: ((track - height) * at) / baseY, height };
}

/**
 * The line the view is at when a thumb `height` px tall in a track `track` px tall, pressed with the view
 * at `startY`, has been dragged `dy` px down; between 0 and `baseY`.
 * @internal Exported for its tests.
 */
export function lineForDrag(track: number, height: number, baseY: number, startY: number, dy: number): number {
  const run = track - height;
  if (run <= 0 || baseY <= 0) return Math.max(0, Math.min(baseY, startY));
  return Math.max(0, Math.min(baseY, Math.round(startY + (dy * baseY) / run)));
}

/**
 * When the thumb is wide and when it shows: wide while the mouse is over the track or drags the thumb,
 * and for LEAVE_MS after; shown while wide, while the view scrolls and for SCROLL_LINGER_MS after, and
 * always unless the scroll bar hides. `changed` is told each change.
 * @internal Exported for its tests.
 */
export class ScrollBarState {
  private hovered = false;
  private dragging = false;
  private leaving: ReturnType<typeof setTimeout> | null = null;
  private scrolling: ReturnType<typeof setTimeout> | null = null;
  private hides = false;
  private _wide = false;

  constructor(private changed: () => void) {}

  /** The thumb is at the track's full width. */
  get wide(): boolean {
    return this._wide;
  }

  /** The thumb shows: it is opaque. */
  get shown(): boolean {
    return !this.hides || this._wide || this.scrolling !== null;
  }

  get isDragging(): boolean {
    return this.dragging;
  }

  setHides(on: boolean): void {
    if (on === this.hides) return;
    this.hides = on;
    this.changed();
  }

  enter(): void {
    this.hovered = true;
    this.widen();
  }

  leave(): void {
    this.hovered = false;
    this.narrowLater();
  }

  dragStart(): void {
    this.dragging = true;
    this.widen();
  }

  dragEnd(): void {
    if (!this.dragging) return;
    this.dragging = false;
    this.narrowLater();
  }

  /** The view moved: the thumb shows, until SCROLL_LINGER_MS after the last move. */
  scrolled(): void {
    // Shown always, unless it hides: no linger to keep.
    if (!this.hides) return;
    const was = this.shown;
    if (this.scrolling !== null) clearTimeout(this.scrolling);
    this.scrolling = setTimeout(() => {
      this.scrolling = null;
      this.changed();
    }, SCROLL_LINGER_MS);
    if (!was) this.changed();
  }

  dispose(): void {
    if (this.leaving !== null) clearTimeout(this.leaving);
    if (this.scrolling !== null) clearTimeout(this.scrolling);
    this.leaving = null;
    this.scrolling = null;
  }

  private widen(): void {
    if (this.leaving !== null) clearTimeout(this.leaving);
    this.leaving = null;
    if (this._wide) return;
    this._wide = true;
    this.changed();
  }

  private narrowLater(): void {
    if (this.hovered || this.dragging || !this._wide || this.leaving !== null) return;
    this.leaving = setTimeout(() => {
      this.leaving = null;
      if (this.hovered || this.dragging) return;
      this._wide = false;
      this.changed();
    }, LEAVE_MS);
  }
}

/** The scroll bar of `terminal`, over the right edge of its element (opened). */
export class PaneScrollBar {
  readonly element: HTMLElement;
  private thumb: HTMLElement;
  private state: ScrollBarState;
  private look: ScrollBarLook;
  private listening = new AbortController();
  private disposables: { dispose(): void }[] = [];
  private frame: number | null = null;
  /** The next frame measures the track's place again (its host or the window resized), not only draws. */
  private placeDue = false;
  /** The track's height as last placed: drawing reads no layout. */
  private trackHeight = 0;
  /** The thumb's place as last drawn, and the line the view was at. */
  private geometry: { top: number; height: number } | null = null;
  private lastY: number | null = null;
  /** xterm said the buffer scrolled since the last draw (once a line at the bottom: drawn once a frame). */
  private scrolledSinceDraw = false;
  /** The thumb's drag, until it ends: its listeners. */
  private drag: AbortController | null = null;

  constructor(private terminal: Terminal, look: ScrollBarLook) {
    const host = terminal.element;
    if (!host) throw new Error('the terminal is not open');
    this.look = look;
    this.element = document.createElement('div');
    this.element.className = 'pane-scroll-bar';
    this.thumb = document.createElement('div');
    this.thumb.className = 'pane-scroll-bar-thumb';
    this.element.appendChild(this.thumb);
    host.appendChild(this.element);
    this.state = new ScrollBarState(() => this.showState());
    this.state.setHides(look.hide);
    this.showState();

    const { signal } = this.listening;
    const el = this.element;
    el.addEventListener('pointerenter', () => this.state.enter(), { signal });
    el.addEventListener('pointerleave', () => this.state.leave(), { signal });
    el.addEventListener('pointerdown', (e) => this.press(e), { signal });
    // The engine's mouse press, which a canceled pointerdown does not stop: no selection, no focus moved,
    // and not the terminal's (it would select, or report the press to a program reading the mouse).
    for (const type of ['mousedown', 'mouseup', 'click', 'dblclick'] as const) {
      el.addEventListener(type, (e) => {
        if (e.button !== 0 || !this.geometry) return;
        e.preventDefault();
        e.stopPropagation();
      }, { signal });
    }

    const update = () => this.schedule(false);
    const resize = () => this.schedule(true);
    this.disposables.push(
      // Every scroll of the buffer shows a hidden thumb, output with a full scrollback too: xterm trims
      // it then and the view stays at the same line, but it still says the buffer scrolled.
      terminal.onScroll(() => {
        this.scrolledSinceDraw = true;
        update();
      }),
      terminal.onResize(update),
      // Output may move a clipped screen (terminal-screen.ts `replaceClipped`, a frame before this one): the
      // track placed again with it.
      terminal.onWriteParsed(() => this.schedule(!!this.terminal.element?.parentElement?.classList.contains('screen-clipped'))),
      terminal.buffer.onBufferChange(update),
    );
    // The wheel (and the keys that page the view) scroll xterm's viewport element, and xterm follows it
    // with its scroll event silenced (Viewport's `suppressScrollEvent`): no onScroll comes for them.
    host.querySelector('.xterm-viewport')?.addEventListener('scroll', update, { passive: true, signal });
    const resized = new ResizeObserver(resize);
    resized.observe(host);
    // The pane's box: a clipped screen keeps its size while the box around it changes.
    if (host.parentElement) resized.observe(host.parentElement);
    this.disposables.push({ dispose: () => resized.disconnect() });
    window.addEventListener('resize', resize, { signal });
    this.place();
    this.draw();
  }

  /**
   * Take a new look (the settings changed, or the window's scale and so its resize band). The track is
   * placed again at once only when its width or band changed; otherwise at the next frame, so a settings
   * change reads no layout per pane (a font or padding change resizes the host, which places it again).
   */
  apply(look: ScrollBarLook): void {
    const moved = look.width !== this.look.width || look.inset !== this.look.inset || look.corner !== this.look.corner;
    this.look = look;
    this.state.setHides(look.hide);
    if (!moved) {
      this.schedule(false);
      return;
    }
    this.place();
    this.draw();
  }

  dispose(): void {
    this.drag?.abort();
    this.listening.abort();
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
    if (this.frame !== null) cancelAnimationFrame(this.frame);
    this.frame = null;
    this.state.dispose();
    this.element.remove();
  }

  /**
   * Draw again at the next frame (once however many changes come before it), and measure the track's
   * place again first when `place`. Output only draws: the thumb's styles are written, no layout read.
   */
  private schedule(place: boolean): void {
    this.placeDue ||= place;
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => timed('scrollBar', () => {
      this.frame = null;
      if (this.placeDue) this.place();
      this.draw();
    }));
  }

  /**
   * The track's width, and its place out of the window's resize band. The band is measured from the
   * page's edges, which are the window's: the page fills the window, and Termpaper's 1 px frame is
   * drawn in it.
   */
  private place(): void {
    this.placeDue = false;
    const host = this.terminal.element;
    if (!host) return;
    // A screen larger than its pane's box (Maximize Focused Pane, terminal-screen.ts) shows part of itself
    // in the box: the track keeps to the box, at its right edge and its height, past what is clipped.
    const box = host.parentElement?.classList.contains('screen-clipped') ? host.parentElement : null;
    const shown = box ?? host;
    // Moved left and down to show its lowest text (terminal-screen.ts `clipOffsetPx`): less is clipped at the
    // right, more at the top.
    const offset = box ? clipOffsetPx(this.terminal) : { x: 0, y: 0 };
    const clippedRight = box ? Math.max(0, host.offsetWidth - box.clientWidth - offset.x) : 0;
    const clippedTop = box ? Math.max(0, host.offsetHeight - box.clientHeight - offset.y) : 0;
    const insets = trackInsets(shown.getBoundingClientRect(), { width: window.innerWidth, height: window.innerHeight }, this.look.inset, this.look.corner);
    const style = this.element.style;
    // The track runs on past the thumb to the window's edge where the thumb keeps off it.
    style.width = `${this.look.width + insets.edgeRight}px`;
    style.right = `${insets.right + clippedRight}px`;
    style.bottom = `${insets.bottom}px`;
    style.top = box ? `${clippedTop}px` : '';
    style.setProperty('--pane-scroll-bar-edge', `${insets.edgeRight}px`);
    // The track spans the padding box it shows in, top to `bottom`; the thumb runs in it, short of the edge.
    this.trackHeight = Math.max(0, shown.clientHeight - insets.bottom - insets.edgeBottom);
  }

  /** The thumb where the view is; a move of the view shows a hidden one for a while. */
  private draw(): void {
    const buffer = this.terminal.buffer.active;
    const geometry = thumbGeometry(this.trackHeight, this.terminal.rows, buffer.baseY, buffer.viewportY);
    const was = this.geometry;
    this.geometry = geometry;
    this.thumb.hidden = geometry === null;
    // With nothing to scroll (no scrollback, the alternate screen) the track takes no mouse: a press or a
    // move there is the terminal's (a program reading the mouse, a click that focuses the pane).
    const idle = geometry === null;
    if (idle !== this.element.classList.contains('pane-scroll-bar-idle')) {
      this.element.classList.toggle('pane-scroll-bar-idle', idle);
      if (idle) this.state.leave();
    }
    // A scroll xterm makes itself is drawn twice (its onScroll, then its viewport's scroll): the second
    // writes nothing.
    if (geometry && (geometry.top !== was?.top || geometry.height !== was?.height)) {
      this.thumb.style.top = `${geometry.top}px`;
      this.thumb.style.height = `${geometry.height}px`;
    }
    const y = buffer.viewportY;
    if (this.scrolledSinceDraw || (this.lastY !== null && y !== this.lastY)) this.state.scrolled();
    this.scrolledSinceDraw = false;
    this.lastY = y;
  }

  private showState(): void {
    this.element.classList.toggle('pane-scroll-bar-wide', this.state.wide);
    this.element.classList.toggle('pane-scroll-bar-shown', this.state.shown);
  }

  /** A press on the track: on the thumb, its drag; beside it, a page toward the press. */
  private press(e: PointerEvent): void {
    // With nothing to scroll the press is the terminal's (the track takes no mouse then, panes.css).
    const geometry = this.geometry;
    if (e.button !== 0 || !geometry) return;
    e.preventDefault();
    e.stopPropagation();
    this.drag?.abort();
    const y = e.clientY - this.element.getBoundingClientRect().top;
    if (y < geometry.top) this.terminal.scrollPages(-1);
    else if (y > geometry.top + geometry.height) this.terminal.scrollPages(1);
    else this.startDrag(e, geometry);
  }

  /** The thumb's drag from the press `down`, until it ends (see the top of this file). */
  private startDrag(down: PointerEvent, geometry: { top: number; height: number }): void {
    const g = new AbortController();
    this.drag = g;
    const pointer = down.pointerId;
    const startY = this.terminal.buffer.active.viewportY;
    const track = this.trackHeight;
    const el = this.element;
    const end = () => g.abort();
    g.signal.addEventListener('abort', () => {
      if (this.drag === g) this.drag = null;
      try {
        if (el.hasPointerCapture?.(pointer)) el.releasePointerCapture(pointer);
      } catch {
        // The pointer is gone already.
      }
      el.classList.remove('pane-scroll-bar-dragging');
      this.state.dragEnd();
    });
    this.state.dragStart();
    el.classList.add('pane-scroll-bar-dragging');
    try {
      el.setPointerCapture(pointer);
    } catch {
      // No capture (the pointer is gone, or a test's event): the document still gets the moves.
    }
    const listen = { signal: g.signal };
    document.addEventListener('pointermove', (e) => {
      if (e.pointerId !== pointer) return;
      // No button held: the release was never seen (the window manager had the pointer). The drag is over.
      if ((e.buttons & 1) === 0) {
        end();
        return;
      }
      const buffer = this.terminal.buffer.active;
      const line = lineForDrag(track, geometry.height, buffer.baseY, startY, e.clientY - down.clientY);
      if (line !== buffer.viewportY) this.terminal.scrollToLine(line);
    }, listen);
    for (const type of ['pointerup', 'pointercancel'] as const) {
      document.addEventListener(type, (e) => { if (e.pointerId === pointer) end(); }, listen);
    }
    el.addEventListener('lostpointercapture', end, listen);
    window.addEventListener('blur', end, listen);
    document.addEventListener('visibilitychange', end, listen);
  }
}
