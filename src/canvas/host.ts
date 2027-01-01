import type { Rect } from '../audio/speaker';
import type { Lifetime } from '../protocol/pane-protocol';
import type { CanvasRef } from './registry';
import { isReserved } from '../protocol/channel';
import { FROZEN_BYTES, LIVE_PAGES_PER_SCOPE, PAGE_LOAD_MS, PAGE_QUEUE_BYTES, PAGE_QUEUE_MESSAGES } from '../protocol/limits';
import { FrozenBudget, type FrozenHolder, frozenSeq, windowFrozen } from './frozen-budget';
import { type LivePage, PaneLivePages } from '../protocol/live-pages';
import { errorKind, LogThrottle } from '../log';
import { type Handlers, type InputConfig, MODAL, NO_HANDLERS, parseHandlers } from '../protocol/page-input';

type CanvasState = 'live' | 'frozen' | 'discarded';
/** Why a canvas froze (RFC 9.8). `limit` and `closed` are the terminal's own decisions. */
export type FreezeReason = 'released' | 'scope' | 'channel' | 'limit' | 'closed';

/** A canvas page as the host sees it: a hidden iframe (page.ts), or a test double. */
export interface PageHandle {
  readonly window: Window | null;
  /** What the compositor samples: a canvas holding the latest frame, null until the first. */
  readonly source: TexImageSource | null;
  /** `bytes`: the message's size as the program sent it, counted while the page has not loaded (RFC 3.8). */
  post(message: unknown, bytes?: number): void;
  /** Settles when the page has loaded; absent for a page that is loaded from the start (a test double). */
  readonly loaded?: Promise<void>;
  /** What the page holds until it loads, `_blob` left out; zero once loaded. Absent: it holds nothing. */
  readonly backlog?: { readonly messages: number; readonly bytes: number };
  /**
   * A `_frame` from the page; `data` is the frame's ImageBitmap. `shown` runs once it is in `source`: at
   * once for the first, at the next animation frame for a later one; never for one a newer frame replaced
   * before then, or one dropped (not a bitmap, the page destroyed).
   */
  frame(data: unknown, shown?: () => void): void;
  /** A still copy of the current frame, for freezing. */
  snapshot(): Promise<TexImageSource | null>;
  destroy(): void;
  /** The page's frame, for focus and arming; null for a page without one. */
  readonly element: HTMLElement | null;
  /** Give the page keyboard focus (RFC 9.11). `regrant`: the user's press holds the keyboard (frame-focus.ts). */
  focus(regrant?: () => void): void;
  /** Sound (spec 4.4): put the page's frame, and its unlock DIV, exactly under its 🔊 icon. */
  arm(icon: Rect): void;
  disarm(): void;
}

export type PageFactory = (html: string, width: number, height: number, layer: HTMLElement) => PageHandle;

export interface HostEvents {
  message(record: CanvasRecord, name: string, data: unknown): void;
  frozen(record: CanvasRecord, reason: FreezeReason): void;
  /** A live canvas drew a new frame. */
  frame(record: CanvasRecord): void;
  /** A replacement page changed the canvas size. */
  resized(record: CanvasRecord): void;
  /** A canvas changed state or source. */
  changed(): void;
  overBudget(): void;
  /** A live page could not send a frame (spec 4.3). */
  frameError?(record: CanvasRecord, error: unknown): void;
  /** A live page gave keyboard focus back (Escape, RFC 7.5.2). */
  focusRelease?(record: CanvasRecord): void;
  /** A replacement page took over a live canvas (RFC 9.2): record.page is the new one. */
  replaced?(record: CanvasRecord): void;
  /** The live page's input handlers changed (`_handlers`, RFC 7.4). */
  inputHandlers?(record: CanvasRecord): void;
  /** The live page answered an offered event (`_answer`, RFC 7.4). */
  inputAnswer?(record: CanvasRecord, data: unknown): void;
  /** A live canvas was discarded without freezing (the pane closing): it takes no more input. */
  discarded?(record: CanvasRecord): void;
  /** An l=r canvas ended (spec 2.1): it is removed without a still; its cells are the handler's to erase. */
  vanished?(record: CanvasRecord): void;
}

/** RFC 3.8: live canvases per pane, for a host with no pane ledger of its own (tests, the self-test). */
const LIVE_CANVASES = LIVE_PAGES_PER_SCOPE;
/**
 * How long a canvas frozen before its first frame waits for one. A program
 * that draws once and exits ends its scope before the page has loaded and
 * drawn; RFC 9.8 freezes a canvas showing its last frame, so wait for it.
 * @internal Exported for its tests.
 */
export const FIRST_FRAME_MS = 2000;
/**
 * Freezes that wait for a first frame: the program is done with the canvas
 * (its scope ended, it released it, or its channel ended), so the frame it
 * drew last is the one to keep. The terminal's own freezes (limit, closed) do
 * not wait: the program may still be running and making canvases, and a
 * waiting page would outlive the live limit.
 */
const WAITS_FOR_FIRST_FRAME = new Set<FreezeReason>(['scope', 'released', 'channel']);

/** The page message that delivers a blob (`_blob`, docs/protocol-implementation.md). */
const blobMessage = (name: string, blob: Blob, type: string) => ({ name: '_blob', data: { name, blob, type } });

/**
 * A host's limits. `pages`: the pane's live-page ledger, which canvases share
 * with line feed content (RFC 3.8); absent, the host keeps its own, of `live`
 * pages per scope and per pane, outside any window's total.
 */
export interface HostLimits {
  live?: number;
  frozenBytes?: number;
  /** The window's frozen images, shared with its other panes (this window's by default); null for none. */
  frozenWindow?: FrozenBudget | null;
  /** The pane's frozen images, shared with its line feed content (RFC 3.8); absent, canvases only count against frozenBytes. */
  frozenPane?: FrozenBudget;
  pages?: PaneLivePages;
  /** Texture definitions per pane (the handler's registry); MAX_TEXTURES by default. */
  textures?: number;
}

/** The scope of a canvas made without one (a host used on its own). */
const NO_SCOPE = {};

export class CanvasRecord implements CanvasRef {
  /** Order of making across the window's panes: the oldest frozen image goes first (frozen-budget.ts). */
  readonly seq = frozenSeq();
  frame = 0;
  state: CanvasState = 'live';
  /** What happens when the canvas ends (RFC 9.8): f freezes, r removes. Set by its cv. */
  lifetime: Lifetime = 'f';
  /** What its program declared for its input (fo, ac, rf; RFC 7.4). Set by its cv. */
  input: InputConfig = MODAL;
  /** The live page; kept while freezing until its still is ready. */
  page: PageHandle | null;
  /** A replacement page, until its first frame (RFC 9.2). */
  next: { page: PageHandle; width: number; height: number } | null = null;
  still: TexImageSource | null = null;
  /** The canvas's current blobs by name (RFC 9.9), given again to a replacement page. */
  readonly blobs = new Map<string, { blob: Blob; type: string }>();

  constructor(readonly id: number, public width: number, public height: number, page: PageHandle) {
    this.page = page;
  }

  get source(): TexImageSource | null {
    if (this.state === 'discarded') return null;
    return this.still ?? this.page?.source ?? null;
  }

  get bytes(): number {
    return this.width * this.height * 4;
  }
}

/** One pane's canvases (spec 4): pages, frames, freezing and limits. */
export class CanvasHost implements FrozenHolder {
  /** Failures a program's content causes, each kind logged once a minute (src/log.ts LogThrottle). */
  private readonly failures = new LogThrottle(60000);
  private readonly records = new Set<CanvasRecord>();
  private nextId = 1;
  /** Canvases frozen before their first frame, until it arrives: ends the wait. */
  private readonly awaitingFirst = new Map<CanvasRecord, () => void>();
  private readonly onMessage = (event: MessageEvent) => this.message(event);
  /** Each canvas's entry in the live-page ledger, while its page runs. */
  private readonly livePages = new Map<CanvasRecord, LivePage>();
  readonly pages: PaneLivePages;
  private readonly frozenLimit: number;
  private readonly frozenWindow: FrozenBudget | null;
  private readonly frozenPane: FrozenBudget | undefined;
  /** What runs when a live canvas ends: its load timer cleared, waits for room ended. */
  private readonly onEnd = new Map<CanvasRecord, (() => void)[]>();
  /** The input handlers each page has registered (`_handlers`), a replacement page's too before it takes over. */
  private readonly handlers = new WeakMap<PageHandle, Handlers>();

  constructor(
    private readonly factory: PageFactory,
    private readonly layer: HTMLElement,
    private readonly events: HostEvents,
    limits: HostLimits = {},
  ) {
    const live = limits.live ?? LIVE_CANVASES;
    this.pages = limits.pages ?? new PaneLivePages({ window: null, perScope: live, perPane: live });
    this.frozenLimit = limits.frozenBytes ?? FROZEN_BYTES;
    this.frozenWindow = limits.frozenWindow === undefined ? windowFrozen : limits.frozenWindow;
    this.frozenPane = limits.frozenPane;
    window.addEventListener('message', this.onMessage);
  }

  /**
   * A new live canvas of `scope`. Past a live-page limit the lowest-priority
   * page ends (RFC 3.8): a page still waiting for a first frame counts, and
   * goes first.
   */
  create(html: string, width: number, height: number, lifetime: Lifetime = 'f', scope: object = NO_SCOPE): CanvasRecord {
    const record = new CanvasRecord(this.nextId++, width, height, this.factory(html, width, height, this.layer));
    record.lifetime = lifetime;
    this.records.add(record);
    const page: LivePage = {
      scope,
      end: () => (record.state === 'live' ? this.freeze(record, 'limit') : this.giveUp(record)),
      get ending() { return record.state !== 'live'; },
    };
    this.livePages.set(record, page);
    this.watchLoad(record);
    this.pages.add(page);
    this.events.changed();
    return record;
  }

  /** A page not loaded PAGE_LOAD_MS after its cv ends, and what it held goes with it (RFC 3.8). */
  private watchLoad(record: CanvasRecord): void {
    const page = record.page;
    if (!page?.loaded) return;
    let loaded = false;
    const timer = setTimeout(() => {
      if (!loaded && record.state === 'live' && record.page === page) this.freeze(record, 'limit');
    }, PAGE_LOAD_MS);
    page.loaded.then(() => {
      loaded = true;
      clearTimeout(timer);
    }).catch((err) => this.failures.warn(`load ${errorKind(err)}`, 'canvas', 'a page did not load:', errorKind(err)));
    this.whenEnded(record, () => clearTimeout(timer));
  }

  private whenEnded(record: CanvasRecord, fn: () => void): void {
    const list = this.onEnd.get(record);
    if (list) list.push(fn);
    else this.onEnd.set(record, [fn]);
  }

  /** The canvas is no longer live. */
  private ended(record: CanvasRecord): void {
    const list = this.onEnd.get(record);
    this.onEnd.delete(record);
    for (const fn of list ?? []) fn();
  }

  /** The canvas's entry in the live-page ledger, while its page runs (or waits for its first frame). */
  livePage(record: CanvasRecord): LivePage | undefined {
    return this.livePages.get(record);
  }

  /** cv on an existing id: the new page takes over at its first frame (RFC 9.2). */
  replace(record: CanvasRecord, html: string, width?: number, height?: number): void {
    if (record.state !== 'live') return;
    record.next?.page.destroy();
    const w = width ?? record.width;
    const h = height ?? record.height;
    record.next = { page: this.factory(html, w, h, this.layer), width: w, height: h };
    // The new page draws its first frame from the canvas's blobs: give them to it now (review focus 5).
    for (const [name, { blob, type }] of record.blobs) record.next.page.post(blobMessage(name, blob, type));
  }

  /** `bytes`: the size the program sent, counted while the page has not loaded. */
  post(record: CanvasRecord, message: unknown, bytes?: number): void {
    if (record.state === 'live') record.page?.post(message, bytes);
  }

  /**
   * Null while the canvas's page can take more. A page that has not loaded
   * holds what it is sent; past PAGE_QUEUE_MESSAGES or PAGE_QUEUE_BYTES (blobs
   * never counted), what settles when it has loaded or the canvas has ended.
   * The pane reads no more output until then (RFC 3.8).
   */
  room(record: CanvasRecord): Promise<void> | null {
    const page = record.page;
    if (record.state !== 'live' || !page?.loaded || !page.backlog) return null;
    if (page.backlog.messages < PAGE_QUEUE_MESSAGES && page.backlog.bytes < PAGE_QUEUE_BYTES) return null;
    return Promise.race([page.loaded, new Promise<void>((resolve) => this.whenEnded(record, resolve))]);
  }

  /** bl (RFC 9.9): the page receives the blob as a Blob under `name`, replacing any earlier one. */
  deliverBlob(record: CanvasRecord, name: string, blob: Blob, type: string): void {
    if (record.state !== 'live') return;
    record.blobs.set(name, { blob, type });
    const message = blobMessage(name, blob, type);
    record.page?.post(message);
    record.next?.page.post(message);
  }

  /** Give a live page keyboard focus; its frame, or null when there is none. */
  focus(record: CanvasRecord, regrant?: () => void): HTMLElement | null {
    if (record.state !== 'live' || !record.page) return null;
    record.page.focus(regrant);
    return record.page.element;
  }

  /** The input handlers the canvas's live page has registered (RFC 7.4). */
  handlersOf(record: CanvasRecord): Handlers {
    return (record.state === 'live' && record.page && this.handlers.get(record.page)) || NO_HANDLERS;
  }

  /** The pane's canvases, for counting (renderer-health.ts). */
  get canvases(): Iterable<CanvasRecord> {
    return this.records;
  }

  /** The live canvas whose page posted from `source`, if any. */
  recordFor(source: MessageEventSource): CanvasRecord | undefined {
    for (const record of this.records) if (record.state === 'live' && record.page?.window === source) return record;
    return undefined;
  }

  /** The live canvases, oldest first. */
  liveRecords(): CanvasRecord[] {
    return [...this.records].filter((r) => r.state === 'live');
  }

  freeze(record: CanvasRecord, reason: FreezeReason): void {
    if (record.state !== 'live') return;
    if (record.lifetime === 'r') {
      this.vanish(record, reason);
      return;
    }
    // First, so a page waiting for a blob stops waiting (spec 4.1).
    record.page?.post({ name: '_frozen' });
    record.state = 'frozen';
    this.ended(record);
    record.blobs.clear();
    record.next?.page.destroy();
    record.next = null;
    const page = record.page;
    this.events.frozen(record, reason);
    this.events.changed();
    if (page && record.frame === 0 && !WAITS_FOR_FIRST_FRAME.has(reason)) {
      this.giveUp(record);
      return;
    }
    const ready = page && record.frame === 0 ? this.firstFrame(record) : Promise.resolve();
    // A page waiting for its first frame still runs, and still counts against the live limits.
    if (!this.awaitingFirst.has(record)) this.leave(record);
    ready.then(() => {
      if (record.state !== 'frozen' || !page || record.frame === 0) return null;
      return page.snapshot();
    }).then((still) => {
      if (record.state !== 'frozen') return;
      record.still = still;
      page?.destroy();
      record.page = null;
      this.events.changed();
      if (this.frozenBytes() > this.frozenLimit) this.events.overBudget();
      for (const budget of [this.frozenPane, this.frozenWindow]) {
        budget?.join(this);
        budget?.enforce();
      }
    }).catch((err) => this.failures.warn(`still ${errorKind(err)}`, 'canvas', 'a frozen page kept no still:', errorKind(err)));
  }

  discard(record: CanvasRecord): void {
    if (record.state === 'discarded') return;
    const live = record.state === 'live';
    record.state = 'discarded';
    this.ended(record);
    this.awaitingFirst.get(record)?.();
    const still = record.still;
    if (typeof ImageBitmap !== 'undefined' && still instanceof ImageBitmap) still.close();
    // A zero-sized canvas frees its backing store now, not at garbage collection.
    else if (typeof HTMLCanvasElement !== 'undefined' && still instanceof HTMLCanvasElement) still.width = still.height = 0;
    record.still = null;
    // Told first, while the page still exists: its focus and capture end before the frame goes.
    if (live) this.events.discarded?.(record);
    record.page?.destroy();
    record.page = null;
    record.next?.page.destroy();
    record.next = null;
    this.records.delete(record);
    this.leave(record);
    this.events.changed();
  }

  /** The canvas's page no longer runs: out of the live-page ledger. */
  private leave(record: CanvasRecord): void {
    const page = this.livePages.get(record);
    if (!page) return;
    this.livePages.delete(record);
    this.pages.remove(page);
  }

  /** An l=r canvas ends (spec 2.1): told as a freeze (input, blobs, e), then removed; discard sees it is no longer live. */
  private vanish(record: CanvasRecord, reason: FreezeReason): void {
    record.page?.post({ name: '_frozen' });
    record.state = 'frozen';
    this.ended(record);
    record.blobs.clear();
    this.events.frozen(record, reason);
    this.events.vanished?.(record);
    this.discard(record);
  }

  frozenBytes(): number {
    let total = 0;
    for (const r of this.records) if (r.state === 'frozen') total += r.bytes;
    return total;
  }

  /** A frozen budget is passed: drop what no texture uses (the handler's collect). */
  collectUnused(): void {
    this.events.overBudget();
  }

  /** The oldest frozen canvas, for a frozen budget to discard. */
  oldestFrozen(): { seq: number; discard(): void } | undefined {
    for (const r of this.records) if (r.state === 'frozen') return { seq: r.seq, discard: () => this.discard(r) };
    return undefined;
  }

  /** Past the budget: discard frozen canvases no texture uses, then the oldest frozen ones (spec 4.4). */
  enforceBudget(inUse: ReadonlySet<CanvasRecord>): void {
    for (const r of [...this.records]) if (r.state === 'frozen' && !inUse.has(r)) this.discard(r);
    for (const r of [...this.records]) {
      if (this.frozenBytes() <= this.frozenLimit) break;
      if (r.state === 'frozen') this.discard(r);
    }
  }

  dispose(): void {
    window.removeEventListener('message', this.onMessage);
    for (const r of [...this.records]) this.discard(r);
    this.frozenWindow?.leave(this);
    this.frozenPane?.leave(this);
  }

  private message(event: MessageEvent): void {
    const data = event.data as { type?: unknown; name?: unknown; data?: unknown } | null;
    if (!data || data.type !== 'termpaper' || typeof data.name !== 'string') return;
    for (const record of this.records) {
      if (record.state !== 'live') {
        if (!record.page || event.source !== record.page.window) continue;
        // A canvas frozen before its first frame takes that frame and nothing
        // else: its scope has ended. Any other frame is closed, not left to
        // garbage collection.
        if (data.name !== '_frame') return;
        const end = this.awaitingFirst.get(record);
        if (end) {
          record.page.frame(data.data);
          record.frame++;
          end();
        } else {
          closeFrame(data.data);
        }
        return;
      }
      if (record.next && event.source === record.next.page.window) {
        // A replacement that cannot send a frame never takes over: say why (spec 4.3).
        if (data.name === '_frame') this.swap(record, data.data);
        else if (data.name === '_frame_error') this.events.frameError?.(record, data.data);
        else if (data.name === '_handlers') this.handlers.set(record.next.page, parseHandlers(data.data));
        return;
      }
      if (!record.page || event.source !== record.page.window) continue;
      if (data.name === '_frame') {
        // Counted once copied, not at the message: the renderer uploads a texture when its frame count
        // moves, and counted before the copy, a render between the two took the old picture for the new.
        record.page.frame(data.data, () => {
          record.frame++;
          this.events.frame(record);
        });
      } else if (data.name === '_frame_error') {
        this.events.frameError?.(record, data.data);
      } else if (data.name === '_focus_release') {
        this.events.focusRelease?.(record);
      } else if (data.name === '_handlers') {
        this.handlers.set(record.page, parseHandlers(data.data));
        this.events.inputHandlers?.(record);
      } else if (data.name === '_answer') {
        this.events.inputAnswer?.(record, data.data);
      } else if (!isReserved(data.name)) {
        this.events.message(record, data.name, data.data);
      }
      return;
    }
  }

  /** A frozen canvas with no frame to keep: no still, its page destroyed now. */
  private giveUp(record: CanvasRecord): void {
    this.awaitingFirst.get(record)?.();
    this.leave(record);
    record.page?.destroy();
    record.page = null;
    record.still = null;
    this.events.changed();
  }

  /** Resolves at the record's first frame, after FIRST_FRAME_MS, or when it is discarded. */
  private firstFrame(record: CanvasRecord): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => end(), FIRST_FRAME_MS);
      const end = () => {
        clearTimeout(timer);
        this.awaitingFirst.delete(record);
        this.leave(record);
        resolve();
      };
      this.awaitingFirst.set(record, end);
    });
  }

  private swap(record: CanvasRecord, data: unknown): void {
    const next = record.next!;
    record.next = null;
    const old = record.page;
    record.page = next.page;
    next.page.frame(data);
    const resized = record.width !== next.width || record.height !== next.height;
    record.width = next.width;
    record.height = next.height;
    record.frame++;
    if (resized) this.events.resized(record);
    // Before the old page goes: a keyboard it had moves to the new one first.
    this.events.replaced?.(record);
    old?.destroy();
    this.events.frame(record);
    this.events.changed();
  }
}

function closeFrame(data: unknown): void {
  if (typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap) data.close();
}
