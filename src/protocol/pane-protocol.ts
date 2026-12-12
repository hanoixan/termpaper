import type { ContentMode } from './content-mode';
import { BLOB_ID, BLOB_NAME, BlobCache } from '../canvas/blob-cache';
import { FrozenBudget } from '../canvas/frozen-budget';
import { base62Pattern } from './base62';
import { fnvHex } from './fnv';
import { metadataValues, PaneMetrics, requestedFlags, Subscriptions } from './metadata';
import { FROZEN_BYTES, SUBSCRIPTIONS_PER_SCOPE, X_BURST_SECONDS, X_BYTES_PER_SECOND, X_MESSAGES_PER_SECOND } from './limits';
import { PaneLivePages, Viewport, WindowLivePages, windowLivePages } from './live-pages';
import { inputParts, LIMITS, MultipartAssembler } from './multipart';
import { Consent, EndReason, Scope, ScopeRegistry, SHORT_ID, ShortIdSource } from './scopes';
import { OscParser, ParsedSegment } from './stream';
import { decimal, decodeBase64, encodeInput, gunzip, KeyValue, Message, parseBody, text } from './wire';
import { TokenBucket } from './x-rate';
import { errorKind, log, LogThrottle } from '../log';

export interface Clock {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

export const realClock: Clock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

export interface PaneIO {
  writeTerminal(data: Uint8Array): void;
  writePty(data: Uint8Array): void;
  metrics(): PaneMetrics;
  requestFrame(fn: () => void): void;
  /** Shows the consent bar; returns what removes it. */
  promptConsent(): (() => void) | void;
  /** Under Allow Page Content's Ignore: a program's content was not shown (its run's first), for the pane's notice. */
  contentIgnored?(): void;
  /**
   * Runs `fn` once the terminal has parsed everything written to it so far
   * (xterm: write('', fn)). Absent, `fn` runs at once.
   */
  atStream?(fn: () => void): void;
  /** The buffer shown, for ranking live pages (RFC 3.8); absent, no page is on screen. */
  viewport?(): Viewport | null;
  /**
   * Under the user's Deny, where a draw run the pane ignored starts and ends, at its place in the stream:
   * its letters print as text, and the rows it leaves blank can be deleted at the next prompt (collapse.ts).
   */
  deniedRun?(edge: 'start' | 'end'): void;
}

export type Route = 'reply' | Scope;

export interface DecodedMessage extends Message {
  /** The payload, Base64-decoded and gunzipped when `z` was set. */
  data: Uint8Array | null;
}

export interface Handler {
  readonly commands: readonly string[];
  /** A promise holds the pane's stream (its output and later messages) until it settles: backpressure (RFC 3.8). */
  handle(msg: DecodedMessage, scope: Scope): Promise<void> | void;
  scopeEnded(scope: Scope, reason: EndReason): void;
  dispose(): void;
}

export interface HandlerContext {
  send(cmd: string, keys: ReadonlyArray<readonly [string, KeyValue]>, payload: string | null, route: Route): boolean;
  /** An error reply (RFC 6.8), sent only to a handshake scope that asked for them; absent in some tests. */
  error?(scope: Scope, cmd: string, code: ErrorCode, keys?: ReadonlyArray<readonly [string, string]>): void;
  isLive(scope: Scope): boolean;
  /** The pane's blob cache (RFC 9.9). */
  readonly blobs: BlobCache;
  /** The pane's live pages, canvases and content together (RFC 3.8); absent, a handler keeps its own. */
  readonly pages?: PaneLivePages;
  /** The pane's frozen images, canvas and content stills together (RFC 3.8). */
  readonly frozen?: FrozenBudget;
}

/** How many programs' runs a pane remembers having told of under Ignore. */
const IGNORED_KEPT = 64;

/**
 * Commands that display something: ignored under consent n (RFC 6.7). Under p none is reached: the
 * stream waits for the user's answer from the message that raised the consent bar (consentHold).
 * Releasing and ending (cx, tx, e) are not here: content already shown stays
 * until it ends, so a program must still be able to end it.
 */
const DISPLAY = new Set(['c', 'cv', 'td', 'd', 'dr', 'bl', 'x']);

/** Subscription updates are coalesced to at most one round per this many ms (RFC 5.4). */
const SUBSCRIPTION_INTERVAL_MS = 50;

/** The error codes of `er` (RFC 6.8). */
export type ErrorCode = 'EINVAL' | 'ENOTSUP' | 'ENOENT' | 'EPERM';
/** The protocol's version and features, sent on every `mr` answering an `mq` (RFC 5.2, 5.3). */
const VERSION = '1';
const FEATURES = 'lf,cv,bl,ip,er';
/** The output-direction commands this terminal knows; another is answered ENOTSUP (RFC 6.8). */
const KNOWN = new Set(['mq', 'ms', 'sc', 'hb', 'c', 'cv', 'td', 'd', 'dr', 'cx', 'tx', 'bl', 'x', 'e', 'ir']);
const COMMAND_GRAMMAR = /^[a-z]{1,2}$/;

/** The command and `k` of a body, read before it is validated: what the chained hash and error replies need (RFC 6.5, 6.8). */
function rawHead(body: string): { cmd: string; k: string | undefined } {
  const colon = body.indexOf(':');
  const fields = (colon < 0 ? body : body.slice(0, colon)).split(';');
  // A key given twice takes its last value (RFC 3.1), as in parseBody: the hash and the dispatch name one scope.
  const k = [...fields].reverse().find((f) => f.startsWith('k='));
  return { cmd: fields[0] ?? '', k: k === undefined ? undefined : k.slice(2) };
}

/**
 * A metadata handle (`h` of mq and ms, RFC 5.1): 1–16 Base62 characters. The terminal echoes it into
 * stdin, so any other value gets no reply (RFC 11, "Replies reaching the wrong reader").
 */
const HANDLE = base62Pattern(1, 16);

/** The k that a scope's messages carry: its short id, or (output-only) its key. */
export function scopeK(scope: Scope): string {
  return scope.short ?? scope.key;
}

/** What happens to an item when it ends (RFC 8.5, 9.8): f freezes it to a still, r removes it. */
export type Lifetime = 'f' | 'r';

/** l on cv and c: r only for l=r; absent, f, any other value or a bare flag is f. */
export function parseLifetime(value: KeyValue | undefined): Lifetime {
  return value === 'r' ? 'r' : 'f';
}

/** How often each kind of failure a program causes is logged, at most, per pane. */
const FAILURE_LOG_MS = 60000;

/** The protocol for one pane: text to xterm, messages to scopes and handlers, replies to stdin. */
export class PaneProtocol implements HandlerContext {
  readonly scopes: ScopeRegistry;
  /** Blobs programs sent to this pane's canvases, by token and hash; lost when the pane closes (RFC 9.9). */
  readonly blobs = new BlobCache();
  /** Live canvases and content, under the limits of RFC 3.8; the window's panes share a total. */
  readonly pages: PaneLivePages;
  /** Frozen images, canvas and content stills together, under the pane's budget (RFC 3.8). */
  readonly frozen = new FrozenBudget(FROZEN_BYTES);
  private readonly parser = new OscParser();
  /** Blobs still arriving take room in the blob cache (RFC 3.8). */
  private readonly multipart = new MultipartAssembler(undefined, this.blobs);
  private readonly subs = new Subscriptions();
  private readonly handlers = new Map<string, Handler>();
  private chain: Promise<void> | null = null;
  private timer: unknown = null;
  private frameRequested = false;
  /** When the last round of subscription updates went (RFC 5.4). */
  private subsSentAt = -Infinity;
  private prompted = false;
  /** Removes the consent bar while one is shown. */
  private removePrompt: (() => void) | null = null;
  /** The pane is y because the user pressed Allow, not only because of the setting. */
  private allowedByUser = false;
  /** The pane is n because the user pressed Deny, not because of Ignore. */
  private deniedByUser = false;
  /** A draw run ignored under the user's Deny is open (deniedRun). */
  private deniedRunOpen = false;
  /** Settings' Allow Page Content (content-mode.ts). */
  private mode: ContentMode;
  /** Under Ignore, the programs' runs (their scopes' keys) whose ignored content the pane has told of. */
  private readonly ignoredTold = new Set<string>();
  private disposed = false;
  /** Replies dropped since the last log line (droppedReply), and when that line was written. */
  private repliesDropped = 0;
  private droppedLoggedAt = -Infinity;
  /** A program can send bad message after bad message: each kind of failure is logged once a minute (src/log.ts). */
  private readonly failures = new LogThrottle(FAILURE_LOG_MS);
  /** When the stream was held (held), or null while it runs. */
  private heldSince: number | null = null;
  /** Settles when the user answers the consent bar, or the pane is disposed (consentHold). */
  private answer: { settled: Promise<void>; settle: () => void } | null = null;
  /**
   * What was fed and not yet handled, in stream order, from `unhandledHead`: the head moves past an entry
   * once its step has settled, and the array is emptied whenever the stream has caught up, so handled
   * output is not kept. A pane carried to another window takes it along (heldOutput).
   */
  private unhandled: Unhandled[] = [];
  /**
   * The read being fed, while its segments are handled at once: the replies they make wait for the read's
   * end, so a reply whose program ended behind it in the same read is dropped (`goneAfter`).
   */
  private feeding: { segments: ParsedSegment[]; index: number; replies: { ids: string[]; at: number; frames: Uint8Array[] }[] } | null = null;
  private unhandledHead = 0;
  /** The sc at the head of `unhandled` was handled, and raised the consent bar (consentHold). */
  private raisedBy: { segment: ParsedSegment; handshake: boolean } | null = null;
  /**
   * Handshake scopes opened ahead of the held output (openAtOnce), until the stream reaches the place
   * their sc had in it (its `opened` entry): changes of foreground queued before that do not concern them.
   */
  private readonly ahead = new Set<Scope>();
  /** `x` from programs, by messages and by bytes (RFC 3.8). */
  private readonly xMessages: TokenBucket;
  private readonly xBytes: TokenBucket;

  /** `shortIds`: random (RFC 6.3) unless a test passes its own. `window`: the window's live pages (this window's by default). */
  constructor(
    private readonly io: PaneIO,
    private readonly clock: Clock = realClock,
    consent: Consent = 'p',
    shortIds?: ShortIdSource,
    window: WindowLivePages | null = windowLivePages,
  ) {
    this.mode = consent === 'y' ? 'always' : consent === 'n' ? 'ignore' : 'ask';
    this.scopes = new ScopeRegistry(consent, (scope, reason) => this.scopeEnded(scope, reason), shortIds);
    this.pages = new PaneLivePages({ clock, window, viewport: () => this.io.viewport?.() ?? null });
    const now = clock.now();
    this.xMessages = new TokenBucket(X_MESSAGES_PER_SECOND, X_MESSAGES_PER_SECOND * X_BURST_SECONDS, now);
    this.xBytes = new TokenBucket(X_BYTES_PER_SECOND, X_BYTES_PER_SECOND * X_BURST_SECONDS, now);
  }

  addHandler(handler: Handler): void {
    for (const command of handler.commands) this.handlers.set(command, handler);
  }

  feed(bytes: Uint8Array): void {
    let segments: ParsedSegment[];
    try {
      segments = this.parser.parse(bytes);
    } catch (err) {
      // A parser fault must never wedge the pane: show this read as text and start afresh, so the
      // next read is parsed from a clean state.
      const kind = errorKind(err);
      this.failures.warn(`parser ${kind}`, '1533', 'the output parser was reset:', kind);
      this.parser.reset();
      segments = [{ kind: 'data', data: bytes.slice() }];
    }
    const feeding = { segments, index: 0, replies: [] as { ids: string[]; at: number; frames: Uint8Array[] }[] };
    this.feeding = feeding;
    try {
      for (const [i, segment] of segments.entries()) {
        feeding.index = i;
        // While the consent bar waits, mq, hb and a handshake sc are answered as they arrive (RFC 6.7): the
        // program is there to read the reply now, and may be gone, its reader the shell's, by the answer.
        if (segment.kind === 'osc' && this.awaitingAnswer() && this.answerAtOnce(segment.content, false)) continue;
        this.inOrder(segment, () => this.segment(segment));
      }
    } finally {
      this.feeding = null;
    }
    for (const reply of feeding.replies) {
      if (goneAfter(segments.slice(reply.at + 1), reply.ids)) this.droppedReply();
      else for (const frame of reply.frames) this.io.writePty(frame);
    }
  }

  /** A reply dropped: its program had ended. Logged once a minute at most. */
  private droppedReply(): void {
    this.repliesDropped++;
    const now = this.clock.now();
    if (now - this.droppedLoggedAt < FAILURE_LOG_MS) return;
    this.droppedLoggedAt = now;
    log.info('1533', `${this.repliesDropped} reply(s) to a program that had ended not sent (they would have reached the shell)`);
    this.repliesDropped = 0;
  }

  /** Runs `step` in stream order, keeping `entry` in `unhandled` until it has settled. */
  private inOrder(entry: Unhandled, step: () => Promise<void> | void): void {
    this.unhandled.push(entry);
    this.enqueue(() => {
      const done = () => {
        if (this.raisedBy?.segment === this.unhandled[this.unhandledHead]) this.raisedBy = null;
        this.unhandledHead++;
        // Emptied once caught up, and compacted now and then while a long queue drains, in linear time.
        if (this.unhandledHead === this.unhandled.length) {
          this.unhandled.length = 0;
          this.unhandledHead = 0;
        } else if (this.unhandledHead > 1024 && this.unhandledHead * 2 > this.unhandled.length) {
          this.unhandled.splice(0, this.unhandledHead);
          this.unhandledHead = 0;
        }
      };
      let pending: Promise<void> | void;
      try {
        pending = step();
      } catch (err) {
        done();
        throw err;
      }
      if (!pending) return done();
      return pending.finally(done);
    });
  }

  /**
   * An mq, hb or handshake sc, answered ahead of the held stream; true if `body` was one, handled (and so
   * not to be queued, or not to wait). `atHead`: it is the head of `unhandled`, reached in stream order,
   * rather than just read.
   */
  private answerAtOnce(body: string, atHead: boolean): boolean {
    if (!body.startsWith('mq') && !body.startsWith('hb') && !body.startsWith('sc')) return false;
    const msg = parseBody(body);
    if (!msg) return false;
    const now = this.clock.now();
    if (msg.cmd === 'mq') {
      this.metadataQuery(msg);
      return true;
    }
    if (msg.cmd === 'sc') return this.openAtOnce(msg, now, atHead);
    if (msg.cmd !== 'hb') return false;
    const k = text(msg.keys.get('k'));
    if (k === undefined) return true;
    // A scope the held output ends before the hb (its sc;x, or its program gone from the foreground) has
    // no program left to hear a reply: whatever reads stdin now would get it, so none is sent.
    const scope = this.scopes.find(k);
    if (scope?.handshake && this.endedInQueue(scope, atHead ? 1 : 0)) return true;
    this.heartbeat(k, now);
    return true;
  }

  /**
   * A handshake sc behind the consent bar opens its scope and is answered (cs=p) at once, as the sc that
   * raised the bar was: a program that gives up waiting for its sr would otherwise have it written, on the
   * answer, to whoever reads stdin then. It opens under the foreground group last queued, the one it came
   * under. One whose key the held output still opens or ends waits its turn.
   */
  private openAtOnce(msg: Message, now: number, atHead: boolean): boolean {
    const k = text(msg.keys.get('k'));
    if (k === undefined || msg.keys.get('h') !== true || msg.keys.get('x') === true) return false;
    // The bar is up, so the sc raises nothing and returns no hold. At the head, in stream order, it is
    // handled as ever. Ahead of held output nothing expires: deadlines move on when the hold ends (held).
    if (atHead) {
      this.multipart.expire(now);
      this.scopes.expire(now);
      this.openScope(msg, now);
      return true;
    }
    let foreground: number | undefined;
    for (let i = this.unhandledHead; i < this.unhandled.length; i++) {
      const entry = this.unhandled[i]!; // i < length
      if (entry.kind === 'foreground') foreground = entry.pgid;
      else if (entry.kind === 'osc' && entry !== this.raisedBy?.segment && entry.content.startsWith('sc')) {
        const queued = parseBody(entry.content);
        if (queued?.cmd === 'sc' && text(queued.keys.get('k')) === k) return false;
      }
    }
    const early: { foreground: number | undefined; opened?: Scope } = { foreground };
    this.openScope(msg, now, undefined, early);
    const scope = early.opened;
    if (scope) {
      // Its place in the stream: until the stream reaches it, the changes of foreground before it pass it by.
      this.ahead.add(scope);
      this.inOrder({ kind: 'opened', scope }, () => {
        this.ahead.delete(scope);
      });
    }
    return true;
  }

  /**
   * Whether the held output ends `scope`: its sc;x (by its short id), its key opened again, or a new
   * foreground process group. It looks from `skip` entries past the head, or, for a scope opened ahead of
   * the held output, from its place in it.
   */
  private endedInQueue(scope: Scope, skip = 0): boolean {
    let from = this.unhandledHead + skip;
    if (this.ahead.has(scope)) {
      for (let i = from; i < this.unhandled.length; i++) {
        const entry = this.unhandled[i]!; // i < length
        if (entry.kind === 'opened' && entry.scope === scope) from = i + 1;
      }
    }
    for (let i = from; i < this.unhandled.length; i++) {
      const entry = this.unhandled[i]!; // i < length
      if (entry === this.raisedBy?.segment) continue;
      if (entry.kind === 'foreground') {
        if (scope.foreground !== null && entry.pgid !== scope.foreground) return true;
      } else if (entry.kind === 'osc' && entry.content.startsWith('sc')) {
        const msg = parseBody(entry.content);
        if (msg?.cmd !== 'sc') continue;
        const k = text(msg.keys.get('k'));
        // A handshake scope is ended by its short id (6.4), and opened again by its key.
        if (msg.keys.get('x') === true ? k === scope.short : k === scope.key) return true;
      }
    }
    return false;
  }

  /**
   * The output fed and not yet handled, as it came (text, and messages framed again), or null if there is
   * none: what the consent bar holds (consentHold), or what a hold on the stream has still to reach. A pane
   * carried to another window feeds it to its new pane there, so it is neither lost nor shown without an Allow.
   */
  heldOutput(): Uint8Array | null {
    const parts: Uint8Array[] = [];
    const encoder = new TextEncoder();
    for (let i = this.unhandledHead; i < this.unhandled.length; i++) {
      const entry = this.unhandled[i]!; // i < length
      // A handshake sc already answered: the new pane answers the program's later messages as lapsed (RFC 6.5).
      if (entry === this.raisedBy?.segment && this.raisedBy.handshake) continue;
      // The new window's session reports its own foreground; a scope opened ahead is this pane's alone.
      if (entry.kind === 'foreground' || entry.kind === 'opened') continue;
      parts.push(entry.kind === 'data' ? entry.data : encoder.encode(`\x1b]1533;${entry.content}\x07`));
    }
    // A message still arriving, its start in the parser: the new pane's parser carries on from it.
    parts.push(this.parser.pending());
    const length = parts.reduce((n, part) => n + part.length, 0);
    if (length === 0) return null;
    const bytes = new Uint8Array(length);
    let at = 0;
    for (const part of parts) {
      bytes.set(part, at);
      at += part.length;
    }
    return bytes;
  }

  /**
   * Runs `fn` once everything fed so far has been handled: its text written
   * to the terminal and parsed by it (`atStream`), its messages handled. Not
   * after `dispose`.
   */
  afterFeed(fn: () => void): void {
    this.enqueue(() => {
      if (this.disposed) return;
      if (this.io.atStream) this.io.atStream(fn);
      else fn();
    });
  }

  resized(): void {
    if (this.frameRequested || this.disposed) return;
    this.frameRequested = true;
    const frame = () => {
      // The pane went while the round waited for its interval.
      if (this.disposed) return;
      this.io.requestFrame(() => {
        this.frameRequested = false;
        // The pane went before its frame: its terminal has no size to tell.
        if (this.disposed) return;
        const m = this.io.metrics();
        this.subsSentAt = this.clock.now();
        for (const change of this.subs.changed(m, this.scopes.consent)) {
          const scope = this.scopes.find(change.k);
          if (scope) this.send('mr', [['h', change.h], ['k', change.k], ...change.values], null, scope);
        }
      });
    };
    // At most one round of updates per SUBSCRIPTION_INTERVAL_MS, by time (RFC 5.4), and at a frame.
    const wait = this.subsSentAt + SUBSCRIPTION_INTERVAL_MS - this.clock.now();
    if (wait > 0) this.clock.setTimer(frame, wait);
    else frame();
  }

  /** The user's own Allow or Deny for this pane, to carry with it to another window; null if only the setting decided. */
  userConsent(): 'y' | 'n' | null {
    if (this.allowedByUser) return 'y';
    return this.deniedByUser && this.scopes.consent === 'n' ? 'n' : null;
  }

  /** The user's choice in the consent bar (or a test's). */
  setConsent(consent: Consent): void {
    this.allowedByUser = consent === 'y';
    this.deniedByUser = consent === 'n';
    this.applyConsent(consent);
  }

  /**
   * Settings' Allow Page Content, at start and on every settings change (content-mode.ts). Always makes the
   * pane y, Ignore n (a consent bar waiting goes, its held output handled as denied). Ask First sends a y or
   * n that came only from the setting back to p, and shows the consent bar at once if a program has a scope
   * open (a running program sends no new sc), else at the next sc; an answer from the bar stays for the
   * program's run. Content already shown stays until it ends.
   */
  setContentMode(mode: ContentMode): void {
    const was = this.mode;
    this.mode = mode;
    if (mode === 'always') {
      if (this.scopes.consent !== 'y') this.applyConsent('y');
    } else if (mode === 'ignore') {
      this.allowedByUser = false;
      this.deniedByUser = false;
      if (this.scopes.consent !== 'n') this.applyConsent('n');
    } else if (was !== 'ask') {
      this.allowedByUser = false;
      this.deniedByUser = false;
      this.applyConsent('p');
    }
  }

  private applyConsent(consent: Consent): void {
    this.scopes.consent = consent;
    if (consent !== 'n') this.endDeniedRun();
    if (consent === 'p') {
      this.prompted = false;
      if (this.scopes.hasOpen()) this.prompt();
    } else {
      this.dismissPrompt();
      this.answered();
    }
    this.resized();
  }

  /** A d the user denied: with t it starts a run, ending any open one; without, it ends the run. */
  private deniedDraw(starts: boolean): void {
    this.endDeniedRun();
    if (!starts) return;
    this.deniedRunOpen = true;
    this.io.deniedRun?.('start');
  }

  private endDeniedRun(): void {
    if (!this.deniedRunOpen) return;
    this.deniedRunOpen = false;
    this.io.deniedRun?.('end');
  }

  /** The stream's hold, for the output stall log (output-flow.ts). */
  describeHold(): string {
    const held = this.heldSince === null ? 'no' : `${Math.round(this.clock.now() - this.heldSince)} ms`;
    return `chain ${this.chain ? 'pending' : 'none'}, held ${held}, consent ${this.scopes.consent}${this.awaitingAnswer() ? ' (bar waiting)' : ''}, ` +
      `unhandled ${this.unhandled.length - this.unhandledHead}`;
  }

  /** The consent bar is shown and not yet answered: the stream waits for the user, on purpose. */
  awaitingAnswer(): boolean {
    return this.scopes.consent === 'p' && this.prompted && !this.disposed;
  }

  /**
   * The stream waits here for the user's answer to the consent bar (RFC 6.7): its text and messages
   * stay unparsed and unwritten, and are not acknowledged, so past OUTPUT_HIGH_WATER Rust stops reading
   * the pty and the program waits on its writes. Nothing is dropped. On y the held output is handled in
   * order, its content shown; on n its display messages are ignored and its text written.
   */
  private consentHold(): Promise<void> {
    if (!this.answer) {
      let settle: () => void = () => {};
      const settled = new Promise<void>((resolve) => { settle = resolve; });
      this.answer = { settled, settle };
    }
    return this.answer.settled;
  }

  private answered(): void {
    const answer = this.answer;
    this.answer = null;
    answer?.settle();
  }

  private prompt(): void {
    if (this.prompted) return;
    this.prompted = true;
    this.dismissPrompt(); // never two bars
    this.removePrompt = this.io.promptConsent() ?? null;
  }

  private dismissPrompt(): void {
    const remove = this.removePrompt;
    this.removePrompt = null;
    remove?.();
  }

  /**
   * A new foreground process group, at its place in the stream: output before it that is still held (the
   * consent bar, backpressure) is handled first, so a program that exits or stops meanwhile still has its
   * scope for it.
   */
  foregroundChanged(pgid: number): void {
    const apply = () => {
      if (this.disposed) return;
      this.scopes.setForeground(pgid, this.ahead);
      this.schedule();
    };
    if (this.chain) this.inOrder({ kind: 'foreground', pgid }, apply);
    else apply();
  }

  processExited(): void {
    this.scopes.endAll('exited');
    this.schedule();
  }

  /**
   * A shell prompt mark, called by xterm at the mark's place in the stream:
   * every output-only scope whose sc came before it ends (RFC 9.8).
   */
  promptMark(): void {
    if (this.disposed) return;
    this.endDeniedRun();
    this.scopes.promptMark();
    this.schedule();
  }

  dispose(): void {
    if (this.disposed) return;
    this.scopes.endAll('exited');
    this.disposed = true;
    this.dismissPrompt();
    // The held stream runs on, past a disposed pane: nothing is written, and the chain ends.
    this.answered();
    if (this.timer !== null) this.clock.clearTimer(this.timer);
    this.multipart.clear();
    this.blobs.clear();
    for (const handler of new Set(this.handlers.values())) handler.dispose();
    this.pages.dispose();
  }

  send(cmd: string, keys: ReadonlyArray<readonly [string, KeyValue]>, payload: string | null, route: Route): boolean {
    if (this.disposed) return false;
    if (route !== 'reply' && !this.scopes.isLive(route)) return false;
    // Over 64 KiB, in parts (RFC 3.5, 3.6): no frame the terminal writes is longer.
    const parts = inputParts(cmd, keys, payload);
    if (!parts) return false;
    const frames = parts.map((part) => encodeInput(cmd, part.keys, part.payload));
    if (route === 'reply') {
      // A reply for a program that has already ended (its sc;x, or the shell's next prompt, is behind the
      // message answered) would reach the shell as typed input: not sent. Held to the read's end while one
      // is fed; when the stream is backed up (the page busy, replies late), the segments queued behind tell.
      // Its scope as the program's sc;x names it: by k, or by the short id an sr gives it (s).
      const ids = keys.filter(([name, value]) => (name === 'k' || name === 's') && typeof value === 'string').map(([, value]) => value as string);
      const feeding = this.feeding;
      if (feeding) {
        feeding.replies.push({ ids, at: feeding.index, frames });
        return true;
      }
      const behind = this.unhandled.slice(this.unhandledHead + 1).filter((u): u is ParsedSegment => u.kind === 'data' || u.kind === 'osc');
      if (goneAfter(behind, ids)) {
        this.droppedReply();
        return true;
      }
    }
    for (const frame of frames) this.io.writePty(frame);
    return true;
  }

  isLive(scope: Scope): boolean {
    return this.scopes.isLive(scope);
  }

  /**
   * An error reply (RFC 6.8): only to a live handshake scope that asked for them on its sc (q=1). `cmd` is
   * named when it has the command grammar.
   */
  error(scope: Scope, cmd: string, code: ErrorCode, keys: ReadonlyArray<readonly [string, string]> = []): void {
    if (!scope.errors || !this.scopes.isLive(scope)) return;
    const c: [string, string][] = COMMAND_GRAMMAR.test(cmd) ? [['c', cmd]] : [];
    this.send('er', [['k', scope.short!], ...c, ...keys, ['e', code]], null, scope);
  }

  // ---- ordering -----------------------------------------------------------

  /** Run steps in order; once one is asynchronous, queue the rest behind it. */
  private enqueue(step: () => Promise<void> | void): void {
    // A step never rejects: a failed message is logged and the stream goes on.
    const warn = (err: unknown) => {
      const kind = errorKind(err);
      this.failures.warn(kind, '1533', 'a message failed:', kind);
    };
    const run = (): Promise<void> | void => {
      try {
        return step()?.catch(warn);
      } catch (err) {
        warn(err);
      }
    };
    const pending = this.chain ? this.chain.then(run) : run();
    if (!pending) return;
    const chain: Promise<void> = pending.then(() => {
      if (this.chain === chain) this.chain = null;
    });
    this.chain = chain;
  }

  private segment(segment: ParsedSegment): Promise<void> | void {
    if (this.disposed) return;
    if (segment.kind === 'data') {
      this.io.writeTerminal(segment.data);
      return;
    }
    // A message while the consent bar waits for its answer (one raised by the setting turned off under a
    // running program) waits with the stream behind it, but for those answered at once (feed): one that
    // was queued before the bar rose is answered as the stream reaches it.
    if (this.awaitingAnswer() && this.answerAtOnce(segment.content, true)) return;
    const handle = () => {
      const pending = this.message(segment.content, segment);
      return pending && this.held(pending);
    };
    // Deadlines move on by the time it waited before the message is handled, so its scope has not lapsed.
    if (this.awaitingAnswer()) return this.held(this.consentHold()).then(() => (this.disposed ? undefined : handle()));
    return handle();
  }

  /**
   * A message still being handled holds the stream (backpressure: the x rate, a page that has not loaded;
   * a gunzip; or the consent bar's answer). The program's later messages, its heartbeats among them, wait
   * behind it, so the time held does not count toward a lapse or a part timeout (RFC 3.8, 6.6): their
   * deadlines move on by it.
   */
  private held(pending: Promise<void>): Promise<void> {
    const since = this.clock.now();
    this.heldSince = since;
    const resume = () => {
      this.heldSince = null;
      const now = this.clock.now();
      this.scopes.postpone(since, now);
      this.multipart.postpone(now - since, since);
      this.schedule();
    };
    return pending.then(resume, (err) => {
      resume();
      throw err;
    });
  }

  // ---- messages -----------------------------------------------------------

  private message(body: string, segment?: ParsedSegment): Promise<void> | void {
    const now = this.clock.now();
    this.multipart.expire(now);
    this.scopes.expire(now);
    // Every message carrying a live short id is hashed before it is validated, malformed or not, but sc
    // and hb (RFC 6.5): the program hashes all it sends, so one bad message is no rebuild loop.
    const raw = rawHead(body);
    const live = raw.k === undefined ? undefined : this.scopes.live(raw.k);
    if (live && raw.cmd !== 'sc' && raw.cmd !== 'hb') this.scopes.hash(raw.k!, body);
    const msg = parseBody(body);
    if (!msg) {
      if (live) this.error(live, raw.cmd, 'EINVAL');
      return;
    }
    if (msg.cmd === 'mq') return this.metadataQuery(msg);
    if (msg.cmd === 'sc') return this.scopeCommand(msg, now, segment);
    const k = text(msg.keys.get('k'));
    if (k === undefined) return;
    if (msg.cmd === 'hb') return this.heartbeat(k, now);
    const scope = this.scopes.find(k);
    if (!scope) return;
    if (!KNOWN.has(msg.cmd)) return this.error(scope, msg.cmd, 'ENOTSUP');
    if (msg.cmd === 'ms') return this.subscribe(msg, scope);
    if (DISPLAY.has(msg.cmd) && this.scopes.consent !== 'y') {
      if (msg.cmd === 'd' && this.deniedByUser && this.scopes.consent === 'n') this.deniedDraw(msg.keys.has('t'));
      this.tellIgnored(scope);
      if (this.scopes.consent === 'n') this.error(scope, msg.cmd, 'EPERM');
      return;
    }
    const key = dispatchKey(msg);
    const handler = this.handlers.get(key);
    // No handler: an x or e naming neither or both of i and v is malformed; another, a mode this terminal lacks.
    if (!handler) return this.error(scope, msg.cmd, key === '' ? 'EINVAL' : 'ENOTSUP');
    if (msg.cmd === 'x') {
      // Past the x rate, the stream waits (and with it the pane's acknowledgments, so the PTY is read
      // more slowly) until the buckets refill: the program is slowed, and nothing is dropped (RFC 3.8).
      const wait = Math.max(this.xMessages.take(1, now), this.xBytes.take(msg.body.length, now));
      if (wait > 0) {
        return new Promise<void>((resolve) => this.clock.setTimer(resolve, wait)).then(() => {
          if (!this.disposed && this.scopes.find(k) === scope) return this.assemble(msg, scope, handler, k);
        });
      }
    }
    return this.assemble(msg, scope, handler, k);
  }

  private assemble(msg: Message, scope: Scope, handler: Handler, k: string): Promise<void> | void {
    const result = this.multipart.add(msg, this.clock.now());
    this.schedule();
    if (result.kind === 'refused') return this.refuse(result.message, scope);
    if (result.kind !== 'complete') return;
    const complete = result.message;
    if (complete.payload === null) return handler.handle({ ...complete, data: null }, scope);
    let bytes: Uint8Array;
    try {
      bytes = decodeBase64(complete.payload);
    } catch {
      return this.error(scope, complete.cmd, 'EINVAL');
    }
    if (complete.keys.get('z') !== true) return handler.handle({ ...complete, data: bytes }, scope);
    // Past the limit (on decompressed bytes, RFC 3.5), or not gzip, the message is malformed: EINVAL.
    // A blob's inflated bytes take room in the blob budget as they come out (RFC 3.8): none left, le.
    const blob = complete.cmd === 'bl';
    const limit = blob ? LIMITS.blob : LIMITS.assembled;
    let held = 0;
    let noRoom = false;
    const room = blob
      ? (n: number) => {
        if (!this.blobs.reserve(n)) {
          noRoom = true;
          throw new Error('no room in the blob budget');
        }
        held += n;
      }
      : undefined;
    const live = () => !this.disposed && this.scopes.find(k) === scope;
    return gunzip(bytes, limit, room).then(
      (data) => {
        // The handler reserves the blob's room itself.
        this.blobs.unreserve(held);
        held = 0;
        if (!live()) return;
        // The x rate counts inflated bytes too (RFC 3.8): what was sent compressed is charged for what it became.
        const wait = complete.cmd === 'x' ? this.xBytes.take(Math.max(0, data.length - complete.payload!.length), this.clock.now()) : 0;
        if (wait <= 0) return handler.handle({ ...complete, data }, scope);
        return new Promise<void>((resolve) => this.clock.setTimer(resolve, wait)).then(() => {
          if (live()) return handler.handle({ ...complete, data }, scope);
        });
      },
      (err: unknown) => {
        this.blobs.unreserve(held);
        held = 0;
        if (noRoom) {
          if (live()) this.refuse(complete, scope);
          return;
        }
        if (live()) this.error(scope, complete.cmd, 'EINVAL');
        throw err; // logged, throttled, by the stream (enqueue)
      },
    );
  }

  /**
   * A transfer turned away by a limit (RFC 3.8): le with the command and its routing keys, those of a blob
   * only when they pass their grammar (9.9). Not be: a program answers be once per blob, and a limit may pass.
   * Only a live handshake scope is told (send).
   */
  private refuse(msg: Message, scope: Scope): void {
    const keys: [string, KeyValue][] = [['k', scopeK(scope)], ['c', msg.cmd]];
    for (const key of ['i', 'v']) {
      const id = decimal(msg.keys.get(key), 0, 65535);
      if (id !== undefined) keys.push([key, String(id)]);
    }
    const name = text(msg.keys.get('n'));
    const hash = text(msg.keys.get('h'));
    if (msg.cmd === 'bl' && name !== undefined && BLOB_NAME.test(name)) keys.push(['n', name]);
    if (msg.cmd === 'bl' && hash !== undefined && BLOB_ID.test(hash)) keys.push(['h', hash]);
    this.send('le', keys, null, scope);
  }

  /** Returns the consent hold when this sc raised the consent bar: the stream after it waits for the answer. */
  private scopeCommand(msg: Message, now: number, segment?: ParsedSegment): Promise<void> | void {
    if (this.openScope(msg, now, segment)) return this.consentHold();
  }

  /**
   * An sc: opens or ends a scope, and answers a handshake. True if it raised the consent bar.
   * `early`: opened ahead of the held output (openAtOnce), under the foreground group last queued, if any.
   */
  private openScope(msg: Message, now: number, segment?: ParsedSegment, early?: { foreground: number | undefined; opened?: Scope }): boolean {
    const k = text(msg.keys.get('k'));
    if (k === undefined) return false;
    if (msg.keys.get('x') === true) {
      // By its short id, or by the key it opened with (RFC 6.2): a known key can end a scope already (6.1).
      const scope = this.scopes.find(k) ?? this.scopes.findByKey(k);
      if (scope) this.scopes.end(scope, 'ended');
      this.schedule();
      return false;
    }
    const raises = this.scopes.consent === 'p' && !this.prompted;
    if (this.scopes.consent === 'p') this.prompt();
    const handshake = msg.keys.get('h') === true;
    // bc names the program's blob cache: handshake scopes only, and a malformed one is left out (RFC 6.2).
    const bc = text(msg.keys.get('bc'));
    const token = handshake && bc !== undefined && BLOB_ID.test(bc) ? bc : undefined;
    // q=1 (or q=0): the program asks for error replies (RFC 6.8); handshake scopes only.
    const q = text(msg.keys.get('q'));
    const errors = handshake && (q === '0' || q === '1');
    const result = this.scopes.open(k, handshake, msg.body, now, token, early?.foreground, errors);
    if (early && result.kind === 'opened') early.opened = result.scope;
    // A handshake is a program that shows content: under Ignore it is refused, answered cs=n (and a
    // program that heeds it sends none), so the pane says so at its sc, once for its key (its run).
    if (handshake && result.kind === 'refused' && this.scopes.consent === 'n') this.tellIgnored(k);
    this.schedule();
    if (!handshake && result.kind === 'opened') {
      const scope = result.scope;
      // Armed at its place in the stream: a prompt mark xterm has still to parse, but which came
      // before this sc, must not end it.
      if (this.io.atStream) this.io.atStream(() => this.scopes.arm(scope));
      else this.scopes.arm(scope);
    }
    // An sc released from the hold whose program has gone since (output after it ends its scope) is not
    // answered: whatever reads stdin now would get the reply.
    const gone = !early && result.kind === 'opened' && handshake && this.endedInQueue(result.scope, 1);
    if (handshake && result.kind !== 'malformed' && !gone) this.handshakeReply(k, result, token);
    if (!raises || !this.awaitingAnswer()) return false;
    // Handled as ever (the scope opened, a handshake answered cs=p); what follows waits for the answer.
    if (segment) this.raisedBy = { segment, handshake };
    return true;
  }

  /**
   * Under Ignore, the pane's notice that a program's content is not shown: once for its run, its scope's key
   * (the last IGNORED_KEPT runs remembered).
   */
  private tellIgnored(key: Scope | string): void {
    const k = typeof key === 'string' ? key : key.key;
    if (this.mode !== 'ignore' || this.ignoredTold.has(k)) return;
    this.ignoredTold.add(k);
    if (this.ignoredTold.size > IGNORED_KEPT) this.ignoredTold.delete(this.ignoredTold.values().next().value!);
    this.io.contentIgnored?.();
  }

  private handshakeReply(k: string, result: { kind: 'opened'; scope: Scope } | { kind: 'refused' }, token: string | undefined): void {
    const cs: [string, string] = ['cs', this.scopes.consent];
    if (result.kind === 'refused') {
      this.send('sr', [['k', k], cs], null, 'reply');
      return;
    }
    const keys: [string, KeyValue][] = [['k', k], ['s', result.scope.short!], cs];
    // What the terminal still holds under the token, so a rebuild sends references (RFC 6.3).
    const held = token ? this.blobs.held(token) : [];
    if (held.length) keys.push(['bh', held.join(',')]);
    this.send('sr', keys, null, 'reply');
  }

  private heartbeat(k: string, now: number): void {
    // Only a k of the short id grammar is answered: anything else may be text a displayed file chose,
    // and the reply would carry it to whoever reads stdin (RFC 11.1). A short id this pane never issued
    // is answered as lapsed: a torn-off or adopted tab has a new pane protocol on the same PTY, and the
    // running program must hear that it has to rebuild (RFC 6.5).
    if (!SHORT_ID.test(k)) return;
    const scope = this.scopes.heartbeat(k, now);
    this.schedule();
    if (!scope) {
      this.send('hr', [['k', k]], null, 'reply');
      return;
    }
    this.send('hr', [['k', k], ['y', true], ['f', fnvHex(scope.hash)], ['cs', this.scopes.consent]], null, 'reply');
  }

  private metadataQuery(msg: Message): void {
    const h = text(msg.keys.get('h'));
    if (h === undefined || !HANDLE.test(h)) return;
    const values = metadataValues(requestedFlags(msg.keys), this.io.metrics(), this.scopes.consent);
    this.send('mr', [['h', h], ['v', VERSION], ['f', FEATURES], ...values], null, 'reply');
  }

  private subscribe(msg: Message, scope: Scope): void {
    const h = text(msg.keys.get('h'));
    if (h === undefined || !HANDLE.test(h) || !scope.handshake) return;
    const flags = requestedFlags(msg.keys);
    // A new handle past the scope's subscriptions is refused (RFC 3.8).
    if (flags.length && !this.subs.has(scope.short!, h) && this.subs.count(scope.short!) >= SUBSCRIPTIONS_PER_SCOPE) {
      this.send('le', [['k', scope.short!], ['c', 'ms'], ['h', h]], null, scope);
      return;
    }
    const values = this.subs.set(scope.short!, h, flags, this.io.metrics(), this.scopes.consent);
    if (values) this.send('mr', [['h', h], ['k', scope.short!], ...values], null, scope);
  }

  // ---- scope ends and timers ----------------------------------------------

  private scopeEnded(scope: Scope, reason: EndReason): void {
    const k = scopeK(scope);
    this.multipart.dropScope(k);
    this.subs.dropScope(k);
    for (const handler of new Set(this.handlers.values())) handler.scopeEnded(scope, reason);
    // Ask First asks once each time a program runs: its run over (no program's scope still open), the
    // bar's answer goes with it, and the next run's first content asks again.
    if (this.mode === 'ask' && this.scopes.consent !== 'p' && !this.scopes.hasOpen()) {
      this.allowedByUser = false;
      this.deniedByUser = false;
      this.applyConsent('p');
    }
  }

  /** One timer per pane, set to the nearest deadline. */
  private schedule(): void {
    if (this.disposed) return;
    if (this.timer !== null) this.clock.clearTimer(this.timer);
    this.timer = null;
    const deadlines = [this.scopes.nextDeadline(), this.multipart.nextDeadline()].filter(
      (d): d is number => d !== undefined && Number.isFinite(d),
    );
    if (deadlines.length === 0) return;
    const at = Math.min(...deadlines);
    this.timer = this.clock.setTimer(() => {
      this.timer = null;
      // While the stream is held, deadlines wait: they are moved on when it resumes (held).
      if (this.heldSince !== null) return;
      const now = this.clock.now();
      this.multipart.expire(now);
      this.scopes.expire(now);
      this.schedule();
    }, Math.max(0, at - this.clock.now()));
  }
}

/**
 * What `unhandled` holds: output, the foreground changes that came among it, and the places of handshake
 * scs answered ahead of it (openAtOnce).
 */
type Unhandled = ParsedSegment | { kind: 'foreground'; pgid: number } | { kind: 'opened'; scope: Scope };

/** The prompt marks a shell prints at its prompt (OSC 133;A, OSC 7, OSC 9;9): the program before it has ended. */
const PROMPT_MARKS = ['\x1b]133;A', '\x1b]7;', '\x1b]9;9;'].map((m) => new TextEncoder().encode(m));

function holds(data: Uint8Array, mark: Uint8Array): boolean {
  outer: for (let i = 0; i + mark.length <= data.length; i++) {
    for (let j = 0; j < mark.length; j++) if (data[i + j] !== mark[j]) continue outer;
    return true;
  }
  return false;
}

/**
 * Whether the program a reply is for has ended in `behind`, the stream after the message it answers: its
 * scope's sc;x (by one of the reply's `ids`: its k, or the short id an sr gives), or the shell's next prompt
 * mark.
 */
function goneAfter(behind: readonly ParsedSegment[], ids: readonly string[]): boolean {
  for (const segment of behind) {
    if (segment.kind === 'data') {
      if (PROMPT_MARKS.some((mark) => holds(segment.data, mark))) return true;
      continue;
    }
    const msg = parseBody(segment.content);
    const k = msg?.keys.get('k');
    if (msg?.cmd === 'sc' && typeof k === 'string' && ids.includes(k) && msg.keys.has('x')) return true;
  }
  return false;
}

/** x and e are dispatched by their item key: exactly one of i or v. */
function dispatchKey(msg: Message): string {
  if (msg.cmd !== 'x' && msg.cmd !== 'e') return msg.cmd;
  const i = msg.keys.has('i');
  const v = msg.keys.has('v');
  if (i === v) return '';
  return `${msg.cmd}:${i ? 'i' : 'v'}`;
}
