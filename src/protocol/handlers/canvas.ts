import { BLOB_ID, BLOB_NAME, blobHash } from '../../canvas/blob-cache';
import { CanvasHost, CanvasRecord, FreezeReason, HostLimits, PageFactory } from '../../canvas/host';
import { parseOffset, parseTexture } from '../../canvas/keys';
import { TextureKeys, TextureRegistry } from '../../canvas/registry';
import type { DrawPen } from '../../canvas/types';
import { onPromptMark } from '../../collapse';
import { DecodedMessage, Handler, HandlerContext, parseLifetime, scopeK } from '../pane-protocol';
import { fromProgram, isReserved, sendError, TERMINAL_EVENTS } from '../channel';
import { DRAW_RECT_ROWS, MAX_CANVAS_SIZE } from '../limits';
import type { LivePage } from '../live-pages';
import { EndReason, Scope } from '../scopes';
import { decimal, encodeBase64Utf8, text } from '../wire';
import { errorKind, LogThrottle } from '../../log';
import { inputConfigScript, parseInputConfig } from '../page-input';

/** What the handler needs of the patched terminal (src/canvas/xterm-patch.d.ts). */
interface CanvasTerminal {
  readonly rows: number;
  readonly cols: number;
  write(data: string, callback?: () => void): void;
  setDrawPen(pen: DrawPen | null): void;
  drawRect(rows: number, cols: number): void;
  boundHandles(): Set<number>;
  /** Each handle bound in lines [start, end) of the buffer shown, and the last line holding it (vendor patch 18). */
  boundLines?(start?: number, end?: number): Map<number, number>;
  /** Each handle's rows back from the bottom of the buffer holding it: the normal one, and the alternate one while shown (patch 18). */
  boundRowsBack?(): Map<number, number>;
  /** Blank every cell bound to `handles`; the normal-buffer lines changed (vendor patch 16). */
  eraseBound(handles: ReadonlySet<number>): number[];
  readonly parser: { registerOscHandler(ident: number, callback: (data: string) => boolean): { dispose(): void } };
}

/**
 * How often frozen stills no cell shows are looked for, while a pane holds any (`collectLater`).
 * @internal Exported for its tests.
 */
export const COLLECT_EVERY_MS = 60_000;

/** Tells the renderer to redraw (TextureProvider), and the pane's input router what changed. */
export interface CanvasNotify {
  frame(): void;
  changed(): void;
  /** A canvas froze: it takes no more input (RFC 9.11). */
  frozen?(record: CanvasRecord): void;
  /** A page gave keyboard focus back. */
  focusRelease?(record: CanvasRecord): void;
  /** A replacement page took over a live canvas (RFC 9.2). */
  replaced?(record: CanvasRecord): void;
  /** An l=r canvas's cells were erased on these normal-buffer lines: mark them for collapse (spec 3.1). */
  vacated?(lines: readonly number[]): void;
  /** A new live canvas, `v` of `scope`: it joins the pane's input (RFC 7.4). */
  made?(record: CanvasRecord, scope: Scope, v: number): void;
  /** Its live page's input handlers changed, or it answered an offered event (RFC 7.4). */
  inputHandlers?(record: CanvasRecord): void;
  inputAnswer?(record: CanvasRecord, data: unknown): void;
}

interface Owner {
  scope: Scope;
  v: number;
}

/** Freezes the terminal decides on, which it reports to the program with e (RFC 7.3). */
const TERMINAL_FREEZES = new Set<FreezeReason>(['limit', 'closed']);
/** Distinct frame errors relayed per canvas at most. */
const MAX_FRAME_ERRORS = 16;

/** Canvas address mode (RFC 9): canvases, textures, draw runs. */
export class CanvasHandler implements Handler {
  /** Failures a program's content causes, each kind logged once a minute (src/log.ts LogThrottle). */
  private readonly failures = new LogThrottle(60000);
  readonly commands = ['cv', 'td', 'd', 'dr', 'cx', 'tx', 'bl', 'x:v', 'e:v'] as const;
  readonly registry: TextureRegistry<CanvasRecord>;
  readonly host: CanvasHost;
  private readonly scopeIds = new WeakMap<Scope, number>();
  private nextScope = 1;
  private readonly canvases = new Map<number, Map<number, CanvasRecord>>();
  /** Each canvas's program and number; weak, so a canvas gone from the host is not kept for it. */
  private readonly owners = new WeakMap<CanvasRecord, Owner>();
  private penScope: Scope | null = null;
  /** The pen of the run in progress, as last set at its place in the stream. */
  private pen: DrawPen | null = null;
  private readonly promptMarks: { dispose(): void }[];
  /** Blobs are verified one after another, so they reach pages in the order they were sent. */
  private blobQueue: Promise<void> = Promise.resolve();
  /** Distinct frame errors already reported, per canvas (spec 4.3). */
  private readonly frameErrors = new WeakMap<CanvasRecord, Set<string>>();
  private readonly owned: { dispose(): void }[] = [];
  /** The next look for frozen stills no cell shows (COLLECT_EVERY_MS), while there are any. */
  private collecting: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly terminal: CanvasTerminal,
    private readonly ctx: HandlerContext,
    factory: PageFactory,
    private readonly layer: HTMLElement,
    private readonly notify: CanvasNotify = { frame() {}, changed() {} },
    limits: HostLimits = {},
  ) {
    this.registry = new TextureRegistry<CanvasRecord>(limits.textures);
    this.host = new CanvasHost(factory, layer, {
      message: (record, name, data) => this.pageMessage(record, name, data),
      frozen: (record, reason) => {
        this.frozen(record, reason);
        this.notify.frozen?.(record);
      },
      frameError: (record, error) => this.frameError(record, error),
      focusRelease: (record) => this.notify.focusRelease?.(record),
      inputHandlers: (record) => this.notify.inputHandlers?.(record),
      inputAnswer: (record, data) => this.notify.inputAnswer?.(record, data),
      replaced: (record) => this.notify.replaced?.(record),
      // Discarded while live: like a freeze, it takes no more input, and its blobs may go.
      discarded: (record) => {
        this.ctx.blobs.release(record);
        this.notify.frozen?.(record);
      },
      vanished: (record) => this.vanished(record),
      frame: () => this.notify.frame(),
      resized: (record) => this.registry.clip(record),
      changed: () => this.notify.changed(),
      overBudget: () => this.collect(),
    }, { ...limits, pages: limits.pages ?? ctx.pages, frozenPane: limits.frozenPane ?? ctx.frozen });
    // Where the canvases' cells are, to rank their pages (RFC 3.8).
    this.own(this.host.pages.addPlaces({
      within: (from, to) => this.pagesAt(terminal.boundLines?.(from, to)),
      rowsBack: () => {
        const back = new Map<LivePage, number>();
        for (const [handle, rows] of terminal.boundRowsBack?.() ?? []) {
          const page = this.pageOf(handle);
          if (page && rows < (back.get(page) ?? Infinity)) back.set(page, rows);
        }
        return back;
      },
    }));
    this.registry.onChange(() => this.notify.changed());
    // RFC 9.4: a shell prompt mark ends any run, so a program that died in the middle of one
    // never binds the prompt. Returning false lets the pane's own handlers see the mark too.
    this.promptMarks = [onPromptMark(terminal.parser, () => this.promptMark())];
  }

  /** Scopes are told apart by object: a reopened key is a new scope. */
  scopeId(scope: Scope): number {
    let id = this.scopeIds.get(scope);
    if (id === undefined) {
      id = this.nextScope++;
      this.scopeIds.set(scope, id);
    }
    return id;
  }

  canvas(scope: Scope, v: number): CanvasRecord | undefined {
    return this.canvases.get(this.scopeId(scope))?.get(v);
  }

  handle(msg: DecodedMessage, scope: Scope): Promise<void> | void {
    const id = this.scopeId(scope);
    switch (msg.cmd) {
      case 'cv': return this.define(msg, scope, id);
      case 'td': return this.texture(msg, scope, id);
      case 'd': return this.draw(msg, scope, id);
      case 'dr': return this.rect(msg, id);
      case 'cx': return this.releaseCanvases(msg, id);
      case 'tx': return this.releaseTextures(msg, id);
      case 'bl': return this.blob(msg, scope);
      case 'x': return this.transmit(msg, scope);
      case 'e': return this.channelEnded(msg, scope);
    }
  }

  scopeEnded(scope: Scope, _reason: EndReason): void {
    const id = this.scopeId(scope);
    for (const record of this.canvases.get(id)?.values() ?? []) this.host.freeze(record, 'scope');
    this.canvases.delete(id);
    this.registry.releaseScope(id);
    this.atStream(() => {
      if (this.penScope === scope) this.setPen(null, null);
    });
  }

  /** A shell prompt mark (RFC 9.4). Called by xterm while parsing, at the mark's place in the stream. */
  promptMark(): void {
    this.setPen(null, null);
  }

  /**
   * Frozen stills no cell shows any more (their rows scrolled out of the scrollback, or cleared) are dropped
   * a while after a canvas freezes, and again every COLLECT_EVERY_MS while any is held, not only when the
   * frozen budget is reached: held until then, a day of programs kept up to the budget of stills a pane and a
   * window (256 and 512 MB), in the GPU process too (the soak of 2026-11-12: window 3's canvases 30 to 77 MB
   * in 12 minutes, the GPU process +340 MB/h, with no page running).
   */
  private collectLater(): void {
    if (this.collecting !== null) return;
    this.collecting = setTimeout(() => {
      this.collecting = null;
      this.collect();
      if ([...this.host.canvases].some((r) => r.state === 'frozen')) this.collectLater();
    }, COLLECT_EVERY_MS);
  }

  /** The frozen-image budget: drop what no cell shows (spec 2.5, 4.4). */
  collect(): void {
    // Both buffers, scrollback included, so the alternate screen cannot hide a cell's texture.
    const inUse = this.terminal.boundHandles();
    this.registry.sweep(inUse);
    this.host.enforceBudget(this.registry.canvasesInUse());
  }

  /** Dispose `d` with the handler, and so with the pane. */
  own(d: { dispose(): void }): void {
    this.owned.push(d);
  }

  dispose(): void {
    if (this.collecting !== null) clearTimeout(this.collecting);
    this.collecting = null;
    for (const d of this.owned.splice(0)) d.dispose();
    for (const mark of this.promptMarks) mark.dispose();
    this.host.dispose();
    this.layer.remove();
  }

  /** The live pages whose canvases `lines` (handle → line) draw. */
  private pagesAt(lines: Map<number, number> | undefined): Set<LivePage> {
    const pages = new Set<LivePage>();
    for (const handle of lines?.keys() ?? []) {
      const page = this.pageOf(handle);
      if (page) pages.add(page);
    }
    return pages;
  }

  private pageOf(handle: number): LivePage | undefined {
    const canvas = this.registry.get(handle)?.canvas;
    return canvas && this.host.livePage(canvas);
  }

  /** Run `fn` at this message's place in the stream. */
  private atStream(fn: () => void): void {
    this.terminal.write('', fn);
  }

  private setPen(pen: DrawPen | null, scope: Scope | null): void {
    this.terminal.setDrawPen(pen);
    this.pen = pen;
    this.penScope = pen ? scope : null;
  }

  private define(msg: DecodedMessage, scope: Scope, id: number): void {
    const v = decimal(msg.keys.get('v'), 0, 65535);
    const w = msg.keys.has('w') ? decimal(msg.keys.get('w'), 1, MAX_CANVAS_SIZE) : undefined;
    const h = msg.keys.has('h') ? decimal(msg.keys.get('h'), 1, MAX_CANVAS_SIZE) : undefined;
    if (v === undefined || msg.data === null) return;
    if ((msg.keys.has('w') && w === undefined) || (msg.keys.has('h') && h === undefined)) return;
    const lifetime = parseLifetime(msg.keys.get('l'));
    // What the program declared for the page's input, told to the page before its own scripts (RFC 7.4).
    const input = parseInputConfig(msg.keys, scope.handshake);
    const html = inputConfigScript(input) + new TextDecoder().decode(msg.data);
    const existing = this.canvases.get(id)?.get(v);
    if (existing?.state === 'live') {
      this.host.replace(existing, html, w, h);
      existing.lifetime = lifetime; // each cv states it (RFC 9.2)
      existing.input = input; // and its input (RFC 7.4)
      return;
    }
    const width = w ?? existing?.width;
    const height = h ?? existing?.height;
    if (width === undefined || height === undefined) return;
    const record = this.host.create(html, width, height, lifetime, scope);
    record.input = input;
    if (!this.canvases.has(id)) this.canvases.set(id, new Map());
    this.canvases.get(id)!.set(v, record);
    this.owners.set(record, { scope, v });
    this.notify.made?.(record, scope, v);
  }

  private texture(msg: DecodedMessage, scope: Scope, id: number): void {
    const parsed = parseTexture(msg.keys);
    if (!parsed) return;
    const keys: TextureKeys<CanvasRecord> = { ...parsed.keys };
    if (parsed.v !== undefined) {
      const canvas = this.canvases.get(id)?.get(parsed.v);
      if (!canvas) return;
      keys.canvas = canvas;
    }
    // Past the pane's texture limit the td is refused, and a handshake program told (RFC 3.8).
    if (this.registry.define(id, parsed.t, keys) === 'full') {
      this.ctx.send('le', [['k', scopeK(scope)], ['c', 'td'], ['t', String(parsed.t)]], null, scope);
    }
  }

  private draw(msg: DecodedMessage, scope: Scope, id: number): void {
    if (!msg.keys.has('t')) {
      this.atStream(() => {
        if (this.penScope === scope) this.setPen(null, null);
      });
      return;
    }
    // RFC 4: a malformed message is ignored as a whole, so the run goes on.
    const t = decimal(msg.keys.get('t'), 0, 65535);
    if (t === undefined) return;
    let pen: DrawPen | undefined;
    if (msg.keys.has('u')) {
      const u = decimal(msg.keys.get('u'), 0, 0x10ffff);
      const n = msg.keys.has('n') ? decimal(msg.keys.get('n'), 1, 65535) : undefined;
      if (u === undefined || (msg.keys.has('n') && n === undefined)) return;
      pen = this.registry.glyphPen(id, t, u, n);
    } else {
      const offset = msg.keys.has('o') ? parseOffset(msg.keys.get('o')) : [0, 0];
      if (!offset) return;
      pen = this.registry.pen(id, t, offset as [number, number]);
    }
    // An undefined t sets no pen and ends any run in progress (RFC 9.4).
    this.atStream(() => this.setPen(pen ?? null, scope));
  }

  private rect(msg: DecodedMessage, id: number): void {
    const t = decimal(msg.keys.get('t'), 0, 65535);
    const offset = msg.keys.has('o') ? parseOffset(msg.keys.get('o')) : [0, 0];
    const def = t === undefined ? undefined : this.registry.lookup(id, t);
    // RFC 9.5: a dr whose t is undefined is ignored; there is no size to draw.
    if (!def || !offset) return;
    const { rows, cols } = def;
    // Too big to draw at once: ignored as a whole, like a malformed message (RFC 9.5).
    if (rows > Math.max(this.terminal.rows, DRAW_RECT_ROWS) || cols > this.terminal.cols) return;
    const pen = this.registry.pen(id, def.id, offset as [number, number])!;
    this.atStream(() => {
      this.terminal.setDrawPen(pen);
      this.terminal.drawRect(rows, cols);
      this.setPen(null, null);
    });
  }

  private range(msg: DecodedMessage, key: string): [number, number] | undefined {
    const first = decimal(msg.keys.get(key), 0, 65535);
    const n = msg.keys.has('n') ? decimal(msg.keys.get('n'), 1, 65536) : 1;
    return first === undefined || n === undefined ? undefined : [first, n];
  }

  private releaseCanvases(msg: DecodedMessage, id: number): void {
    const range = this.range(msg, 'v');
    const map = this.canvases.get(id);
    if (!range || !map) return;
    for (let v = range[0]; v < range[0] + range[1]; v++) {
      const record = map.get(v);
      if (!record) continue;
      map.delete(v);
      this.host.freeze(record, 'released');
    }
  }

  private releaseTextures(msg: DecodedMessage, id: number): void {
    const range = this.range(msg, 't');
    if (range) this.registry.release(id, range[0], range[1]);
  }

  /** Resolves when every blob received so far has been verified and delivered. */
  blobsIdle(): Promise<void> {
    return this.blobQueue;
  }

  /**
   * bl (RFC 9.9): with data, verified against h; by reference, from the scope's cache. The stream waits while the blob is checked and stored (RFC 3.8), so a program sending `bl;z` that
   * inflates fast cannot queue blob after blob to hash: one is in hand at a time. Its decoded bytes keep
   * room in the blob budget until it is stored or dropped; with no room, it is refused with le.
   */
  private blob(msg: DecodedMessage, scope: Scope): Promise<void> | void {
    if (!scope.handshake) return;
    const v = decimal(msg.keys.get('v'), 0, 65535);
    const name = text(msg.keys.get('n'));
    const hash = text(msg.keys.get('h'));
    const type = msg.keys.has('t') ? text(msg.keys.get('t')) : undefined;
    if (v === undefined || !name || !BLOB_NAME.test(name) || !hash || !BLOB_ID.test(hash)) return;
    if (msg.keys.has('t') && !type) return;
    const record = this.canvas(scope, v);
    if (!record || record.state !== 'live') return;
    const data = msg.data;
    const size = data?.length ?? 0;
    // A blob with data replaces the name's old one: let the old one go first, so near the budget it can make room.
    if (size) this.ctx.blobs.unpin(record, name);
    if (size && !this.ctx.blobs.reserve(size)) {
      this.ctx.send('le', [['k', scopeK(scope)], ['c', 'bl'], ['v', String(v)], ['n', name], ['h', hash]], null, scope);
      return;
    }
    const room = { size };
    this.blobQueue = this.blobQueue
      .then(() => this.receiveBlob(scope, record, name, hash, type, data, room))
      .catch((err) => this.failures.warn(`blob ${errorKind(err)}`, '1338', 'a blob was dropped:', errorKind(err)))
      .finally(() => this.ctx.blobs.unreserve(room.size));
    return this.blobQueue;
  }

  /** `room`: the bytes still reserved for it; handed over to the cache as it is stored. */
  private async receiveBlob(
    scope: Scope, record: CanvasRecord, name: string, hash: string, type: string | undefined, data: Uint8Array | null,
    room: { size: number },
  ): Promise<void> {
    const token = scope.cacheToken;
    const cache = this.ctx.blobs;
    if (data === null) {
      const held = token ? cache.get(token, hash) : undefined;
      if (!held) return this.refuseBlob(scope, name, hash);
      const blob = type && type !== held.type ? held.blob.slice(0, held.blob.size, type) : held.blob;
      this.deliverBlob(record, name, blob, type ?? held.type, token, hash);
      return;
    }
    if ((await blobHash(data)) !== hash) return this.refuseBlob(scope, name, hash);
    const blobType = type ?? 'application/octet-stream';
    const blob = new Blob([data as BlobPart], { type: blobType });
    // Its room passes to the stored blob.
    cache.unreserve(room.size);
    room.size = 0;
    // A blob queued before its canvas froze is still hashed and stored, though not delivered: a rebuild
    // can send it by reference. (One larger than the cache can make room for was refused before.)
    const stored = token !== undefined && cache.put(token, hash, blob, blobType);
    this.deliverBlob(record, name, blob, blobType, stored ? token : undefined, hash);
  }

  private deliverBlob(record: CanvasRecord, name: string, blob: Blob, type: string, token: string | undefined, hash: string): void {
    if (record.state !== 'live') return;
    if (token) this.ctx.blobs.pin(record, name, token, hash);
    else this.ctx.blobs.unpin(record, name);
    this.host.deliverBlob(record, name, blob, type);
  }

  /** be (RFC 9.9): a reference to a hash not held, or data that does not match its h. Live scopes only. */
  private refuseBlob(scope: Scope, name: string, hash: string): void {
    this.ctx.send('be', [['k', scopeK(scope)], ['n', name], ['h', hash]], null, scope);
  }

  private transmit(msg: DecodedMessage, scope: Scope): Promise<void> | void {
    const v = decimal(msg.keys.get('v'), 0, 65535);
    const record = v === undefined ? undefined : this.canvas(scope, v);
    if (v !== undefined && !record) this.ctx.error?.(scope, 'x', 'ENOENT', [['v', String(v)]]);
    if (!record || !msg.data) return;
    // Names beginning with _ are the terminal's own and are never relayed (RFC 7.2).
    const message = fromProgram(msg.data);
    if (!message) return;
    const bytes = msg.data.length;
    // A page that has not loaded and holds too much: the pane reads nothing more until it can take this (RFC 3.8).
    const room = this.host.room(record);
    if (!room) return this.host.post(record, message, bytes);
    return room.then(() => this.host.post(record, message, bytes));
  }

  private channelEnded(msg: DecodedMessage, scope: Scope): void {
    const v = decimal(msg.keys.get('v'), 0, 65535);
    const record = v === undefined ? undefined : this.canvas(scope, v);
    if (record && scope.handshake) this.host.freeze(record, 'channel');
  }

  /** `fromPage`: the page sent it (else the terminal's own, frame-error), so the page hears if it cannot go. */
  private pageMessage(record: CanvasRecord, name: string, data: unknown, fromPage = true): void {
    const owner = this.owners.get(record);
    // The host keeps reserved names to itself; checked here too, as every x to a program is (RFC 7.2). A page
    // may raise only the runtime's @drop of the terminal's events; the terminal raises its own (RFC 7.2.1).
    const allowed = fromPage ? !isReserved(name) || name === TERMINAL_EVENTS.drop : !name.startsWith('_');
    if (!owner || !allowed) return;
    const payload = encodeBase64Utf8(JSON.stringify({ name, data }));
    if (!this.ctx.send('x', [['k', scopeK(owner.scope)], ['v', String(owner.v)]], payload, owner.scope) && fromPage) {
      this.host.post(record, sendError(name, payload));
    }
  }

  /**
   * frame-error (spec 4.3): once per distinct error per canvas, for at most MAX_FRAME_ERRORS distinct errors,
   * so a broken page cannot flood the program or grow this set.
   */
  private frameError(record: CanvasRecord, error: unknown): void {
    const e = error as { name?: unknown; message?: unknown } | null;
    const name = typeof e?.name === 'string' ? e.name.slice(0, 100) : 'Error';
    const detail = typeof e?.message === 'string' ? e.message.slice(0, 500) : '';
    let seen = this.frameErrors.get(record);
    if (!seen) this.frameErrors.set(record, (seen = new Set()));
    const key = `${name}: ${detail}`;
    if (seen.has(key) || seen.size >= MAX_FRAME_ERRORS) return;
    seen.add(key);
    this.pageMessage(record, TERMINAL_EVENTS.frameError, { name, message: detail }, false);
  }

  private frozen(record: CanvasRecord, reason: FreezeReason): void {
    this.ctx.blobs.release(record); // the canvas's blobs may be evicted now (RFC 9.9)
    this.collectLater();
    const owner = this.owners.get(record);
    if (!owner || !TERMINAL_FREEZES.has(reason) || !owner.scope.handshake) return;
    this.ctx.send('e', [['k', scopeK(owner.scope)], ['v', String(owner.v)]], null, owner.scope);
  }

  /**
   * An l=r canvas was removed (spec 2.1). At this place in the stream, after
   * the cells printed before the end, every cell bound to it is erased, and
   * the normal-buffer rows it covered are marked for collapse (spec 3.1). A run
   * whose pen draws one of its textures ends there, so it draws no cell after.
   */
  private vanished(record: CanvasRecord): void {
    const handles = this.registry.handlesOf(record);
    if (handles.size === 0) return;
    this.atStream(() => {
      const lines = this.terminal.eraseBound(handles);
      if (this.pen && drawsAny(this.pen, handles)) this.setPen(null, null);
      if (lines.length) this.notify.vacated?.(lines);
    });
  }
}

/** Whether a pen draws any of `handles`: its texture, or any texture of its glyph run. */
function drawsAny(pen: DrawPen, handles: ReadonlySet<number>): boolean {
  return handles.has(pen.handle) || (pen.glyph?.handles.some((h) => handles.has(h)) ?? false);
}
