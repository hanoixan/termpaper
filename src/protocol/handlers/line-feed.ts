import type { AudioPage, AudioPages } from '../../audio/pages';
import { notePageMade } from '../../renderer-health';
import { FRAME_ALLOW } from '../../audio/policy';
import type { RowCollapse } from '../../collapse';
import { FrozenBudget, type FrozenHolder, frozenSeq, windowFrozen } from '../../canvas/frozen-budget';
import { freezeContent } from '../../freeze';
import { LOAD_WAIT_MS } from '../../freeze/policy';
import { pageRender } from '../../freeze/page-render';
import { savedPicture, type Size, type Still, stillPicture } from '../../freeze/still';
import { SegmentManager, type ContentInput, type PlacedInfo } from '../../segment-manager';
import { type Blend, DEFAULT_BLEND, type Natural, type Placement, parseBlend, parsePlacement, placementOfRows, reserved } from '../placement';
import type { DrawMask } from '../../canvas/types';
import { type Handlers, type InputConfig, type InputPage, inputConfigScript, MODAL, NO_HANDLERS, type PageInput, parseHandlers, parseInputConfig } from '../page-input';
import { LINE_FEED_RUNTIME } from '../page-runtime';
import { fromPage, fromProgram, sendError, TERMINAL_EVENTS } from '../channel';
import { DecodedMessage, Handler, HandlerContext, Lifetime, parseLifetime, scopeK } from '../pane-protocol';
import type { LivePage } from '../live-pages';
import { EndReason, Scope } from '../scopes';
import { decimal, encodeBase64Utf8 } from '../wire';
import { errorKind, LogThrottle } from '../../log';
import { FRAME_COLOR_SCHEME_META, frameColorScheme } from '../../theme';

/**
 * The content policy of line feed content (RFC 7.5.1, 11). Media from data: and blob: URLs plays (spec 4.4).
 * @internal Exported for its tests.
 */
export const LINE_FEED_POLICY = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; media-src data: blob:; connect-src 'none'";
const CSP = `<meta http-equiv="Content-Security-Policy" content="${LINE_FEED_POLICY}">`;

/**
 * Content carried to another window (a tab torn off): live content's page with its placement and blending, or a
 * still's data: URL ('' for an empty box) with its place. `rows` is what an older build reads (its `h`): the rows
 * reserved, or the still's; a save without `placement` (an older build's) restores as `cb = rows - 1`.
 */
export type SavedContent =
  | { rows: number; srcdoc: string; lifetime?: Lifetime; placement?: Placement; blend?: Blend }
  | { rows: number; still: string; col?: number; cols?: number | null; over?: boolean; mask?: DrawMask; noFg?: boolean };

export interface LineFeedOptions {
  /** Takes a tinted page's snapshot (RFC 8.4). Default: page render, the page kept running. */
  renderTint?: (frame: HTMLIFrameElement, size: Size) => Promise<Still | null>;
  /** Makes the still of ended l=f content (spec 2.3). Default: page render, then screen capture. */
  freeze?: (frame: HTMLIFrameElement, size: Size) => Promise<Still | null>;
  /** The still as an element: an <img>, or an empty box without one (default stillPicture). */
  picture?: (still: Still | null) => Promise<HTMLElement>;
  /** Where the rows of removed l=r content go to be collapsed (spec 3.1). */
  collapse?: Pick<RowCollapse, 'mark'>;
  /** The window's frozen images (this window's by default); null for none. The pane's come from the context. */
  frozenWindow?: FrozenBudget | null;
  /** The pane's input to its pages (RFC 7.4); absent, content has modal focus only. */
  input?: PageInput;
}

interface ContentItem {
  id: string;
  /** null once the item has ended (RFC 8.5): nothing more is sent to or from it. */
  scope: Scope | null;
  index: number;
  lifetime: Lifetime;
  /** The live frame; null for a still carried from another window. */
  element: HTMLIFrameElement | null;
  placement: Placement;
  blend: Blend;
  /** At a prompt mark, its scope's deadline then: its end row stops until the scope is heard from (RFC 8.2). */
  quietUntil: number | null;
  /** Where it lies, waiting for the frame's end to be told (RFC 7.2.1, `@placed`: the last change a frame). */
  placed?: PlacedInfo;
  /** Cancels that wait. */
  unplace?: () => void;
  /** A `tn` item's snapshots (RFC 8.4): one taking now, another wanted after it. */
  tinting?: { busy: boolean; again: boolean; last: number };
  /** What its page was last told of its place (_rect, _view): told again once it has loaded, which may be later. */
  told?: { rect: unknown; view: unknown };
  /** live; freezing once ended, until its still is shown; frozen: a still. */
  state: 'live' | 'freezing' | 'frozen';
  /** Resolves at the frame's load. */
  loaded: Promise<void>;
  /** Its entry in the pane's live-page ledger while it is live (RFC 3.8). */
  page?: LivePage;
  /** A still's bytes in the frozen budgets (w × h × 4), and its place in their order of making. */
  bytes?: number;
  seq?: number;
  /** What its program declared for its input (fo, ac, rf), and the handlers its page has (RFC 7.4). */
  input: InputConfig;
  handlers: Handlers;
  /** Its place in the pane's input while it is live. */
  inputPage?: InputPage;
}

/** Line feed mode (RFC 8): content items, their channels, and how they end. */
export class LineFeedHandler implements Handler, FrozenHolder {
  /** Failures a program's content causes, each kind logged once a minute (src/log.ts LogThrottle). */
  private readonly failures = new LogThrottle(60000);
  readonly commands = ['c', 'x:i', 'e:i'] as const;
  private readonly items = new Map<string, ContentItem>();
  private nextId = 0;
  private readonly onMessage = (event: MessageEvent) => this.pageMessage(event);
  private readonly audioResolver: { dispose(): void } | undefined;
  private readonly freeze: (frame: HTMLIFrameElement, size: Size) => Promise<Still | null>;
  private readonly picture: (still: Still | null) => Promise<HTMLElement>;
  private readonly renderTint: (frame: HTMLIFrameElement, size: Size) => Promise<Still | null>;
  private readonly places: { dispose(): void } | undefined;
  /** The pane's frozen budget and the window's, which content stills count against (RFC 3.8). */
  private readonly budgets: FrozenBudget[];
  /** Stops waiting for carried stills to load (their size), at dispose. */
  private readonly unwatch = new Set<() => void>();
  private disposed = false;

  constructor(
    private readonly segments: SegmentManager,
    private readonly ctx: HandlerContext,
    audio?: Pick<AudioPages, 'addResolver'>,
    private readonly options: LineFeedOptions = {},
  ) {
    segments.onRemoved = (id) => this.removedByTerminal(id);
    segments.onPlaced = (id, info) => this.placedChanged(id, info);
    window.addEventListener('message', this.onMessage);
    // Sound (spec 4.4): this pane's content frames, their areas, and where to arm them.
    this.audioResolver = audio?.addResolver((source) => this.audioPage(source));
    this.freeze = options.freeze ?? ((frame, size) => freezeContent(frame, size, 'page'));
    this.picture = options.picture ?? stillPicture;
    this.renderTint = options.renderTint ?? ((frame, size) => pageRender(frame, size, undefined, true));
    const frozenWindow = options.frozenWindow === undefined ? windowFrozen : options.frozenWindow;
    this.budgets = [ctx.frozen, frozenWindow].filter((b): b is FrozenBudget => !!b);
    // Where live content is, to rank its page against the pane's others (RFC 3.8).
    this.places = ctx.pages?.addPlaces({
      within: (from, to) => this.liveItems().filter((item) => {
        const lines = this.segments.linesOf(item.id);
        return lines !== null && lines[1] >= from && lines[0] < to;
      }).map((item) => item.page!),
      rowsBack: () => {
        const back = new Map<LivePage, number>();
        for (const item of this.liveItems()) {
          const rows = this.segments.rowsBack(item.id);
          if (rows !== null) back.set(item.page!, rows);
        }
        return back;
      },
    });
  }

  handle(msg: DecodedMessage, scope: Scope): void {
    const index = decimal(msg.keys.get('i'), 0, 65535);
    if (index === undefined) return;
    if (msg.cmd === 'c') return this.content(msg, scope, index);
    const item = this.find(scope, index);
    if (!item) {
      this.ctx.error?.(scope, msg.cmd, 'ENOENT', [['i', String(index)]]);
      return;
    }
    if (msg.cmd === 'x') this.transmit(item, msg.data);
    else if (msg.cmd === 'e') this.ended(item);
  }

  scopeEnded(scope: Scope, _reason: EndReason): void {
    for (const item of [...this.items.values()]) if (item.scope === scope) this.ended(item);
  }

  /** l=r content that is still live is left out: it would end, and vanish, as it arrived. */
  exportState(): SavedContent[] {
    const out: SavedContent[] = [];
    for (const item of this.items.values()) {
      const still = this.segments.stillOf(item.id);
      const place = this.segments.stillPlace(item.id);
      if (still !== null) {
        const { over } = item.placement;
        out.push({ rows: place?.rows ?? (reserved(item.placement) || 1), still, ...(place && place.cols !== null ? { col: place.col, cols: place.cols } : {}), over, mask: item.blend.mask, noFg: item.blend.noFg });
      } else if (item.element && item.lifetime === 'f') {
        out.push({ rows: reserved(item.placement) || 1, srcdoc: item.element.srcdoc, lifetime: 'f', placement: item.placement, blend: item.blend });
      }
    }
    return out;
  }

  /** In the new window no program owns it: live content ends at once, and freezes. */
  restoreState(states: SavedContent[]): void {
    for (const state of states) {
      if ('still' in state) this.placeStill(state, savedPicture(state.still));
      else if ((state.lifetime ?? 'f') === 'f') this.ended(this.place(state.srcdoc, state.placement ?? placementOfRows(state.rows), state.blend ?? DEFAULT_BLEND, null, -1, 'f'));
    }
  }

  /** Bytes of content stills (RFC 3.8). */
  frozenBytes(): number {
    let n = 0;
    for (const item of this.items.values()) if (item.state === 'frozen') n += item.bytes ?? 0;
    return n;
  }

  /** Every still is in use while its rows are in the buffer: nothing to drop. */
  collectUnused(): void {}

  /** The oldest still, for a frozen budget to discard: it goes as content removed does, leaving its rows. */
  oldestFrozen(): { seq: number; discard(): void } | undefined {
    let oldest: ContentItem | undefined;
    for (const item of this.items.values()) {
      if (item.state === 'frozen' && item.bytes && (!oldest || item.seq! < oldest.seq!)) oldest = item;
    }
    if (!oldest) return undefined;
    const item = oldest;
    return {
      seq: item.seq!,
      discard: () => {
        this.items.delete(item.id);
        this.segments.removeIframe(item.id, false);
      },
    };
  }

  /** A still was made: count it, and keep the budgets. */
  private stillMade(item: ContentItem, size: Size | null): void {
    // No image (a failed still, an empty box) counts nothing; nor does content gone, or a handler disposed.
    if (!size || this.disposed || this.items.get(item.id) !== item) return;
    item.bytes = Math.round(size.width) * Math.round(size.height) * 4;
    for (const budget of this.budgets) {
      budget.join(this);
      budget.enforce();
    }
  }

  dispose(): void {
    for (const budget of this.budgets) budget.leave(this);
    this.places?.dispose();
    this.disposed = true;
    for (const stop of this.unwatch) stop();
    this.unwatch.clear();
    for (const item of this.items.values()) {
      this.leaveInput(item);
      this.leave(item);
    }
    this.audioResolver?.dispose();
    window.removeEventListener('message', this.onMessage);
    for (const id of [...this.items.keys()]) this.segments.removeIframe(id, false);
    this.items.clear();
  }

  private content(msg: DecodedMessage, scope: Scope, index: number): void {
    // Its rectangle, rows, order (RFC 8.2 to 8.4) and blending; `h` is no longer a key of `c`, and is ignored (3.1).
    const placement = parsePlacement(msg.keys);
    const blend = parseBlend(msg.keys);
    if (!placement || !blend || msg.data === null) return;
    // Replacing content ends the old item, which follows its own l (RFC 8.5).
    const old = this.find(scope, index);
    if (old) this.ended(old);
    const lifetime = parseLifetime(msg.keys.get('l'));
    const input = parseInputConfig(msg.keys, scope.handshake);
    const body = new TextDecoder().decode(msg.data);
    // The runtime first, then what the program declared for its input, then the page's own body (RFC 7.4).
    // In the window's mode (theme.ts): a page that follows prefers-color-scheme matches it.
    const srcdoc = `<!DOCTYPE html><html><head>${CSP}${FRAME_COLOR_SCHEME_META}<script>${LINE_FEED_RUNTIME}</script></head><body>${inputConfigScript(input)}${body}</body></html>`;
    this.place(srcdoc, placement, blend, scope, index, lifetime, input);
  }

  private place(srcdoc: string, placement: Placement, blend: Blend, scope: Scope | null, index: number, lifetime: Lifetime, input: InputConfig = MODAL): ContentItem {
    const id = String(this.nextId++);
    const element = document.createElement('iframe');
    notePageMade();
    element.setAttribute('sandbox', 'allow-scripts');
    // Enforced on every document the frame ever loads: the page cannot navigate
    // itself to one without the policy and reach the network (RFC 11).
    element.setAttribute('csp', LINE_FEED_POLICY);
    // Silent until a trusted click lands in the content itself (spec 4.4).
    element.setAttribute('allow', FRAME_ALLOW);
    frameColorScheme(element);
    element.srcdoc = srcdoc;
    let loaded!: () => void;
    const item: ContentItem = {
      id, scope, index, lifetime, element, placement, blend, quietUntil: null, state: 'live', seq: frozenSeq(),
      loaded: new Promise<void>((resolve) => { loaded = resolve; }), input, handlers: NO_HANDLERS,
    };
    this.items.set(id, item);
    // The end row follows the cursor, but not past a prompt mark until the scope is heard from again (RFC 8.2).
    const follows = () => item.quietUntil === null || (item.scope !== null && item.scope.deadline > item.quietUntil);
    this.segments.insertIframe(id, element, { placement, blend, follows }, this.joinInput(item));
    if (scope && this.ctx.pages) {
      item.page = { scope, end: () => this.endForLimit(item), get ending() { return item.state !== 'live'; } };
      this.ctx.pages.add(item.page);
    }
    element.addEventListener('load', () => {
      loaded();
      // Placed before its runtime listened: told again, so a free side is measured (RFC 8.2).
      if (item.state === 'live') this.tellPlace(item);
      // Tinted (RFC 8.4): shown by snapshots of the page, taken as it changes.
      if (item.blend.tint && item.state === 'live') element.contentWindow?.postMessage({ name: '_tint_watch' }, '*');
      if (!item.scope) return;
      // The terminal's own event (RFC 7.2.1): the page has loaded.
      this.sendX(item, { name: TERMINAL_EVENTS.loaded, data: {} });
      // No focus here: content takes the keyboard only when the user clicks it or a key moves to it, so a
      // page cannot pose as a prompt (a sudo password) and catch what the user was typing (RFC 11).
    }, { once: true });
    return item;
  }

  private placeStill(state: Extract<SavedContent, { still: string }>, picture: HTMLElement): void {
    const id = String(this.nextId++);
    const rows = Math.max(1, Math.round(state.rows));
    const placement: Placement = { ...placementOfRows(rows), over: !!state.over };
    if (typeof state.col === 'number' && typeof state.cols === 'number' && state.cols > 0) {
      placement.cl = { from: 'start', n: Math.max(0, Math.round(state.col)) };
      placement.cr = { from: 'start', n: Math.max(0, Math.round(state.col + state.cols) - 1) };
    }
    const blend: Blend = { ...DEFAULT_BLEND, mask: state.mask ?? DEFAULT_BLEND.mask, noFg: !!state.noFg };
    const item: ContentItem = {
      id, scope: null, index: -1, lifetime: 'f', element: null, placement, blend, quietUntil: null, state: 'frozen', loaded: Promise.resolve(), seq: frozenSeq(),
      input: MODAL, handlers: NO_HANDLERS,
    };
    this.items.set(id, item);
    this.segments.insertIframe(id, picture, { placement, blend });
    // A carried still counts at its picture's own size, once that is known.
    if (picture instanceof HTMLImageElement) {
      const counted = () => this.stillMade(item, picture.naturalWidth ? { width: picture.naturalWidth, height: picture.naturalHeight } : null);
      if (picture.complete) {
        counted();
      } else {
        const loaded = () => {
          this.unwatch.delete(stop);
          counted();
        };
        const stop = () => picture.removeEventListener('load', loaded);
        this.unwatch.add(stop);
        picture.addEventListener('load', loaded, { once: true });
      }
    }
  }

  /** The item ended (RFC 8.5): l=r goes at once, its rows erased and marked; l=f freezes to a still. */
  private ended(item: ContentItem): void {
    if (item.state !== 'live') return;
    this.leaveInput(item);
    item.scope = null;
    if (item.lifetime === 'r') {
      this.leave(item);
      this.items.delete(item.id);
      this.segments.vacate(item.id, (lines) => {
        if (lines.length) this.options.collapse?.mark(lines);
      });
      return;
    }
    item.state = 'freezing';
    this.freezeItem(item).catch((err) => this.failures.warn(`freeze ${errorKind(err)}`, '1533', 'a frame could not be frozen:', errorKind(err)));
  }

  /**
   * Spec 2.2: the frame stays in place, talking to no one, until its still is
   * ready; then the still replaces it and the frame is destroyed. Content
   * that has not loaded is given LOAD_WAIT_MS first. Content removed
   * meanwhile (closed, erased, trimmed) gets no still.
   */
  private async freezeItem(item: ContentItem): Promise<void> {
    // Its frame runs until the still is ready: it stays a live page (ending) until then (RFC 3.8).
    try {
      await this.freezeToStill(item);
    } finally {
      this.leave(item);
    }
  }

  private async freezeToStill(item: ContentItem): Promise<void> {
    let wait: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([item.loaded, new Promise<void>((resolve) => { wait = setTimeout(resolve, LOAD_WAIT_MS); })]);
    clearTimeout(wait);
    const whole = this.segments.sizeOf(item.id);
    // A tinted page that ended before it was first drawn (a program that places it and exits): its one snapshot now,
    // or its still would show as the plain page (RFC 8.4).
    if (item.blend.tint && whole && item.element && !this.segments.hasTint(item.id)) {
      const tint = await this.renderTint(item.element, whole).catch(() => null);
      if (tint && this.items.get(item.id) === item) this.segments.setTint(item.id, tint);
      else tint?.bitmap.close();
    }
    // Only what was on the screen (RFC 8.5): a slice of a tall page, taken as it ended.
    const slice = this.segments.stillSlice(item.id);
    const size = whole && slice ? { width: slice.width, height: slice.height, top: slice.top } : whole;
    let still: Still | null = null;
    if (size && item.element && this.items.get(item.id) === item) {
      try {
        still = await this.freeze(item.element, size);
      } catch (err) {
        this.failures.warn(`freeze ${errorKind(err)}`, '1533', 'a frame could not be frozen:', errorKind(err));
        still = null;
      }
    }
    if (this.items.get(item.id) !== item) {
      still?.bitmap.close();
      return;
    }
    const picture = await this.picture(still);
    if (this.items.get(item.id) !== item) return;
    if (this.segments.freezeTo(item.id, picture, slice)) {
      item.state = 'frozen';
      this.stillMade(item, still ? { width: still.width, height: still.height } : null);
      return;
    }
    // Never placed: it must not appear later, live.
    this.items.delete(item.id);
    this.segments.removeIframe(item.id, false);
  }

  private pageMessage(event: MessageEvent): void {
    // The page's handlers and its answers to offered events (RFC 7.4): the terminal's own, never relayed.
    const posted = event.data as { type?: unknown; name?: unknown; data?: unknown } | null;
    // A tinted page changed (RFC 8.4): another snapshot, from its own frame only.
    if (posted?.type === 'termpaper' && posted.name === '_dirty') {
      const item = [...this.items.values()].find((i) => i.state === 'live' && i.blend.tint && i.element && i.element.contentWindow === event.source);
      if (item) this.snapshot(item);
      return;
    }
    // A page's natural size (RFC 8.2), from its own frame only.
    if (posted?.type === 'termpaper' && posted.name === '_size') {
      const item = [...this.items.values()].find((i) => i.state === 'live' && i.element && i.element.contentWindow === event.source);
      const natural = item && naturalOf(posted.data);
      if (item && natural) this.segments.setNatural(item.id, natural);
      return;
    }
    if (posted?.type === 'termpaper' && (posted.name === '_handlers' || posted.name === '_answer')) {
      const item = [...this.items.values()].find((i) => i.element && i.element.contentWindow === event.source);
      if (!item?.inputPage) return;
      if (posted.name === '_answer') {
        this.options.input?.answer(item.inputPage, posted.data);
      } else {
        item.handlers = parseHandlers(posted.data);
        this.options.input?.handlersChanged(item.inputPage);
      }
      return;
    }
    // Reserved names never reach the program (RFC 7.2).
    const message = fromPage(event.data);
    if (!message) return;
    for (const item of this.items.values()) {
      if (item.element && item.element.contentWindow === event.source) {
        if (item.scope) this.sendX(item, message);
        return;
      }
    }
  }

  private sendX(item: ContentItem, message: { name: string; data: unknown }): void {
    if (!item.scope) return;
    const payload = encodeBase64Utf8(JSON.stringify(message));
    if (!this.ctx.send('x', [['k', scopeK(item.scope)], ['i', String(item.index)]], payload, item.scope)) {
      item.element?.contentWindow?.postMessage(sendError(message.name, payload), '*');
    }
  }

  /**
   * The shell marked a prompt: live content the stream had placed stops its end row until its scope is heard from
   * again (RFC 8.2), so a program that died does not grow its page over the prompt and what the user types.
   */
  promptMark(): void {
    for (const item of this.items.values()) {
      if (item.state === 'live' && item.scope && !this.segments.isPending(item.id)) item.quietUntil = item.scope.deadline;
    }
  }

  /** Content's rectangle or the screen changed: its page hears now, its program at the frame's end (the last change). */
  private placedChanged(id: string, info: PlacedInfo): void {
    const item = this.items.get(id);
    if (!item || item.state !== 'live' || !item.element) return;
    const pending = item.placed !== undefined;
    item.placed = info;
    if (pending) return;
    item.unplace = nextFrame(() => {
      const placed = item.placed;
      item.placed = undefined;
      item.unplace = undefined;
      if (!placed || item.state !== 'live' || this.items.get(id) !== item) return;
      const p = item.placement;
      const free = { width: p.cl === null || p.cr === null, height: p.ct === null || p.cb === null };
      item.told = { rect: { rect: placed.rect, free }, view: placed.view };
      this.tellPlace(item);
      // The terminal's own event (RFC 7.2.1), to a live handshake scope only.
      if (item.scope?.handshake) this.sendX(item, { name: TERMINAL_EVENTS.placed, data: { rect: placed.rect, screen: placed.screen } });
    });
  }

  /**
   * A `tn` item's next snapshot of its page (RFC 8.4, appendix B row 3): page render, at most 10 a second and one at a
   * time, at the page's own laid-out size; the renderer draws its alpha in each cell's foreground color.
   */
  private snapshot(item: ContentItem): void {
    const state = item.tinting ??= { busy: false, again: false, last: 0 };
    if (state.busy) {
      state.again = true;
      return;
    }
    const element = item.element;
    const size = this.segments.sizeOf(item.id);
    if (!element || !size || item.state !== 'live') return;
    state.busy = true;
    const wait = Math.max(0, state.last + TINT_INTERVAL_MS - Date.now());
    setTimeout(() => {
      // The pane went while the snapshot waited its turn.
      if (this.disposed) {
        state.busy = false;
        return;
      }
      state.last = Date.now();
      this.renderTint(element, size).then((still) => {
        if (still && this.items.get(item.id) === item && item.element === element) this.segments.setTint(item.id, still);
        else still?.bitmap.close();
      }, () => {}).finally(() => {
        state.busy = false;
        if (state.again && item.state === 'live') {
          state.again = false;
          this.snapshot(item);
        }
      });
    }, wait);
  }

  /** Its page hears where it lies (_rect, with which sides are free, and _view). */
  private tellPlace(item: ContentItem): void {
    if (!item.told) return;
    item.element?.contentWindow?.postMessage({ name: '_rect', data: item.told.rect }, '*');
    item.element?.contentWindow?.postMessage({ name: '_view', data: item.told.view }, '*');
  }

  private transmit(item: ContentItem, data: Uint8Array | null): void {
    // Names beginning with _ are the terminal's own and are never relayed (RFC 7.2).
    const message = data && fromProgram(data);
    if (!message) return;
    item.element?.contentWindow?.postMessage(message, '*');
  }

  /** A live-page limit ends the item (RFC 3.8): its program hears e, and it follows its l. */
  private endForLimit(item: ContentItem): void {
    if (item.state === 'freezing') {
      // Ended already, waiting for its still: it goes now without one, as a canvas waiting for its first frame does.
      this.leaveInput(item);
      this.leave(item);
      this.items.delete(item.id);
      this.segments.removeIframe(item.id, false);
      return;
    }
    if (item.scope) this.ctx.send('e', [['k', scopeK(item.scope)], ['i', String(item.index)]], null, item.scope);
    this.ended(item);
  }

  /**
   * Live content of a scope joins the pane's input (RFC 7.4): its shield asks the broker what each kind does
   * over it and offers it events; the broker offers it keys as the pane's key page.
   */
  private joinInput(item: ContentItem): ContentInput | undefined {
    const broker = this.options.input;
    const scope = item.scope;
    if (!broker || !scope) return undefined;
    const segments = this.segments;
    const page: InputPage = {
      scope,
      item: 'i',
      index: item.index,
      config: () => item.input,
      handlers: () => item.handlers,
      post: (message) => item.element?.contentWindow?.postMessage(message, '*'),
      live: () => item.state === 'live' && item.scope !== null,
      onScreen: () => segments.onScreen(item.id),
      under: (x, y) => segments.under(item.id, x, y),
      outline: (on) => segments.outline(item.id, on),
      hasKeyboard: () => !!item.element && document.activeElement === item.element,
    };
    item.inputPage = page;
    broker.add(page);
    return {
      mode: (kind) => broker.mode(page, kind),
      offer: (kind, event, settle) => broker.offer(page, kind, event, settle),
    };
  }

  private leaveInput(item: ContentItem): void {
    if (!item.inputPage) return;
    this.options.input?.remove(item.inputPage);
    item.inputPage = undefined;
  }

  /** Out of the live-page ledger, and nothing more told of its place. */
  private leave(item: ContentItem): void {
    item.unplace?.();
    item.unplace = undefined;
    item.placed = undefined;
    if (item.page) this.ctx.pages?.remove(item.page);
    item.page = undefined;
  }

  private liveItems(): ContentItem[] {
    return [...this.items.values()].filter((item) => item.page);
  }

  private removedByTerminal(id: string): void {
    const item = this.items.get(id);
    if (!item) return;
    this.leaveInput(item);
    this.leave(item);
    this.items.delete(id);
    if (item.scope) this.ctx.send('e', [['k', scopeK(item.scope)], ['i', String(item.index)]], null, item.scope);
  }

  /** Live items only: an ended item has no scope. */
  private find(scope: Scope, index: number): ContentItem | undefined {
    for (const item of this.items.values()) if (item.scope === scope && item.index === index) return item;
    return undefined;
  }

  private audioPage(source: MessageEventSource): AudioPage | undefined {
    // Ended content is talking to no one: it is never armed or disarmed again.
    const item = [...this.items.values()].find((i) => i.state === 'live' && i.element && i.element.contentWindow === source);
    const element = item?.element;
    if (!item || !element) return undefined;
    return {
      area: () => element.getBoundingClientRect(),
      viewport: () => (element.closest('.xterm-screen') as HTMLElement | null)?.getBoundingClientRect() ?? null,
      // The runtime places its DIV in the frame's own coordinates.
      // The content's shield lets clicks through at the icon only, to the DIV (spec 4.4): hovering there
      // grants the page nothing, and the click unlocks sound, never the keyboard (RFC 11.3).
      arm: (icon) => {
        const frame = element.getBoundingClientRect();
        const hole = { left: icon.left - frame.left, top: icon.top - frame.top, width: icon.right - icon.left, height: icon.bottom - icon.top };
        element.contentWindow?.postMessage({ name: '_audio_arm', data: hole }, '*');
        this.segments.setShieldHole(item.id, hole);
      },
      disarm: () => {
        element.contentWindow?.postMessage({ name: '_audio_disarm' }, '*');
        this.segments.setShieldHole(item.id, null);
      },
    };
  }
}

/** Snapshots of a tinted page are at least this far apart (RFC 8.4: at most 10 a second). */
const TINT_INTERVAL_MS = 100;

/** At the next frame's start, or soon where there are no frames (a test, a hidden window); returns its cancel. */
function nextFrame(fn: () => void): () => void {
  if (typeof requestAnimationFrame === 'function' && typeof document !== 'undefined' && !document.hidden) {
    const frame = requestAnimationFrame(() => fn());
    return () => cancelAnimationFrame(frame);
  }
  const timer = setTimeout(fn, 16);
  return () => clearTimeout(timer);
}

/** A page's `_size` (RFC 8.2): CSS px, finite and positive; null when it is not one. */
function naturalOf(data: unknown): Natural | null {
  const d = data as { width?: unknown; height?: unknown; statedWidth?: unknown; statedHeight?: unknown } | null;
  const px = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, 1e6) : null);
  if (!d || typeof d !== 'object') return null;
  const width = px(d.width);
  const height = px(d.height);
  if (width === null && height === null) return null;
  return { width, height, statedWidth: d.statedWidth === true && width !== null, statedHeight: d.statedHeight === true && height !== null };
}
