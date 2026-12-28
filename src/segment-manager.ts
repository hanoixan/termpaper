import { trustedInput } from './trusted';
import { Terminal, IMarker, IDisposable } from '@xterm/xterm';
import { cellMetrics } from './cell-metrics';
import type { Size } from './freeze/still';
import { expectFrameFocus, guardFrame, releaseFrameHold } from './frame-focus';
import { wheelGesture } from './wheel-gesture';
import type { InputKind, Mode, Settle } from './protocol/page-input';
import { type Blend, DEFAULT_BLEND, endOnly, endTied, type Natural, type Placement, placementOfRows, reserved, resolve, type Resolved } from './protocol/placement';
import type { DrawMask } from './canvas/types';

type RemovalReason = 'closed' | 'erased' | 'trimmed' | 'buffer';

/**
 * A live frame's input under first focus (RFC 7.4): what happens to each kind over it, and the offer of an
 * event to its page. Without one (a still, a test), the shield works as for modal focus.
 */
export interface ContentInput {
  mode(kind: InputKind): Mode;
  offer(kind: InputKind, event: Record<string, unknown>, settle: Settle): void;
}
type BufferType = 'normal' | 'alternate';

/** How content is placed (RFC 8.2 to 8.4); a number of rows is `cb=rows-1` with the defaults (today's `h`). */
interface PlaceOptions {
  placement: Placement;
  blend?: Blend;
  /** Whether its end row follows the cursor now: false after a prompt mark, until its scope is heard from (RFC 8.2). */
  follows?: () => boolean;
}

/** Where content lies for its program (RFC 7.2.1, `@placed`): cells from its anchor row, and CSS px. */
export interface PlacedInfo {
  rect: { row: number; col: number; rows: number; cols: number; width: number; height: number };
  screen: { rows: number; cols: number; width: number; height: number };
  /** The visible slice of its page, in the page's own CSS px (termpaper.view); null when none is on screen. */
  view: { x: number; y: number; width: number; height: number } | null;
}

/**
 * A still's place once content has ended (RFC 8.5): fixed rows from its own top line, in cells, so a change of
 * font size scales it; `cols` null for the pane's whole width.
 */
interface Fixed {
  rows: number;
  /** Its top within its top line, in rows (a free side's edge need not lie on a cell boundary). */
  offset: number;
  col: number;
  cols: number | null;
}

/** What the renderer reads of the content (vendor patch 34, IContentLayers): the cover now, and when it changed. */
export interface ContentLayers {
  cover(): ContentCover | null;
  onChange(listener: () => void): { dispose(): void };
}

/** The part of ended content its still holds (RFC 8.5), CSS px within its rectangle. */
interface StillSlice {
  top: number;
  height: number;
  width: number;
}

/**
 * The content over the viewport's cells, for the renderer's content layers (RFC 8.4): per cell, the topmost under-text
 * item's mask (an index into `masks`, -1 for none) and whether any covering item hides its glyph (`nf`).
 */
export interface ContentCover {
  version: number;
  cols: number;
  rows: number;
  masks: DrawMask[];
  mask: Int16Array;
  noFg: Uint8Array;
  /**
   * Per cell, a `tn` item's virtual binding (RFC 8.4): handle (negative, 0 for none), row and column offset in its
   * rectangle's cells; the renderer draws it as a tinted texture, as it draws a bound cell.
   */
  tint: Int32Array;
  /** Each virtual handle's texture: the page's last snapshot, stretched over its rectangle's cells. */
  textures: Map<number, TintTexture>;
}

/** A `tn` item's texture, as the renderer's texture pass reads a canvas texture (vendor ITextureInfo). */
export interface TintTexture {
  canvas: { id: number; width: number; height: number; frame: number; source: TexImageSource | null };
  x: number;
  y: number;
  w: number;
  h: number;
  rows: number;
  cols: number;
  scale: 'stretch';
  justify: string;
  edges: string;
  noFg: true;
  tint: true;
}

/** A `tn` item's picture of its page (a snapshot), and how many it has had. */
interface TintSource {
  bitmap: ImageBitmap;
  width: number;
  height: number;
  frame: number;
}

interface TrackedIframe {
  /** The live frame; null once the content is a still, or was placed as one. */
  element: HTMLIFrameElement | null;
  /** The still (an <img>) or empty box shown instead of the frame. */
  picture: HTMLElement | null;
  /** The wrapper's width when last shown, in CSS pixels: a still is made at it while hidden. */
  width: number;
  wrapper: HTMLElement;
  marker: IMarker;
  buffer: BufferType;
  disposables: IDisposable[];
  placement: Placement;
  blend: Blend;
  follows: () => boolean;
  /** The end row (RFC 8.2): the lowest line the cursor has reached; only for end-tied content. */
  end: IMarker | null;
  /** The anchor line left the scrollback, for content whose rows both count from the end (RFC 8.7): line 0. */
  anchorGone: boolean;
  /** The page's natural size, as its runtime reports it (RFC 8.2). */
  natural: Natural | null;
  /** Set once it is a still (RFC 8.5). */
  fixed: Fixed | null;
  /** Where it lay at its last placing, null while not placed or hidden by its buffer. */
  resolved: Resolved | null;
  /** What `placed` last said, to send only changes. */
  placedKey: string;
  /** A `tn` item's snapshot of its page (RFC 8.4), and its virtual texture handle. */
  tint: TintSource | null;
  tintHandle: number;
  maximized: boolean;
  reposition: () => void;
  toggleButton: HTMLButtonElement;
  killButton: HTMLButtonElement;
  /** Over a live frame while it does not have the keyboard: the page sees no pointer until a press here. */
  shield: HTMLElement | null;
}

/** The modifiers of an event, as an offered event carries them (RFC 7.4). */
const modifiers = (e: MouseEvent) => ({ alt: e.altKey, ctrl: e.ctrlKey, shift: e.shiftKey, meta: e.metaKey });

// Their stroke is the stylesheet's (.termpaper-content-button svg, src/styles/panes.css).
const CHEVRON_UP = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="18 15 12 9 6 15"/></svg>';
const CHEVRON_DOWN = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="6 9 12 15 18 9"/></svg>';
const X_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>';

/**
 * The box a screen's content items lie in: the screen's size, clipping them to it. A block taller than the pane,
 * scrolled up, would otherwise reach over the pane bar above the screen (nothing else clips the screen). Its
 * `overflow: clip` makes no stacking context, so a frame under the text stays in the screen's, under its canvas.
 */
function contentClip(screen: Element): HTMLElement {
  const found = screen.querySelector<HTMLElement>(':scope > .termpaper-content-clip');
  if (found) return found;
  const clip = document.createElement('div');
  clip.className = 'termpaper-content-clip';
  screen.appendChild(clip);
  return clip;
}

/** Overlays line feed content frames on the rows their programs reserved. */
export class SegmentManager {
  private iframes = new Map<string, TrackedIframe>();
  /** Inserted, waiting for their place in the stream. */
  private pending = new Set<string>();
  private root: HTMLElement;
  private activeContainer: HTMLElement;
  private terminal!: Terminal;
  private disposables: IDisposable[] = [];
  /** Lines of a wheel turned over content that left it (RFC 7.4) not yet scrolled: their fractions add up. */
  private wheelRest = 0;
  /** Each live frame's shield's wheel handler: a gesture begun on it is forwarded to it from anywhere in the pane. */
  private shieldWheels = new WeakMap<EventTarget, (e: WheelEvent) => void>();
  /** Content removed by the user or the terminal, not by removeIframe. */
  onRemoved?: (id: string, reason: RemovalReason) => void;
  /** Content's rectangle or the screen changed (RFC 7.2.1, `@placed`); called at most once a placing. */
  onPlaced?: (id: string, info: PlacedInfo) => void;
  /** Content under the text appeared in the buffer shown, or the last left it: the pane's default background then goes transparent. */
  onUnderChange?: (on: boolean) => void;
  /** Told when the content over the viewport's cells changed: the renderer draws again. */
  private readonly coverListeners = new Set<() => void>();
  private underShown = false;
  private coverVersion = 0;
  private cover: ContentCover | null = null;
  private coverKey = '';
  /** What `contentCover` last built its cover for: the same key returns the same cover. */
  private coverViewKey = '';
  /** The last virtual texture handle given out (`tn` items' handles are negative). */
  private tintHandles = 0;
  onIframeFocused?: (id: string) => void;

  constructor(root: HTMLElement) {
    this.root = root;
    this.root.classList.add('segment-root');

    this.activeContainer = document.createElement('div');
    this.activeContainer.className = 'term-segment active';
    this.root.appendChild(this.activeContainer);
  }

  init(terminal: Terminal): void {
    this.terminal = terminal;

    // CSI J (Erase in Display) clears content along with text. The erased
    // range is in buffer lines: the screen starts at baseY. Mode 3 clears the
    // screen too, for the inbox ConPTY (conhost), which panes fall back to if
    // the bundled one is missing: its only screen clear (cmd's cls) is ESC[3J
    // ESC[H and then EL on every row, and EL alone must not remove content,
    // since conhost repaints with EL on resize. The bundled ConPTY sends cls
    // as ESC[H ESC[2J ESC[3J and does not repaint on resize.
    this.disposables.push(this.terminal.parser.registerCsiHandler({ final: 'J' }, (params) => {
      const mode = (params[0] ?? 0) as number;
      const top = this.terminal.buffer.active.baseY;
      const cursorLine = top + this.terminal.buffer.active.cursorY;
      const bottom = top + this.terminal.rows - 1;
      if (mode === 0) this.removeIframesInRange(cursorLine, bottom);
      else if (mode === 1) this.removeIframesInRange(top, cursorLine);
      // A clear of the whole screen takes content any row of which is on it: one whose first row has scrolled
      // into the scrollback still shows its others at the top (bash's Ctrl+L, clear).
      else if (mode === 2) this.removeIframesInRange(top, bottom, true);
      else if (mode === 3) this.removeIframesInRange(0, bottom, true);
      return false; // let xterm.js process it as usual
    }));

    this.disposables.push(this.terminal.buffer.onBufferChange((buffer) => this.bufferChanged(buffer.type)));

    // The end row of end-tied content follows the cursor down, after each parsed write and line feed (RFC 8.2).
    this.disposables.push(this.terminal.onLineFeed(() => this.advanceEnds()));
    // (A headless stand-in may lack it: its line feeds still move the end row.)
    if (typeof this.terminal.onWriteParsed === 'function') this.disposables.push(this.terminal.onWriteParsed(() => this.advanceEnds()));

    // A wheel gesture begun on a page goes on to it when the pointer leaves it (RFC 7.4): its turns that land
    // elsewhere in the pane are given to its shield. Before xterm's own, which would scroll by them.
    const forward = (e: Event) => {
      const origin = wheelGesture(e).origin;
      const handler = origin && e.target !== origin ? this.shieldWheels.get(origin) : undefined;
      if (handler && (origin as HTMLElement).isConnected) handler(e as WheelEvent);
    };
    this.root.addEventListener('wheel', forward, { capture: true, passive: false });
    this.disposables.push({ dispose: () => this.root.removeEventListener('wheel', forward, { capture: true }) });

    const onMessage = (event: MessageEvent) => {
      const { type, name } = event.data ?? {};
      if (type !== 'termpaper' || name !== '_focus_release') return;
      // Only this pane's own content: every pane hears every frame's messages.
      if (!event.source || this.findIframeIdByWindow(event.source as Window) === null) return;
      releaseFrameHold();
      this.terminal.focus();
    };
    window.addEventListener('message', onMessage);
    this.disposables.push({ dispose: () => window.removeEventListener('message', onMessage) });
  }

  getActiveContainer(): HTMLElement {
    return this.activeContainer;
  }

  insertIframe(id: string, iframe: HTMLElement, place: number | PlaceOptions, input?: ContentInput): void {
    const options: PlaceOptions = typeof place === 'number' ? { placement: placementOfRows(place) } : place;
    // xterm parses writes later, in order. This callback runs at the message's
    // place in the stream: after the text before it, before the program's line
    // feeds. The cursor's line then is the anchor (RFC 8: c is sent at column 1),
    // and the marker follows it as lines scroll and are trimmed.
    this.pending.add(id);
    this.terminal.write('', () => {
      if (!this.pending.has(id)) return;
      // The inbox ConPTY (conhost, the fallback when the bundled one is
      // missing) can pass the OSC through before the CR LF that ends the
      // command line, so the cursor may still be on that line: the content
      // then starts on the next line. On the last row that line does not
      // exist yet, so wait for the line feed that makes it. The bundled
      // ConPTY keeps them in order, so c arrives in column 1.
      // Content that reserves no rows (RFC 8.3) is placed at the cursor's line at once: no line feed follows it,
      // and its cursor may be in any column.
      const active = this.terminal.buffer.active;
      if (!reserved(options.placement) || active.cursorX === 0 || active.cursorY < this.terminal.rows - 1) {
        this.pending.delete(id);
        this.placeIframe(id, iframe, options, active.cursorX === 0 || !reserved(options.placement) ? 0 : 1, input);
        return;
      }
      const lineFeed = this.terminal.onLineFeed(() => {
        lineFeed.dispose();
        if (this.pending.delete(id)) this.placeIframe(id, iframe, options, 0, input);
      });
    });
  }

  private placeIframe(id: string, iframe: HTMLElement, options: PlaceOptions, lineOffset: number, input?: ContentInput): void {
    const { placement } = options;
    const blend = options.blend ?? DEFAULT_BLEND;
    const buffer = this.terminal.buffer.active.type as BufferType;
    const marker = this.terminal.registerMarker(lineOffset);
    if (!marker) return;
    const screen = this.root.querySelector('.xterm-screen');
    if (!screen) {
      marker.dispose();
      return;
    }
    const wrapper = document.createElement('div');
    wrapper.className = 'termpaper-content-item';
    // Under the text (RFC 8.4): its frame lies under the pane's canvas, its shield and buttons over it.
    wrapper.classList.toggle('termpaper-content-under', !placement.over);
    wrapper.style.zIndex = placement.over ? '10' : '';

    iframe.classList.add('termpaper-content-frame');
    // A still carried from another window is placed as it is (restoreState).
    const frame = iframe instanceof HTMLIFrameElement ? iframe : null;
    // Heard only for focus the user gave it (a press, Alt+Up): a page focusing itself is turned back (RFC 11.3).
    if (frame) guardFrame(frame, () => this.terminal.focus());
    frame?.addEventListener('focus', () => this.onIframeFocused?.(id));
    wrapper.appendChild(iframe);
    const shield = frame ? this.makeShield(id, frame, input) : null;
    if (shield) wrapper.appendChild(shield);

    const toggleButton = document.createElement('button');
    toggleButton.className = 'termpaper-content-button termpaper-maximize-toggle';
    toggleButton.innerHTML = CHEVRON_UP;
    toggleButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.toggleMaximize(id);
      this.giveKeyboard(id); // the user's click on the toggle
    });
    wrapper.appendChild(toggleButton);

    const killButton = document.createElement('button');
    killButton.className = 'termpaper-content-button termpaper-kill-toggle';
    killButton.innerHTML = X_ICON;
    killButton.addEventListener('click', (e) => {
      e.stopPropagation();
      this.dropped(id, 'closed');
    });
    wrapper.appendChild(killButton);

    contentClip(screen).appendChild(wrapper);

    const reposition = () => this.reposition(id);

    this.iframes.set(id, {
      element: frame,
      picture: frame ? null : iframe,
      width: (screen as HTMLElement).clientWidth,
      wrapper,
      marker,
      buffer,
      disposables: [
        this.terminal.onScroll(() => reposition()),
        this.terminal.onRender(() => reposition()),
        this.terminal.onResize(() => reposition()),
        // The marker is disposed when its line leaves the scrollback: the content goes, unless both its row edges
        // count from the end; its span's top is then the buffer's first line (RFC 8.7).
        marker.onDispose(() => {
          const entry = this.iframes.get(id);
          if (entry && entry.marker !== marker) return; // a still re-anchored to its own top line
          if (entry && !entry.fixed && endOnly(entry.placement)) entry.anchorGone = true;
          else this.dropped(id, 'trimmed');
        }),
      ],
      placement,
      blend,
      follows: options.follows ?? (() => true),
      end: endTied(placement) ? this.terminal.registerMarker(lineOffset) ?? null : null,
      anchorGone: false,
      natural: null,
      fixed: null,
      resolved: null,
      placedKey: '',
      tint: null,
      tintHandle: -(++this.tintHandles),
      maximized: false,
      reposition,
      toggleButton,
      killButton,
      shield,
    });
    reposition();
    this.terminal.scrollToBottom();
  }

  /** The anchor line, the end row and the rest of what places content now. */
  private resolveEntry(entry: TrackedIframe): Resolved | null {
    const cell = cellMetrics(this.terminal) ?? { width: 8, height: this.getRowHeight() };
    const screen = { width: this.terminal.cols * cell.width, height: this.terminal.rows * cell.height };
    const anchor = entry.anchorGone ? 0 : entry.marker.line;
    if (!entry.anchorGone && (entry.marker.isDisposed || anchor < 0)) return null;
    if (entry.fixed) {
      const f = entry.fixed;
      const top = (anchor + f.offset) * cell.height;
      const width = f.cols === null ? screen.width : f.cols * cell.width;
      const height = f.rows * cell.height;
      const left = f.cols === null ? 0 : f.col * cell.width;
      return {
        top, left, width, height, ok: height > 0 && width > 0,
        lines: [Math.floor(anchor + f.offset + 1e-9), Math.ceil(anchor + f.offset + f.rows - 1e-9) - 1],
        columns: [Math.floor(left / cell.width + 1e-9), Math.ceil((left + width) / cell.width - 1e-9) - 1],
        page: { width, height, x: 0, y: 0, sx: 1, sy: 1 },
      };
    }
    const end = entry.end && !entry.end.isDisposed ? Math.max(entry.end.line, anchor) : anchor;
    return resolve(entry.placement, { anchor, end, cols: this.terminal.cols, cell, screen, natural: entry.natural, blend: entry.blend });
  }

  /** Place content's wrapper at its rectangle and its page in it (RFC 8.2), or hide it. */
  private reposition(id: string): void {
    const entry = this.iframes.get(id);
    if (!entry) return;
    const { wrapper } = entry;
    if (this.terminal.buffer.active.type !== entry.buffer) {
      wrapper.style.display = 'none';
      entry.resolved = null;
      this.coverChanged();
      return;
    }
    // Read per call: the row height changes with the pane's font size.
    const rowHeight = this.getRowHeight();
    const page = entry.element ?? entry.picture;
    if (entry.maximized) {
      // Over everything, at the pane's size, with no transform, mask, nf or tint (RFC 8.9: maximize).
      wrapper.style.display = 'block';
      wrapper.style.top = '0';
      wrapper.style.left = '0';
      wrapper.style.width = '';
      wrapper.style.height = `${this.terminal.rows * rowHeight}px`;
      wrapper.style.zIndex = '20';
      if (page) Object.assign(page.style, { width: '', height: '', transform: '', opacity: '' });
      entry.resolved = null;
      this.coverChanged();
      return;
    }
    wrapper.style.zIndex = entry.placement.over ? '10' : '';
    const r = this.resolveEntry(entry);
    entry.resolved = r;
    const top = r ? r.top - this.terminal.buffer.active.viewportY * rowHeight : 0;
    const screenHeight = this.terminal.rows * rowHeight;
    if (!r || !r.ok || top + r.height <= 0 || top >= screenHeight) {
      wrapper.style.display = 'none';
    } else {
      wrapper.style.display = 'block';
      wrapper.style.top = `${top}px`;
      wrapper.style.left = `${r.left}px`;
      wrapper.style.width = `${r.width}px`;
      wrapper.style.height = `${r.height}px`;
      // A `tn` item's page shows only as its tint: nothing until its first snapshot (its own colors, black shapes,
      // showed for a frame), its frame still laid out for input.
      if (page) page.style.opacity = entry.blend.tint ? '0' : '';
      if (page && !entry.fixed) {
        const p = r.page;
        const identity = p.x === 0 && p.y === 0 && p.sx === 1 && p.sy === 1;
        // Unscaled, the page fills the rectangle (the stylesheet's 100%); scaled, it is laid out at its own size.
        page.style.width = identity ? '' : `${p.width}px`;
        page.style.height = identity ? '' : `${p.height}px`;
        page.style.transform = identity ? '' : `translate(${p.x}px, ${p.y}px) scale(${p.sx}, ${p.sy})`;
        page.style.transformOrigin = identity ? '' : '0 0';
      }
      if (wrapper.offsetWidth > 0) entry.width = wrapper.offsetWidth;
    }
    this.coverChanged();
    this.notePlaced(id, entry, r, top);
  }

  /** Tell the content's program where it lies, when that or the screen changed (RFC 7.2.1, `@placed`). */
  private notePlaced(id: string, entry: TrackedIframe, r: Resolved | null, top: number): void {
    if (!this.onPlaced || !entry.element || !r) return;
    const cell = cellMetrics(this.terminal) ?? { width: 8, height: this.getRowHeight() };
    const anchor = entry.anchorGone ? 0 : entry.marker.line;
    const screen = { rows: this.terminal.rows, cols: this.terminal.cols, width: this.terminal.cols * cell.width, height: this.terminal.rows * cell.height };
    const rect = {
      row: r.lines[0] - anchor, col: r.columns[0], rows: r.lines[1] - r.lines[0] + 1, cols: r.columns[1] - r.columns[0] + 1,
      width: r.width, height: r.height,
    };
    // The visible slice, in the page's own pixels (termpaper.view).
    const y0 = Math.max(top, 0);
    const y1 = Math.min(top + r.height, screen.height);
    const x0 = Math.max(r.left, 0);
    const x1 = Math.min(r.left + r.width, screen.width);
    const p = r.page;
    const view = r.ok && y1 > y0 && x1 > x0
      ? { x: (x0 - r.left - p.x) / p.sx, y: (y0 - top - p.y) / p.sy, width: (x1 - x0) / p.sx, height: (y1 - y0) / p.sy }
      : null;
    const key = JSON.stringify([rect, screen, view]);
    if (key === entry.placedKey) return;
    entry.placedKey = key;
    this.onPlaced(id, { rect, screen, view });
  }

  /** Each end-tied item's end row moves down to the cursor's line, while it follows (RFC 8.2). */
  private advanceEnds(): void {
    const active = this.terminal.buffer.active;
    const cursor = active.baseY + active.cursorY;
    for (const entry of this.iframes.values()) {
      if (!entry.end || entry.fixed || entry.buffer !== active.type || !entry.follows()) continue;
      if (!entry.end.isDisposed && entry.end.line >= cursor) continue;
      // Below it, or deleted with its line (a scroll region): placed again at the cursor.
      const next = this.terminal.registerMarker(0);
      if (!next) continue;
      entry.end.dispose();
      entry.end = next;
    }
  }

  /** The page's natural size changed (RFC 8.2): place it again. */
  setNatural(id: string, natural: Natural): void {
    const entry = this.iframes.get(id);
    if (!entry) return;
    entry.natural = natural;
    this.reposition(id);
  }

  /** Each item's anchor line, end row and resolved rectangle now, in order of making (the dev harness's pane.placement). */
  placements(): { anchor: number | null; end: number | null; lines: [number, number] | null; ok: boolean; viewportY: number; buffer: string }[] {
    return [...this.iframes.values()].map((entry) => {
      const r = this.resolveEntry(entry);
      return {
        anchor: entry.marker.isDisposed ? null : entry.marker.line,
        end: entry.end && !entry.end.isDisposed ? entry.end.line : null,
        lines: r ? r.lines : null,
        ok: !!r?.ok,
        viewportY: this.terminal.buffer.active.viewportY,
        buffer: entry.buffer,
      };
    });
  }

  /** The content placed, and how (for its handler). */
  placementOf(id: string): Placement | null {
    return this.iframes.get(id)?.placement ?? null;
  }

  /** Whether under-text content shows in the buffer shown, and the cells content covers changed: both told. */
  private coverChanged(): void {
    const under = [...this.iframes.values()].some((e) => !e.placement.over && e.buffer === this.terminal.buffer.active.type && (e.element || e.picture));
    if (under !== this.underShown) {
      this.underShown = under;
      this.onUnderChange?.(under);
    }
    const key = [...this.iframes.entries()].map(([id, e]) => (e.resolved ? `${id}:${e.resolved.lines}:${e.resolved.columns}:${e.resolved.ok}:${e.maximized}:${e.fixed ? 1 : 0}` : '')).join('|');
    if (key === this.coverKey) return;
    this.coverKey = key;
    for (const listener of [...this.coverListeners]) listener();
  }

  /**
   * The content over the viewport's cells (RFC 8.4), for the renderer: the topmost under-text item's mask decides a
   * cell, and any covering item's `nf` hides its glyph. Content that has ended keeps its order and blending (8.5).
   * Maximized content has neither (8.9). null when no content covers a cell.
   */
  contentCover(): ContentCover | null {
    if (!this.terminal || !this.iframes.size) return null;
    const { cols, rows } = this.terminal;
    const viewportY = this.terminal.buffer.active.viewportY;
    // Resolved now, at the render, so the cells follow the content in the same frame (not at onRender, after it).
    const now = [...this.iframes.values()].map((entry) => (
      entry.maximized || entry.buffer !== this.terminal.buffer.active.type || !(entry.element || entry.picture) ? null : this.resolveEntry(entry)));
    const entries = [...this.iframes.values()];
    const key = `${cols}x${rows}@${viewportY}:${now.map((r, i) => (r && r.ok ? `${i}:${r.lines}:${r.columns}:${entries[i]!.tint?.frame ?? 0}` : '')).join('|')}`;
    if (key === this.coverViewKey) return this.cover;
    this.coverViewKey = key;
    const masks: DrawMask[] = [];
    const mask = new Int16Array(cols * rows).fill(-1);
    const noFg = new Uint8Array(cols * rows);
    const tint = new Int32Array(cols * rows * 3);
    const textures = new Map<number, TintTexture>();
    let any = false;
    // In order of making: a newer item lies over an older one.
    let index = 0;
    for (const entry of this.iframes.values()) {
      const r = now[index++];
      if (!r || !r.ok) continue;
      const first = Math.max(r.lines[0], viewportY);
      const last = Math.min(r.lines[1], viewportY + rows - 1);
      const c0 = Math.max(r.columns[0], 0);
      const c1 = Math.min(r.columns[1], cols - 1);
      if (first > last || c0 > c1) continue;
      const m = entry.placement.over ? -1 : masks.push(entry.blend.mask) - 1;
      const t = entry.blend.tint && entry.tint ? entry.tint : null;
      if (t) {
        textures.set(entry.tintHandle, {
          canvas: { id: entry.tintHandle, width: t.width, height: t.height, frame: t.frame, source: t.bitmap },
          x: 0, y: 0, w: t.width, h: t.height,
          rows: r.lines[1] - r.lines[0] + 1, cols: r.columns[1] - r.columns[0] + 1,
          scale: 'stretch', justify: 'cc', edges: 'cc', noFg: true, tint: true,
        });
      }
      for (let line = first; line <= last; line++) {
        const base = (line - viewportY) * cols;
        for (let c = c0; c <= c1; c++) {
          if (m >= 0) mask[base + c] = m;
          if (entry.blend.noFg && (entry.element || entry.fixed)) noFg[base + c] = 1;
          if (t) {
            const k = (base + c) * 3;
            tint[k] = entry.tintHandle;
            tint[k + 1] = line - r.lines[0];
            tint[k + 2] = c - r.columns[0];
          }
        }
      }
      any = true;
    }
    this.cover = any ? { version: ++this.coverVersion, cols, rows, masks, mask, noFg, tint, textures } : null;
    return this.cover;
  }

  /** The content layers the pane's renderer reads (vendor patch 34). */
  contentLayers(): ContentLayers {
    return {
      cover: () => this.contentCover(),
      onChange: (listener) => {
        const own = () => listener();
        this.coverListeners.add(own);
        return { dispose: () => { this.coverListeners.delete(own); } };
      },
    };
  }

  /** Whether a `tn` item has a snapshot yet. */
  hasTint(id: string): boolean {
    return !!this.iframes.get(id)?.tint;
  }

  /**
   * A `tn` item's new snapshot of its page (RFC 8.4): its alpha is drawn in each cell's foreground color. The page's
   * own frame is hidden meanwhile, still laid out for its input. The old snapshot's bitmap is closed.
   */
  setTint(id: string, still: { bitmap: ImageBitmap; width: number; height: number }): void {
    const entry = this.iframes.get(id);
    if (!entry || !entry.blend.tint) {
      still.bitmap.close();
      return;
    }
    const old = entry.tint;
    entry.tint = { ...still, frame: (old?.frame ?? 0) + 1 };
    old?.bitmap.close();
    this.reposition(id);
    for (const listener of [...this.coverListeners]) listener();
  }

  private toggleMaximize(id: string): void {
    const entry = this.iframes.get(id);
    if (!entry) return;
    entry.maximized = !entry.maximized;
    entry.toggleButton.innerHTML = entry.maximized ? CHEVRON_DOWN : CHEVRON_UP;
    entry.reposition();
  }

  focusTerminal(): void {
    this.terminal.focus();
  }

  /** Remove content the user or the terminal took away, and say why. */
  private dropped(id: string, reason: RemovalReason): void {
    const entry = this.iframes.get(id);
    if (!entry) return;
    this.releaseFocus(entry);
    this.removeIframe(id, false);
    this.onRemoved?.(id, reason);
  }

  private bufferChanged(type: BufferType): void {
    for (const [id, entry] of [...this.iframes]) {
      if (entry.buffer === 'alternate' && type === 'normal') this.dropped(id, 'buffer');
      else entry.reposition();
    }
  }

  /** Content whose rectangle's top row is in the range, or with `overlap`, any row of which is (RFC 8.7). */
  private removeIframesInRange(startLine: number, endLine: number, overlap = false): void {
    for (const [id, entry] of [...this.iframes]) {
      const lines = this.rectLines(entry);
      if (!lines) continue;
      const [first, last] = lines;
      const from = overlap ? last : first;
      if (entry.buffer === this.terminal.buffer.active.type && from >= startLine && first <= endLine) {
        this.dropped(id, 'erased');
      }
    }
  }

  removeIframe(id: string, eraseTerminalLines = true): void {
    if (this.pending.delete(id)) return;
    const entry = this.iframes.get(id);
    if (!entry) return;
    // Delete first, so the CSI J below and the marker's onDispose do not remove it again.
    this.iframes.delete(id);
    if (eraseTerminalLines) {
      const markerRow = entry.marker.line - this.terminal.buffer.active.baseY;
      if (markerRow >= 0 && markerRow < this.terminal.rows) {
        this.terminal.write(`\x1b[${markerRow + 1};1H\x1b[J`);
      }
    }
    for (const d of entry.disposables) d.dispose();
    entry.marker.dispose();
    entry.end?.dispose();
    entry.tint?.bitmap.close();
    entry.tint = null;
    entry.wrapper.remove();
    this.coverChanged();
  }

  getWindowSize(): { widthPx: number; heightPx: number } {
    const screen = this.root.querySelector('.xterm-screen');
    const widthPx = screen ? screen.clientWidth : 0;
    const viewport = this.root.querySelector('.xterm-viewport');
    // The viewport spans the .xterm element's padding box; report only the text area.
    const xterm = this.root.querySelector<HTMLElement>('.xterm');
    const padding = xterm ? (parseFloat(xterm.style.paddingTop) || 0) + (parseFloat(xterm.style.paddingBottom) || 0) : 0;
    const heightPx = viewport ? Math.max(0, viewport.clientHeight - padding) : 0;
    return { widthPx, heightPx };
  }

  getRowHeight(): number {
    return (this.terminal && cellMetrics(this.terminal)?.height) || 17;
  }

  getVisibleIframesSorted(): Array<{ id: string; element: HTMLIFrameElement; line: number }> {
    const result: Array<{ id: string; element: HTMLIFrameElement; line: number }> = [];
    const viewportY = this.terminal.buffer.active.viewportY;
    const rowHeight = this.getRowHeight();
    const viewportHeight = this.terminal.rows * rowHeight;
    for (const [id, entry] of this.iframes) {
      if (entry.buffer !== this.terminal.buffer.active.type) continue;
      if (!entry.element) continue;
      const lines = this.rectLines(entry);
      if (!lines) continue;
      const top = (lines[0] - viewportY) * rowHeight;
      if ((lines[1] + 1 - viewportY) * rowHeight > 0 && top < viewportHeight) {
        result.push({ id, element: entry.element, line: lines[0] });
      }
    }
    result.sort((a, b) => a.line - b.line);
    return result;
  }

  /** Whether content's rectangle, live or a still, covers this absolute normal-buffer line; collapsing keeps it (RFC 8.1). */
  covers(line: number): boolean {
    for (const entry of this.iframes.values()) {
      if (entry.buffer !== 'normal') continue;
      const lines = this.rectLines(entry);
      if (lines && line >= lines[0] && line <= lines[1]) return true;
    }
    return false;
  }

  /** The buffer lines content's rectangle covers now, first and last; null before it is placed or once its anchor is gone. */
  private rectLines(entry: TrackedIframe): [number, number] | null {
    const r = this.resolveEntry(entry);
    return r ? r.lines : null;
  }

  /**
   * The absolute lines content covers in the buffer shown, first and last (RFC 3.8: where a live page is);
   * null before it is placed, once it is gone, and while the other buffer is shown. Maximized, it covers the screen.
   */
  linesOf(id: string): [number, number] | null {
    const entry = this.iframes.get(id);
    if (!entry || (entry.marker.isDisposed && !entry.anchorGone) || entry.buffer !== this.terminal.buffer.active.type) return null;
    if (entry.maximized) {
      const top = this.terminal.buffer.active.viewportY;
      return [top, top + this.terminal.rows - 1];
    }
    return this.rectLines(entry);
  }

  /**
   * Rows from content's last row to the bottom of the buffer it is on (RFC 3.8), even while the other
   * buffer is shown; null before it is placed or once it is gone.
   */
  rowsBack(id: string): number | null {
    const entry = this.iframes.get(id);
    if (!entry || (entry.marker.isDisposed && !entry.anchorGone)) return null;
    const buffer = entry.buffer === 'normal' ? this.terminal.buffer.normal : this.terminal.buffer.alternate;
    const lines = this.rectLines(entry);
    return lines ? Math.max(0, buffer.length - (lines[1] + 1)) : null;
  }

  /** Inserted, still waiting for its place in the stream. */
  isPending(id: string): boolean {
    return this.pending.has(id);
  }

  /**
   * The content's size in CSS pixels, kept while it is hidden; null before it
   * is placed. Content never shown (placed in a hidden tab) has no measured
   * width: the terminal's columns give it.
   */
  sizeOf(id: string): Size | null {
    const entry = this.iframes.get(id);
    if (!entry) return null;
    const r = this.resolveEntry(entry);
    const full = this.terminal.cols * (cellMetrics(this.terminal)?.width ?? 0);
    // Content as wide as the pane keeps the width it was last shown at (a hidden tab's pane may be resized since).
    const width = r && (r.width !== full || !entry.width) ? r.width : entry.width || full;
    return { width, height: r ? r.height : 0 };
  }

  /**
   * Ended l=f content becomes `picture` at its rows (spec 2.2); its frame is
   * removed from the document, which destroys it. False when the content is
   * gone, not placed yet, or already a still.
   */
  freezeTo(id: string, picture: HTMLElement, slice?: StillSlice | null): boolean {
    const entry = this.iframes.get(id);
    if (!entry || !entry.element) return false;
    picture.classList.add('termpaper-content-frame');
    this.releaseFocus(entry);
    entry.wrapper.replaceChild(picture, entry.element);
    entry.shield?.remove(); // a still takes no input: presses on it select text as before
    entry.shield = null;
    entry.element = null;
    entry.picture = picture;
    // The still no longer follows the output, the end row or the page's size (RFC 8.5): fixed where it lay, or at its slice.
    this.fixEntry(entry, slice ?? null);
    entry.end?.dispose();
    entry.end = null;
    entry.reposition();
    return true;
  }

  /**
   * What ended content's still holds (RFC 8.5): the part of its rectangle within the screen's rows (the buffer's last
   * rows); with none there, its rectangle's last screen of rows. `top` and `height` are CSS px within the rectangle,
   * which is the page's own layout when it is not scaled. null when the whole rectangle is kept: all of it is on the
   * screen, or the page is scaled, whose still keeps its whole picture. Undefined when the content is gone.
   */
  stillSlice(id: string): StillSlice | null | undefined {
    const entry = this.iframes.get(id);
    if (!entry) return undefined;
    const r = this.resolveEntry(entry);
    if (!r || !r.ok) return null;
    const p = r.page;
    if (p.x !== 0 || p.y !== 0 || p.sx !== 1 || p.sy !== 1) return null;
    const rowHeight = this.getRowHeight();
    const buffer = entry.buffer === 'normal' ? this.terminal.buffer.normal : this.terminal.buffer.alternate;
    const screenTop = Math.max(0, buffer.length - this.terminal.rows) * rowHeight;
    const screenBottom = screenTop + this.terminal.rows * rowHeight;
    let top = Math.max(r.top, screenTop);
    let bottom = Math.min(r.top + r.height, screenBottom);
    if (bottom <= top) {
      // Scrolled back: its last screen of rows (RFC 8.5, R4).
      bottom = r.top + r.height;
      top = Math.max(r.top, bottom - this.terminal.rows * rowHeight);
    }
    if (top <= r.top + 0.5 && bottom >= r.top + r.height - 0.5) return null;
    return { top: top - r.top, height: bottom - top, width: r.width };
  }

  /** Fix content where it lies now (or at a slice of it), anchored to the buffer line of its own top row (RFC 8.5). */
  private fixEntry(entry: TrackedIframe, slice: StillSlice | null): void {
    const r = this.resolveEntry(entry);
    const rowHeight = this.getRowHeight();
    const cellWidth = cellMetrics(this.terminal)?.width ?? 8;
    if (!r) {
      entry.fixed = { rows: reserved(entry.placement) || 1, offset: 0, col: 0, cols: null };
      return;
    }
    const top = r.top + (slice?.top ?? 0);
    const height = slice?.height ?? r.height;
    const line = Math.floor(top / rowHeight + 1e-9);
    const anchor = entry.anchorGone ? 0 : entry.marker.line;
    const fullWidth = r.left === 0 && Math.abs(r.width - this.terminal.cols * cellWidth) < 0.5;
    const fixed: Fixed = { rows: height / rowHeight, offset: top / rowHeight - anchor, col: r.left / cellWidth, cols: fullWidth ? null : r.width / cellWidth };
    // Anchored to its own top line where the buffer it is on is shown (a marker is made at the cursor's buffer).
    const active = this.terminal.buffer.active;
    if (entry.buffer === active.type && line !== anchor) {
      const marker = this.terminal.registerMarker(line - (active.baseY + active.cursorY));
      if (marker) {
        const old = entry.marker;
        entry.marker = marker;
        entry.anchorGone = false;
        fixed.offset = top / rowHeight - line;
        // Its own top line leaving the scrollback takes the still (RFC 8.7).
        entry.disposables.push(marker.onDispose(() => {
          if (entry.marker === marker) this.dropped(this.idOf(entry), 'trimmed');
        }));
        old.dispose();
      }
    }
    entry.fixed = fixed;
  }

  private idOf(entry: TrackedIframe): string {
    for (const [id, e] of this.iframes) if (e === entry) return id;
    return '';
  }

  /** A still's place (RFC 8.5), in rows and columns, to carry it to another window; null while live or gone. */
  stillPlace(id: string): { rows: number; col: number; cols: number | null } | null {
    const fixed = this.iframes.get(id)?.fixed;
    return fixed ? { rows: fixed.rows, col: fixed.col, cols: fixed.cols } : null;
  }

  /** A still's data: URL ('' for an empty box), or null while the content is live: to carry it to another window. */
  stillOf(id: string): string | null {
    const picture = this.iframes.get(id)?.picture;
    if (!picture) return null;
    return picture instanceof HTMLImageElement ? picture.src : '';
  }

  /**
   * Ended l=r content (spec 2.2): it goes now. At its place in the stream its
   * rows are erased, and `done` gets the normal-buffer lines it covered, to
   * mark for collapse; [] when it was never placed, was on the alternate
   * screen, or its lines have left the scrollback.
   */
  vacate(id: string, done: (lines: number[]) => void): void {
    if (this.pending.delete(id)) {
      done([]);
      return;
    }
    const entry = this.iframes.get(id);
    if (!entry) {
      done([]);
      return;
    }
    this.iframes.delete(id);
    this.releaseFocus(entry);
    for (const d of entry.disposables) d.dispose();
    entry.tint?.bitmap.close();
    entry.tint = null;
    entry.wrapper.remove();
    const { marker, buffer } = entry;
    // Only the rows it reserved are erased and marked (RFC 8.1, 8.3): content that reserved none lay over the
    // program's own text, which stays.
    const rows = entry.fixed ? Math.round(entry.fixed.rows) : reserved(entry.placement);
    if (entry.end) entry.end.dispose();
    this.terminal.write('', () => {
      const lines = buffer === 'normal' && !marker.isDisposed && marker.line >= 0
        ? Array.from({ length: rows }, (_, i) => marker.line + i)
        : [];
      marker.dispose();
      if (lines[0] !== undefined && rows > 0) this.terminal.eraseLines(lines[0], rows);
      done(lines);
    });
  }

  /** No page under the text has the keyboard now: the canvas takes the pointer again. */
  private underFocusGone(): void {
    const active = document.activeElement;
    const held = [...this.iframes.values()].some((e) => !e.placement.over && e.element && e.element === active);
    if (!held) this.root.querySelector('.xterm-screen')?.classList.remove('termpaper-under-focused');
  }

  /**
   * Content about to leave the document while it has the keyboard gives it
   * back to the terminal, as a canvas does when its page ends (RFC 9):
   * otherwise focus falls to the body and the shell hears nothing.
   */
  private releaseFocus(entry: TrackedIframe): void {
    if (!entry.placement.over) queueMicrotask(() => this.underFocusGone());
    const active = document.activeElement;
    if (entry.element) releaseFrameHold();
    if (active && entry.wrapper.contains(active)) this.terminal.focus();
  }

  /** Whether any row of the content is on screen (RFC 7.4: the newest such page takes the keys). */
  onScreen(id: string): boolean {
    const entry = this.iframes.get(id);
    return !!entry?.element && entry.wrapper.isConnected && entry.wrapper.style.display !== 'none';
  }

  /** Whether the client point (x, y) is over the content's live frame. */
  under(id: string, x: number, y: number): boolean {
    const entry = this.iframes.get(id);
    if (!entry?.element || entry.wrapper.style.display === 'none') return false;
    const r = entry.wrapper.getBoundingClientRect();
    if (!(x >= r.left && x < r.right && y >= r.top && y < r.bottom)) return false;
    // Over its page's image, not a gap `fit` leaves (RFC 7.4, 8.2).
    const p = entry.resolved?.page;
    if (!p) return true;
    const px = x - r.left - p.x;
    const py = y - r.top - p.y;
    return px >= 0 && py >= 0 && px < p.width * p.sx && py < p.height * p.sy;
  }

  /** A client point as the page's own CSS px, through its scale and placement (`a`, `j`). */
  private pagePoint(entry: TrackedIframe | undefined, frame: HTMLElement, x: number, y: number): { x: number; y: number } {
    const p = entry?.resolved?.page;
    if (!entry || !p || entry.maximized) {
      const rect = frame.getBoundingClientRect();
      return { x: x - rect.left, y: y - rect.top };
    }
    const r = entry.wrapper.getBoundingClientRect();
    return { x: (x - r.left - p.x) / p.sx, y: (y - r.top - p.y) / p.sy };
  }

  /** Mark the content as the pane's key page under first focus (RFC 7.4), or not. */
  outline(id: string, on: boolean): void {
    this.iframes.get(id)?.wrapper.classList.toggle('termpaper-key-page', on);
  }

  /** A wheel turn a page left (RFC 7.4): the terminal scrolls by it, as if the page were not there. */
  scrollWheel(dy: number, mode: number): void {
    const lines = mode === 1 ? dy : mode === 2 ? dy * this.terminal.rows : dy / this.getRowHeight();
    // Past the bottom or the top nothing scrolls: the turn is dropped, not kept for later.
    const view = this.terminal.buffer?.active;
    if (view && ((lines > 0 && view.viewportY >= view.baseY) || (lines < 0 && view.viewportY <= 0))) {
      this.wheelRest = 0;
      return;
    }
    this.wheelRest += lines;
    const whole = Math.trunc(this.wheelRest);
    this.wheelRest -= whole;
    if (whole) this.terminal.scrollLines(whole);
  }

  focusIframe(id: string): boolean {
    return this.giveKeyboard(id);
  }

  /**
   * Termpaper gives live content the keyboard (a press on it, Alt+Up, the maximize toggle): the only grant (RFC 11.3).
   * The user's press (`press`) holds it against the keyboard moving back by no act of the user's (frame-focus.ts).
   */
  private giveKeyboard(id: string, press = false): boolean {
    const entry = this.iframes.get(id);
    const element = entry?.element;
    if (!entry || !element) return false;
    expectFrameFocus(element, press ? () => { this.giveKeyboard(id); } : undefined);
    if (entry.shield) entry.shield.style.display = 'none';
    // Under the text, the canvas passes the pointer to the page while it has the keyboard (RFC 8.9: modal focus).
    if (!entry.placement.over) this.root.querySelector('.xterm-screen')?.classList.add('termpaper-under-focused');
    element.focus();
    element.contentWindow?.focus();
    return true;
  }

  /**
   * A transparent cover over a live frame. While the frame does not have the
   * keyboard, the page sees no pointer at all (so it cannot time a focus of
   * its own to a resting pointer), the wheel scrolls the terminal under it,
   * and a press here, in the terminal's own document, is what gives the page
   * the keyboard and then the click itself (`_click`, docs/protocol-implementation.md).
   */
  private makeShield(id: string, frame: HTMLIFrameElement, input?: ContentInput): HTMLElement {
    const shield = document.createElement('div');
    shield.dataset.termpaperShield = '';
    const at = (e: MouseEvent) => this.pagePoint(this.iframes.get(id), frame, e.clientX, e.clientY);
    // What a kind of event does here: Shift is always the terminal's own (a selection, the pane's menu).
    const mode = (kind: InputKind, e: MouseEvent): Mode => (e.shiftKey || !input ? 'today' : input.mode(kind));
    const pointer = (e: MouseEvent, type: string) => ({
      type, ...at(e), button: e.button, buttons: e.buttons, ...modifiers(e),
      pointerType: (e as Partial<PointerEvent>).pointerType || 'mouse',
    });
    /** The pointer of a press offered to the page (RFC 7.4): its release is the page's too. */
    let pressing: number | null = null;
    const grant = (point: { x: number; y: number }) => {
      if (!this.giveKeyboard(id, true)) return;
      frame.contentWindow?.postMessage({ name: '_click', data: point }, '*');
    };
    const press = (e: MouseEvent) => {
      if (e.button !== 0) return; // a right click is never offered (RFC 7.4): the terminal's, as over text, and with Shift the pane menu's
      const how = mode('b', e);
      // Not accepted under first focus: the terminal's, as if the page were not there (a selection).
      if (how === 'terminal') return;
      // Neither xterm (a selection) nor the pane sees it: it is the content's.
      e.stopPropagation();
      e.preventDefault();
      // Only the user's own press reaches the page or gives it the keyboard (RFC 11.3): never one a script made.
      if (e.type !== 'pointerdown' || !trustedInput(e)) return;
      const point = at(e);
      if (how === 'today') {
        grant(point);
        return;
      }
      // Offered (first focus, a pointer handler): claimed or left, it gives the page no keyboard, unless the page
      // answers 'focus' for this press of the user's. The press is the user's act on this pane: the pane's
      // terminal takes the keyboard, from another pane or from a page with modal focus, as a press on text does.
      this.terminal.focus();
      const pointerId = (e as Partial<PointerEvent>).pointerId ?? 1;
      pressing = pointerId;
      try {
        shield.setPointerCapture?.(pointerId);
      } catch {
        // A made-up event has no pointer to capture.
      }
      input!.offer('b', pointer(e, 'down'), (verdict) => {
        if (verdict.focus) {
          grant(point);
        } else if (!verdict.claimed && pressing === pointerId) {
          // A press the page leaves captures nothing: its release is not the page's either.
          pressing = null;
          try {
            shield.releasePointerCapture?.(pointerId);
          } catch {
            // Not captured.
          }
        }
      });
    };
    shield.addEventListener('pointerdown', press);
    shield.addEventListener('mousedown', press);
    const release = (e: MouseEvent, type: 'up' | 'cancel') => {
      if (pressing === null || ((e as Partial<PointerEvent>).pointerId ?? 1) !== pressing) return;
      e.stopPropagation();
      e.preventDefault();
      try {
        shield.releasePointerCapture?.(pressing);
      } catch {
        // Not captured.
      }
      pressing = null;
      input?.offer('b', pointer(e, type), () => {});
    };
    shield.addEventListener('pointerup', (e) => release(e, 'up'));
    shield.addEventListener('pointercancel', (e) => release(e, 'cancel'));
    // Moves, and the pointer coming and going, for a page with a pointer handler under first focus.
    const moved = (type: 'move' | 'enter' | 'leave') => (e: MouseEvent) => {
      if (mode('m', e) !== 'offer') return;
      // A button held that was not pressed here: a selection or a drag from elsewhere, the terminal's.
      if (type === 'move' && e.buttons && pressing === null) return;
      e.stopPropagation();
      input!.offer('m', pointer(e, type), () => {});
    };
    shield.addEventListener('pointermove', moved('move'));
    shield.addEventListener('pointerenter', moved('enter'));
    shield.addEventListener('pointerleave', moved('leave'));
    // The wheel: offered to a page with a wheel handler; one it leaves scrolls the terminal. Otherwise it goes
    // on to xterm, which scrolls, as before.
    const onWheel = (e: WheelEvent) => {
      if (mode('w', e) !== 'offer') return;
      // A wheel gesture belongs to where it began (RFC 7.4), both ways: the last turns of a wheel spun over text
      // (a free-spinning wheel goes on turning) are not offered to a page the pointer is then put on, and a
      // gesture begun here is offered here to its end, wherever the pointer drifts (the pane forwards its turns).
      if (wheelGesture(e).origin !== shield) return;
      e.preventDefault();
      e.stopPropagation();
      const event = { ...at(e), dx: e.deltaX, dy: e.deltaY, mode: e.deltaMode, ...modifiers(e) };
      // Left, this turn scrolls the terminal by its own amount (turns coalesced for the page each hear the verdict).
      const dy = e.deltaY;
      const deltaMode = e.deltaMode;
      input!.offer('w', event, (verdict) => {
        if (!verdict.claimed && !verdict.focus && verdict.route !== 'd') this.scrollWheel(dy, deltaMode);
      });
    };
    shield.addEventListener('wheel', onWheel, { passive: false });
    this.shieldWheels.set(shield, onWheel);
    // A file dropped on the content still reaches its page (RFC 7.5.2, @drop), without the keyboard.
    shield.addEventListener('dragover', (e) => e.preventDefault());
    shield.addEventListener('drop', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const files = e.dataTransfer?.files;
      if (files && files.length) frame.contentWindow?.postMessage({ name: '_drop', data: [...files] }, '*');
    });
    // The keyboard went elsewhere: cover the page again. Not when the window
    // only lost the focus (the frame is still the active element).
    frame.addEventListener('blur', () => {
      setTimeout(() => {
        if (document.activeElement !== frame && this.iframes.get(id)?.element === frame) {
          shield.style.display = '';
          this.underFocusGone();
        }
      }, 0);
    });
    return shield;
  }

  /**
   * While the page's sound icon is armed over it (spec 4.4), the icon's area,
   * in the frame's own pixels, lets a click through to the page, whose unlock
   * DIV is there; nothing else does. The click unlocks sound, never focus.
   */
  setShieldHole(id: string, hole: { left: number; top: number; width: number; height: number } | null): void {
    const shield = this.iframes.get(id)?.shield;
    if (!shield) return;
    if (!hole) {
      shield.style.clipPath = '';
      return;
    }
    const l = `${hole.left}px`, t = `${hole.top}px`, r = `${hole.left + hole.width}px`, b = `${hole.top + hole.height}px`;
    shield.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${l} ${t}, ${r} ${t}, ${r} ${b}, ${l} ${b}, ${l} ${t})`;
  }

  setFocusedIframe(id: string | null): void {
    for (const [entryId, entry] of this.iframes) {
      entry.wrapper.classList.toggle('termpaper-iframe-focused', entryId === id);
    }
  }

  findIframeIdByWindow(source: Window): string | null {
    for (const [id, entry] of this.iframes) if (entry.element?.contentWindow === source) return id;
    return null;
  }

  dispose(): void {
    this.pending.clear();
    for (const id of [...this.iframes.keys()]) this.removeIframe(id, false);
    for (const d of this.disposables) d.dispose();
    this.disposables = [];
  }
}
