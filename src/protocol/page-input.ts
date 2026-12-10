/**
 * Input to pages (RFC 7.4; reference/designs/focus-model.md): a pane's first-focus pages are offered the
 * keys, pointer events and wheel turns over them, and claim them or leave them. One per pane.
 *
 * The terminal keeps the input: the keyboard stays in xterm, pointer input in the shield (line feed content)
 * or the input router (canvas cells). Each event of a kind the page accepts and has a handler for is offered
 * to it: straight away (the direct path), or, for a page made with `rf`, first to its program as `ie`, which
 * routes it with `ir` (page, console or drop) and hears the page's answer as `ia` (the routed path). A key
 * the page leaves is typed: written to the PTY on the direct path, typed by the program's client library on
 * the routed one. Keys are settled in order, so nothing the pane types overtakes a key still offered.
 */
import { INPUT_ANSWER_MS, INPUT_ROUTE_MS, INPUT_SKIP_MS, INPUT_TIMEOUTS_IN_A_ROW, INPUT_WAITING_PER_SCOPE } from './limits';
import type { Clock, DecodedMessage, Handler } from './pane-protocol';
import type { Scope } from './scopes';
import { decimal, encodeBase64Utf8, type KeyValue, text } from './wire';

/** k key, m pointer move (enter and leave too), b pointer button, w wheel. */
export type InputKind = 'k' | 'm' | 'b' | 'w';
const KINDS: readonly InputKind[] = ['k', 'm', 'b', 'w'];

const isKind = (c: string): c is InputKind => (KINDS as readonly string[]).includes(c);

/** The terminal's signal keys as typed: Ctrl+C, Ctrl+Z, Ctrl+\. */
const SIGNAL_KEYS: ReadonlySet<string> = new Set(['\x03', '\x1a', '\x1c']);

/** A signal key, whatever bytes its keyboard mode types it as (win32-input-mode, kitty: keys/pane-keys.ts). */
const isSignalKey = (data: string, key: KeyInfo): boolean => {
  if (SIGNAL_KEYS.has(data)) return true;
  if (!key.ctrl || key.alt || key.meta) return false;
  // By the layout's own character where it is Latin (Ctrl+Z on AZERTY is its Z key); by the physical key
  // where it is not (Ctrl+C on a Cyrillic layout types ETX on the C key).
  const k = key.key.toLowerCase();
  return /^[\x20-\x7e]$/.test(k) ? ['c', 'z', '\\'].includes(k) : ['KeyC', 'KeyZ', 'Backslash'].includes(key.code);
};

/** What the program declared for a page (`fo`, `ac`, `rf` on `c` and `cv`). */
export interface InputConfig {
  readonly focus: 'f' | 'm';
  readonly accepts: ReadonlySet<InputKind>;
  /** `rf`: offered events go to the program first, which routes each one. */
  readonly routed: boolean;
  /**
   * Whether the page is offered Ctrl+C, Ctrl+Z and Ctrl+\\ like any key (its program then has the system's
   * handling of them off and raises one no page keeps). `sk=0`: never; they go to the program as typed, and its
   * tty makes them signals, as in any terminal (the C client's default: it reads keys only when it polls).
   */
  readonly signalKeys: boolean;
}

/** A page of an output-only scope: modal focus, as every page had before first focus. */
export const MODAL: InputConfig = Object.freeze({ focus: 'm', accepts: new Set(KINDS), routed: false, signalKeys: true });

/**
 * A page's input keys. `fo=m` is modal and anything else first focus; `ac` lists the kinds it accepts (unknown
 * letters ignored, so `ac=0` is none; absent or a bare flag, all); `rf` routes through the program. Output-only scopes
 * have no program to route through and get modal focus whatever they say (RFC 7.4, 11.3).
 */
export function parseInputConfig(keys: ReadonlyMap<string, KeyValue>, handshake: boolean): InputConfig {
  if (!handshake) return MODAL;
  const ac = keys.get('ac');
  return {
    focus: keys.get('fo') === 'm' ? 'm' : 'f',
    accepts: new Set(typeof ac === 'string' ? [...ac].filter(isKind) : KINDS),
    routed: keys.get('rf') === true,
    signalKeys: keys.get('sk') !== '0',
  };
}

/**
 * What the page's runtime is told of its config (termpaper.focusMode, termpaper.accepts), as a script at the
 * top of its body: it runs after the runtime and before the page's own scripts.
 */
export function inputConfigScript(config: InputConfig): string {
  const has = (k: InputKind) => config.accepts.has(k);
  const data = { focusMode: config.focus === 'm' ? 'modal' : 'first', accepts: { key: has('k'), move: has('m'), button: has('b'), wheel: has('w') } };
  return `<script>window.termpaper._configureInput(${JSON.stringify(data)})</script>`;
}

/** Which kinds of handler the page has registered (its `_handlers`). */
export interface Handlers {
  readonly key: boolean;
  readonly pointer: boolean;
  readonly wheel: boolean;
}

export const NO_HANDLERS: Handlers = Object.freeze({ key: false, pointer: false, wheel: false });

/** A page's `_handlers` message; anything malformed is no handlers. */
export function parseHandlers(data: unknown): Handlers {
  const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  return { key: d.key === true, pointer: d.pointer === true, wheel: d.wheel === true };
}

/**
 * What happens to an event of a kind over a page:
 * - `offer`: first focus, accepted, and the page has a handler: offered to it;
 * - `today`: the page's behavior without a handler (modal focus, or first focus with no handler of the kind);
 * - `terminal`: first focus and not accepted: the terminal's own, as if the page were not there.
 */
export type Mode = 'offer' | 'today' | 'terminal';

/** A page as the broker sees it: line feed content or a canvas page. */
export interface InputPage {
  readonly scope: Scope;
  /** `i` content, `v` canvas. */
  readonly item: 'i' | 'v';
  readonly index: number;
  config(): InputConfig;
  handlers(): Handlers;
  /** To the page's window (the current page of a canvas). */
  post(message: { name: string; data: unknown }): void;
  /** Live: not ended, not freezing. */
  live(): boolean;
  /** At least one of its rows or cells is on screen. */
  onScreen(): boolean;
  /** The pointer at (x, y), client pixels, is over it. */
  under(x: number, y: number): boolean;
  /** Mark it as the pane's key page, or not (a faint dotted outline). */
  outline(on: boolean): void;
  /** The page has the keyboard (modal focus, its frame focused): keys are its own, natively. */
  hasKeyboard(): boolean;
}

/**
 * The end of an offer: `claimed` by the page, or `focus` (a press the page took modal focus with), and the
 * route the program gave it (`p` when it went to the page directly).
 */
export interface Verdict {
  readonly claimed: boolean;
  readonly focus: boolean;
  readonly route: 'p' | 'c' | 'd';
  /** The program was never sent the event (`ie`): a routed key so settled is the terminal's to type. */
  readonly unsent?: boolean;
}

export type Settle = (verdict: Verdict, event: Record<string, unknown>) => void;

/** What the broker needs of its pane. */
interface PageInputIO {
  /** An input-direction message to a live handshake scope (PaneProtocol.send). */
  send(cmd: string, keys: ReadonlyArray<readonly [string, KeyValue]>, payload: string | null, scope: Scope): boolean;
  /** Typed input for the pane's process. */
  writePty(data: string): void;
  /**
   * Runs `fn` once the terminal has parsed everything written to it so far (xterm: write('', fn)); absent, at
   * once. A page's place in the stream: a prompt mark parsed before it does not concern it.
   */
  atStream?(fn: () => void): void;
}

/** A key as the page and the program are told of it (`ie`, `_offer`). */
interface KeyInfo {
  key: string;
  code: string;
  alt: boolean;
  ctrl: boolean;
  shift: boolean;
  meta: boolean;
  repeat: boolean;
}

export function keyInfo(e: Pick<KeyboardEvent, 'key' | 'code' | 'altKey' | 'ctrlKey' | 'shiftKey' | 'metaKey' | 'repeat'>): KeyInfo {
  return { key: e.key, code: e.code, alt: e.altKey, ctrl: e.ctrlKey, shift: e.shiftKey, meta: e.metaKey, repeat: e.repeat };
}

interface Offer {
  page: InputPage;
  n: number;
  kind: InputKind;
  event: Record<string, unknown>;
  routed: boolean;
  /** held: past the scope's waiting limit; route: waiting for `ir`; page: waiting for the page's answer. */
  stage: 'held' | 'route' | 'page' | 'done';
  timer: unknown;
  settle: Settle;
}

interface PageState {
  /** Unanswered offers in a row; at INPUT_TIMEOUTS_IN_A_ROW the page is skipped until it answers again. */
  timeouts: number;
  skip: boolean;
  /** When it was skipped (clock ms): INPUT_SKIP_MS later it is offered events again. */
  skippedAt: number;
  /** A move offered and not settled, and the newest move since, which replaces any older one. */
  moving: boolean;
  nextMove: { event: Record<string, unknown>; settle: Settle } | null;
  /** The same for the wheel: turns while one waits are added together. */
  wheeling: boolean;
  nextWheel: { event: Record<string, unknown>; settle: Settle } | null;
  /** The stream has reached the page: a prompt mark from now on comes after it. */
  placed: boolean;
  /** At a prompt mark after it, its scope's deadline then: offered no keys until the scope is heard from (a later deadline). */
  quietUntil: number | null;
}

/** Something typed, as `typed` queued it: whether it was written, once it is settled. */
export interface TypedTicket {
  readonly settled: boolean;
  readonly write: boolean;
}

/**
 * `typed`: what the key's program is told was typed, when that is not the data (made only when it is offered).
 * `follows`: written only if that was. `textless`: bytes that type nothing (keys/pane-keys.ts). `instead`: a
 * key of the terminal's own (a font size key, keys/font-keys.ts), done instead of writing anything when no page
 * claims it, in its turn; its program, on the routed path, is told it typed `typed` (nothing, for these keys).
 */
export interface TypedExtra {
  typed?: string | (() => string);
  follows?: TypedTicket;
  textless?: boolean;
  instead?: () => void;
}

interface TypedEntry {
  /** Types nothing (a key's release, a modifier key's record): holds back no routed key (startTyped). */
  textless?: boolean;
  data: string;
  settled: boolean;
  write: boolean;
  /** Written only if this was (a key's release, after its press: keys/pane-keys.ts). */
  follows?: TypedTicket;
  /** Done instead of writing `data` (TypedExtra.instead). */
  instead?: () => void;
  /** A key for a routed page: its offer, made once the keys before it allow (startTyped). */
  start?: () => void;
  scope?: Scope;
  started?: boolean;
}

/** One pane's input to its pages. A handler of the pane's protocol for `ir`. */
export class PageInput implements Handler {
  readonly commands = ['ir'] as const;
  private readonly pages: InputPage[] = [];
  private readonly states = new Map<InputPage, PageState>();
  /** Offers not settled, by scope and number. */
  private readonly offers = new Map<Scope, Map<number, Offer>>();
  private readonly counters = new WeakMap<Scope, number>();
  /**
   * Keys and other typed input, in order: each written (or not) once it and all before it are settled. A key
   * for a page that routes first is offered (its `ie` sent) only once every key before it is settled or is
   * already with the same program, so the program never types a key ahead of one the terminal still holds.
   */
  private readonly typedQueue: TypedEntry[] = [];

  private pointer: { x: number; y: number } | null = null;
  private outlined: InputPage | null = null;
  private disposed = false;

  constructor(private readonly io: PageInputIO, private readonly clock: Clock) {}

  // ---- pages ----------------------------------------------------------------

  add(page: InputPage): void {
    if (this.disposed) return;
    this.pages.push(page);
    const state: PageState = {
      timeouts: 0, skip: false, skippedAt: 0, moving: false, nextMove: null, wheeling: false, nextWheel: null, placed: false, quietUntil: null,
    };
    this.states.set(page, state);
    if (this.io.atStream) this.io.atStream(() => { state.placed = true; });
    else state.placed = true;
    this.refresh();
  }

  /** The page ended, froze or was removed: what it was offered is settled as not claimed (RFC 7.4). */
  remove(page: InputPage): void {
    const at = this.pages.indexOf(page);
    if (at < 0) return;
    this.pages.splice(at, 1);
    this.states.delete(page);
    for (const offer of this.offersOf(page)) {
      if (offer.routed && offer.stage !== 'held') this.answerProgram(offer, 't');
      // A routed offer still held never reached the program: nothing typed is lost, the terminal types it.
      this.finish(offer, { claimed: false, focus: false, route: 'p', unsent: offer.stage === 'held' });
    }
    this.refresh();
  }

  /** The page's handlers changed (`_handlers`), or it was replaced: offer it again, and look again for the key page. */
  handlersChanged(page: InputPage): void {
    const state = this.states.get(page);
    if (state) {
      state.skip = false;
      state.timeouts = 0;
    }
    this.refresh();
  }

  /** What happens to an event of `kind` over `page` (see Mode). */
  mode(page: InputPage, kind: InputKind): Mode {
    const config = page.config();
    if (config.focus === 'm' || !page.live() || !this.states.has(page)) return 'today';
    if (!config.accepts.has(kind)) return 'terminal';
    // A page that stopped answering is offered nothing, and given nothing either: never the keyboard. INPUT_SKIP_MS
    // later it is offered events again (a page busy while it loaded is back without registering again); one more
    // offer it leaves unanswered skips it again.
    const state = this.states.get(page)!;
    if (state.skip && this.clock.now() - state.skippedAt >= INPUT_SKIP_MS) {
      state.skip = false;
      state.timeouts = INPUT_TIMEOUTS_IN_A_ROW - 1;
    }
    if (state.skip) return 'terminal';
    const handlers = page.handlers();
    const has = kind === 'k' ? handlers.key : kind === 'w' ? handlers.wheel : handlers.pointer;
    return has ? 'offer' : 'today';
  }

  /**
   * Where the pointer is over the pane (client pixels), or null once it has left: it picks the key page. The
   * outline moves at the next refresh unless `now` (a pane calls refresh at most once a frame for moves).
   */
  pointerAt(point: { x: number; y: number } | null, now = true): void {
    this.pointer = point;
    if (now) this.refresh();
  }

  /**
   * The pane's key page (RFC 7.4): among first-focus pages of live handshake scopes that take keys, the one
   * under the pointer, else the newest on screen.
   */
  keyPage(): InputPage | null {
    // A page with the keyboard (modal focus) has the keys natively: no first-focus page is offered them.
    if (this.pages.some((p) => p.live() && p.hasKeyboard())) return null;
    const heard = (p: InputPage) => {
      const quiet = this.states.get(p)?.quietUntil;
      return quiet === null || quiet === undefined || p.scope.deadline > quiet;
    };
    const takes = this.pages.filter((p) => p.scope.handshake && heard(p) && this.mode(p, 'k') === 'offer');
    if (this.pointer) {
      const { x, y } = this.pointer;
      const under = takes.filter((p) => p.under(x, y));
      if (under.length) return under[under.length - 1]!;
    }
    const shown = takes.filter((p) => p.onScreen());
    return shown.length ? shown[shown.length - 1]! : null;
  }

  /**
   * The pane's shell marked a prompt: a program whose page is still live may have ended without a word (a crash,
   * a kill), so its pages are offered no keys until its scope is heard from again (its next heartbeat).
   */
  promptMark(): void {
    // Only pages the stream had reached before the mark: a page made after it (its program started at that
    // prompt) is not concerned, whenever xterm parses the mark.
    for (const [page, state] of this.states) if (state.placed) state.quietUntil = page.scope.deadline;
    this.refresh();
  }

  /** Look again for the key page, and move its outline (pages, handlers, the pointer or the screen changed). */
  refresh(): void {
    if (this.disposed) return;
    const page = this.keyPage();
    if (page === this.outlined) return;
    this.outlined?.outline(false);
    page?.outline(true);
    this.outlined = page;
  }

  // ---- typed input ------------------------------------------------------------

  /**
   * Input xterm would write to the PTY. A key (`key` given) goes to the key page first, if there is one; all
   * else is typed, in order behind any key still offered (RFC 7.4: keys are settled in order, per pane).
   * `extra.typed` is what the key's program is told was typed when that is not `data`: a key ConPTY gets as
   * win32-input-mode, which the program reads as ConPTY makes it, its legacy bytes. `extra.follows`: written
   * only if that was (a release after its press).
   */
  typed(data: string, key: KeyInfo | null, extra: TypedExtra = {}): TypedTicket {
    const found = key && !this.disposed ? this.keyPage() : null;
    // The signal keys go to no page whose program keeps them for the system (sk=0): they are its tty's.
    const page = found && key && (found.config().signalKeys || !isSignalKey(data, key)) ? found : null;
    // A key the terminal does itself writes nothing: it holds back no routed key (startTyped).
    const own = extra.instead ? { instead: extra.instead, textless: true } : {};
    if (!page || !key) {
      const settled: TypedEntry = {
        data, settled: true, write: true, ...(extra.follows ? { follows: extra.follows } : {}), ...(extra.textless ? { textless: true } : {}), ...own,
      };
      this.typedQueue.push(settled);
      this.flushTyped();
      return settled;
    }
    const entry: TypedEntry = { data, settled: false, write: false, ...own };
    this.typedQueue.push(entry);
    const routed = page.config().routed;
    const offer = () => this.offer(page, 'k', { ...key, typed: (typeof extra.typed === 'function' ? extra.typed() : extra.typed) ?? data }, (verdict) => {
      entry.settled = true;
      // On the routed path the program has the key's bytes (ie), and its library types it; one the program
      // was never sent is the terminal's to type.
      // Ctrl+C is a key like any (RFC 7.4): on this path the program's library raises it if it is left.
      // A key the terminal does itself is done unless the page claimed it, whichever path it took.
      entry.write = (!routed || !!verdict.unsent || !!entry.instead) && !verdict.claimed && !verdict.focus;
      this.flushTyped();
    });
    if (!routed) {
      offer();
      return entry;
    }
    entry.start = offer;
    entry.scope = page.scope;
    this.startTyped();
    return entry;
  }

  private flushTyped(): void {
    while (this.typedQueue.length && this.typedQueue[0]!.settled) {
      const { data, write, follows, instead } = this.typedQueue.shift()!;
      if (write && (!follows || follows.write) && !this.disposed) {
        if (instead) instead();
        else this.io.writePty(data);
      }
    }
    this.startTyped();
  }

  /** Routed keys whose turn has come: every key before each is settled, or already with the same program. */
  private startTyped(): void {
    let blocking: Scope | null | undefined;  // undefined: nothing waits before; null: something the terminal holds
    for (const entry of this.typedQueue) {
      if (entry.start && !entry.started) {
        if (blocking === undefined || blocking === entry.scope) {
          entry.started = true;
          entry.start();
        } else {
          return;
        }
      }
      if (entry.settled) {
        // Bytes the terminal has still to write (a paste, IME text, a key a direct page left) hold back a later
        // routed key as an unsettled one does: the program must read them first.
        // Bytes that type nothing (a release, a modifier key's record) hold back nothing: the program reads no
        // text from them, so a routed key after them may go to its program first.
        if (entry.write && !entry.textless) blocking = null;
        continue;
      }
      if (entry.scope && entry.started) {
        if (blocking === undefined) blocking = entry.scope;
        else if (blocking !== entry.scope) blocking = null;
      } else {
        blocking = null;
      }
    }
  }

  // ---- offers ---------------------------------------------------------------

  /**
   * Offer `event` of `kind` to `page`; `settle` hears the verdict. Moves and wheel turns are coalesced: at most
   * one of each waits per page, and the newest move (or the wheel's total) goes when it is settled.
   */
  offer(page: InputPage, kind: InputKind, event: Record<string, unknown>, settle: Settle): void {
    const state = this.states.get(page);
    if (!state || this.disposed) {
      settle({ claimed: false, focus: false, route: 'p', unsent: true }, event);
      return;
    }
    // Pointer events reach the page in order: a move still waiting is dropped when a later pointer event comes
    // (enter, leave, a press or release), so the page never sees an older move after it.
    if ((kind === 'm' || kind === 'b') && event.type !== 'move') state.nextMove = null;
    if (kind === 'm' && event.type === 'move') {
      if (state.moving) {
        state.nextMove = { event, settle };
        return;
      }
      state.moving = true;
      this.start(page, kind, event, (v, e) => {
        state.moving = false;
        settle(v, e);
        const next = state.nextMove;
        state.nextMove = null;
        if (next) this.offerNext(page, state, 'm', next);
      });
      return;
    }
    if (kind === 'w') {
      if (state.wheeling) {
        const waiting = state.nextWheel;
        if (!waiting) {
          state.nextWheel = { event, settle };
          return;
        }
        // The page sees one turn of the total (of turns of one deltaMode); each turn's caller hears the verdict
        // and scrolls by its own amount if the page leaves it.
        const prev = waiting.event;
        const merged = prev.mode === event.mode
          ? { ...event, dx: Number(prev.dx ?? 0) + Number(event.dx ?? 0), dy: Number(prev.dy ?? 0) + Number(event.dy ?? 0) }
          : prev;
        const before = waiting.settle;
        state.nextWheel = { event: merged, settle: (v, e) => { before(v, e); settle(v, e); } };
        return;
      }
      state.wheeling = true;
      this.start(page, kind, event, (v, e) => {
        state.wheeling = false;
        settle(v, e);
        const next = state.nextWheel;
        state.nextWheel = null;
        if (next) this.offerNext(page, state, 'w', next);
      });
      return;
    }
    this.start(page, kind, event, settle);
  }

  /** A coalesced move or wheel turn whose turn has come; one whose page has gone is settled, never offered. */
  private offerNext(page: InputPage, state: PageState, kind: 'm' | 'w', next: { event: Record<string, unknown>; settle: Settle }): void {
    if (this.states.get(page) === state && !this.disposed) this.offer(page, kind, next.event, next.settle);
    else next.settle({ claimed: false, focus: false, route: 'p', unsent: true }, next.event);
  }

  private start(page: InputPage, kind: InputKind, event: Record<string, unknown>, settle: Settle): void {
    const scope = page.scope;
    const n = (this.counters.get(scope) ?? 0) + 1;
    this.counters.set(scope, n);
    const offer: Offer = { page, n, kind, event, routed: page.config().routed, stage: 'held', timer: null, settle };
    let map = this.offers.get(scope);
    if (!map) this.offers.set(scope, (map = new Map()));
    map.set(n, offer);
    if (!offer.routed) {
      this.toPage(offer);
      return;
    }
    if (this.waiting(scope) >= INPUT_WAITING_PER_SCOPE) {
      // Past the limit moves are dropped; keys and buttons wait their turn (held), nothing typed is lost.
      if (kind === 'm' && event.type === 'move') this.finish(offer, { claimed: false, focus: false, route: 'd' });
      return;
    }
    this.toProgram(offer);
  }

  /** Events waiting for an `ir` in `scope`. */
  private waiting(scope: Scope): number {
    let n = 0;
    for (const offer of this.offers.get(scope)?.values() ?? []) if (offer.stage === 'route') n++;
    return n;
  }

  private toProgram(offer: Offer): void {
    const { page } = offer;
    offer.stage = 'route';
    const keys: [string, KeyValue][] = [['k', page.scope.short ?? page.scope.key], [page.item, String(page.index)], ['n', String(offer.n)], ['t', offer.kind]];
    if (!this.io.send('ie', keys, encodeBase64Utf8(JSON.stringify(offer.event)), page.scope)) {
      // The scope is not live: nobody to route it. The console has it, as if the page were not there.
      this.finish(offer, { claimed: false, focus: false, route: 'c', unsent: true });
      return;
    }
    offer.timer = this.clock.setTimer(() => {
      offer.timer = null;
      if (offer.stage !== 'route') return;
      // No route in time: not offered, and the program told, so its library settles it (a key is typed).
      this.answerProgram(offer, 't');
      this.finish(offer, { claimed: false, focus: false, route: 'c' });
    }, INPUT_ROUTE_MS);
  }

  private toPage(offer: Offer): void {
    if (!offer.page.live() || !this.states.has(offer.page)) {
      if (offer.routed) this.answerProgram(offer, 't');
      this.finish(offer, { claimed: false, focus: false, route: 'p' });
      return;
    }
    offer.stage = 'page';
    offer.page.post({ name: '_offer', data: { n: offer.n, kind: offer.kind, event: offer.event } });
    offer.timer = this.clock.setTimer(() => {
      offer.timer = null;
      if (offer.stage !== 'page') return;
      const state = this.states.get(offer.page);
      if (state && ++state.timeouts >= INPUT_TIMEOUTS_IN_A_ROW && !state.skip) {
        state.skip = true;
        state.skippedAt = this.clock.now();
        this.refresh();
      }
      if (offer.routed) this.answerProgram(offer, 't');
      this.finish(offer, { claimed: false, focus: false, route: 'p' });
    }, INPUT_ANSWER_MS);
  }

  /** A page's `_answer`: `{n, claimed, focus}`. Only for an offer made to that page. */
  answer(page: InputPage, data: unknown): void {
    const d = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
    const state = this.states.get(page);
    if (!state) return;
    state.timeouts = 0;
    if (state.skip) {
      state.skip = false;
      this.refresh();
    }
    if (typeof d.n !== 'number') return;
    const offer = this.offers.get(page.scope)?.get(d.n);
    if (!offer || offer.page !== page || offer.stage !== 'page') return;
    this.clock.clearTimer(offer.timer);
    offer.timer = null;
    // Only a press may take modal focus, and only the user's own (the shield and the router offer no other).
    const focus = d.focus === true && offer.kind === 'b' && offer.event.type === 'down';
    const claimed = d.claimed === true && !focus;
    if (offer.routed) this.answerProgram(offer, claimed || focus ? 'y' : 'n');
    this.finish(offer, { claimed, focus, route: 'p' });
  }

  /** `ia` to the program: the page's answer to an event it routed to the page. */
  private answerProgram(offer: Offer, c: 'y' | 'n' | 't'): void {
    const scope = offer.page.scope;
    this.io.send('ia', [['k', scope.short ?? scope.key], ['n', String(offer.n)], ['c', c]], null, scope);
  }

  private finish(offer: Offer, verdict: Verdict): void {
    if (offer.stage === 'done') return;
    offer.stage = 'done';
    if (offer.timer !== null) this.clock.clearTimer(offer.timer);
    offer.timer = null;
    const scope = offer.page.scope;
    this.offers.get(scope)?.delete(offer.n);
    if (this.offers.get(scope)?.size === 0) this.offers.delete(scope);
    offer.settle(verdict, offer.event);
    this.release(scope);
  }

  /** Offers held past the waiting limit go to the program as room comes, in order. */
  private release(scope: Scope): void {
    const map = this.offers.get(scope);
    if (!map) return;
    for (const offer of [...map.values()].sort((a, b) => a.n - b.n)) {
      // An offer whose page has gone stays held: remove() settles it, unsent.
      if (offer.stage !== 'held' || !offer.routed || !this.states.has(offer.page)) continue;
      if (this.waiting(scope) >= INPUT_WAITING_PER_SCOPE) return;
      this.toProgram(offer);
    }
  }

  private offersOf(page: InputPage): Offer[] {
    return [...(this.offers.get(page.scope)?.values() ?? [])].filter((o) => o.page === page).sort((a, b) => a.n - b.n);
  }

  // ---- the program's routes (Handler) -----------------------------------------

  /** `ir;k;n=<a>[-<b>];r=<p|c|d>`: the program's route for one event, or a run of them. */
  handle(msg: DecodedMessage, scope: Scope): void {
    if (msg.cmd !== 'ir') return;
    const range = text(msg.keys.get('n'))?.match(/^(\d{1,10})(?:-(\d{1,10}))?$/);
    const r = text(msg.keys.get('r'));
    if (!range || (r !== 'p' && r !== 'c' && r !== 'd')) return;
    const first = decimal(range[1], 1, 2 ** 31 - 1);
    const last = range[2] === undefined ? first : decimal(range[2], 1, 2 ** 31 - 1);
    if (first === undefined || last === undefined || last < first) return;
    const map = this.offers.get(scope);
    if (!map) return;
    for (const offer of [...map.values()].sort((a, b) => a.n - b.n)) {
      if (offer.n < first || offer.n > last || offer.stage !== 'route') continue;
      this.clock.clearTimer(offer.timer);
      offer.timer = null;
      if (r === 'p') this.toPage(offer);
      else this.finish(offer, { claimed: false, focus: false, route: r });
    }
  }

  /** The scope ended: its waits end, nothing answered (it has no one to answer). */
  scopeEnded(scope: Scope): void {
    const map = this.offers.get(scope);
    if (!map) return;
    for (const offer of [...map.values()].sort((a, b) => a.n - b.n)) {
      this.finish(offer, { claimed: false, focus: false, route: 'p', unsent: offer.stage === 'held' });
    }
    this.offers.delete(scope);
  }

  dispose(): void {
    this.disposed = true;
    for (const map of this.offers.values()) for (const offer of map.values()) if (offer.timer !== null) this.clock.clearTimer(offer.timer);
    this.offers.clear();
    this.outlined?.outline(false);
    this.outlined = null;
    this.pages.length = 0;
    this.states.clear();
    this.typedQueue.length = 0;
  }
}
