import { BASE62_DIGITS, base62Pattern, encodeBase62 } from './base62';
import { FNV_BASIS, Fnv64, fnvUpdate } from './fnv';
import { SCOPES_PER_PANE } from './limits';

export type Consent = 'y' | 'n' | 'p';
export type EndReason = 'ended' | 'lapsed' | 'reopened' | 'exited' | 'prompt';

/**
 * A handshake scope lapses this long after it opened or after its last hb (RFC 6.6).
 * @internal Exported for its tests.
 */
export const LAPSE_MS = 6000;
/** Termpaper's short ids are 5 Base62 characters, so there are 62^5 of them. */
const SHORT_ID_LENGTH = 5;
const MAX_SHORT_IDS = 916_132_832;
/** Draws from the id source before a handshake is refused rather than an id reused. */
const MAX_DRAWS = 64;

/** Where a pane's short ids come from: random by default; tests may pass their own. */
export type ShortIdSource = () => string;

/**
 * A short id source for tests and the self-test, which name scopes by fixed ids: the given ids in
 * order, then 1, 2, 3 … in Base62. Termpaper itself issues random ids (randomShortId).
 */
export function countingShortIds(...ids: string[]): ShortIdSource {
  let n = 0;
  return () => ids.shift() ?? encodeBase62(++n);
}

/**
 * A random short id: 5 Base62 characters from crypto.getRandomValues (RFC 6.3). Bytes of 248 and
 * up are drawn again, so each character is uniform over the 62.
 * @internal Exported for its tests.
 */
export function randomShortId(): string {
  let id = '';
  const bytes = new Uint8Array(16);
  while (id.length < SHORT_ID_LENGTH) {
    crypto.getRandomValues(bytes);
    for (const b of bytes) {
      if (b >= 248) continue;
      id += BASE62_DIGITS[b % 62];
      if (id.length === SHORT_ID_LENGTH) break;
    }
  }
  return id;
}

const KEY = base62Pattern(6);
/** A short id's grammar (RFC 6.3): 1–5 Base62 characters. */
export const SHORT_ID = base62Pattern(1, SHORT_ID_LENGTH);

export interface Scope {
  readonly key: string;
  readonly short: string | null;
  readonly handshake: boolean;
  hash: Fnv64;
  deadline: number;
  /** Unix: the PTY's foreground process group when the scope opened. */
  readonly foreground: number | null;
  /** The program's blob cache token (bc, RFC 6.2). Handshake scopes only. */
  readonly cacheToken?: string;
  /** Handshake: the program asked for error replies (`q=1` on its sc, RFC 6.8). */
  readonly errors?: boolean;
  /** Handshake: when it opened or last heartbeat. */
  beatAt?: number;
  /**
   * Output-only: the terminal has parsed the scope's sc, so a prompt mark later
   * in the stream ends it (RFC 9.8). A mark parsed before it never does.
   */
  armed?: boolean;
}

type OpenResult = { kind: 'opened'; scope: Scope } | { kind: 'refused' } | { kind: 'malformed' };

/** One pane's scopes (RFC 6). */
export class ScopeRegistry {
  consent: Consent;
  private foreground: number | null = null;
  private readonly byKey = new Map<string, Scope>();
  private readonly byShort = new Map<string, Scope>();
  /**
   * Every short id this pane has issued, live or not: none is issued twice in the pane's life.
   */
  private readonly issued = new Set<string>();

  constructor(
    consent: Consent,
    private readonly onEnd: (scope: Scope, reason: EndReason) => void,
    private readonly shortIds: ShortIdSource = randomShortId,
  ) {
    this.consent = consent;
  }

  /** A short id never issued in this pane, or undefined if none could be drawn. */
  private drawShort(): string | undefined {
    if (this.issued.size >= MAX_SHORT_IDS) return undefined;
    for (let i = 0; i < MAX_DRAWS; i++) {
      const id = this.shortIds();
      if (SHORT_ID.test(id) && !this.issued.has(id)) return id;
    }
    return undefined;
  }

  /** `foreground`: the group it opens under, when not the last one set (an sc answered ahead of held output). */
  open(key: string, handshake: boolean, body: string, now: number, cacheToken?: string, foreground = this.foreground, errors = false): OpenResult {
    if (!KEY.test(key)) return { kind: 'malformed' };
    const old = this.byKey.get(key);
    if (old) this.end(old, 'reopened');
    // Past the pane's open scopes, the oldest output-only one ends to make room: it may linger forever
    // where no prompt mark comes (RFC 3.8). Only when all are handshake scopes, which lapse, is the new one
    // refused: a handshake hears an sr without s.
    if (this.byKey.size >= SCOPES_PER_PANE) {
      const oldest = [...this.byKey.values()].find((s) => !s.handshake);
      if (!oldest) return { kind: 'refused' };
      this.end(oldest, 'ended');
    }
    if (!handshake) {
      const scope: Scope = { key, short: null, handshake: false, hash: FNV_BASIS, deadline: Infinity, foreground: null };
      this.byKey.set(key, scope);
      return { kind: 'opened', scope };
    }
    const short = this.consent === 'n' ? undefined : this.drawShort();
    if (short === undefined) return { kind: 'refused' };
    const scope: Scope = {
      key,
      short,
      handshake: true,
      hash: fnvUpdate(FNV_BASIS, body),
      deadline: now + LAPSE_MS,
      beatAt: now,
      foreground,
      cacheToken,
      errors,
    };
    this.byKey.set(key, scope);
    this.byShort.set(scope.short!, scope);
    this.issued.add(scope.short!);
    return { kind: 'opened', scope };
  }

  find(k: string): Scope | undefined {
    const live = this.byShort.get(k);
    if (live) return live;
    const outputOnly = this.byKey.get(k);
    return outputOnly && !outputOnly.handshake ? outputOnly : undefined;
  }

  /** The scope opened with full key `key`, handshake or output-only: `sc;k=<key>;x` ends either (RFC 6.2). */
  findByKey(key: string): Scope | undefined {
    return this.byKey.get(key);
  }

  /** The live handshake scope with short id `k`, which every message carrying it is hashed into (RFC 6.5). */
  live(k: string): Scope | undefined {
    return this.byShort.get(k);
  }

  /** Whether any scope, handshake or output-only, is open. */
  hasOpen(): boolean {
    return this.byKey.size > 0;
  }

  isLive(scope: Scope): boolean {
    return scope.handshake && scope.short !== null && this.byShort.get(scope.short) === scope;
  }

  hash(k: string, body: string): void {
    const scope = this.byShort.get(k);
    if (scope) scope.hash = fnvUpdate(scope.hash, body);
  }

  heartbeat(k: string, now: number): Scope | undefined {
    const scope = this.byShort.get(k);
    if (scope) {
      scope.deadline = now + LAPSE_MS;
      scope.beatAt = now;
    }
    return scope;
  }

  /** The terminal has parsed the scope's sc (PaneIO.atStream). */
  arm(scope: Scope): void {
    scope.armed = true;
  }

  /** A shell prompt mark: the foreground program is done, so its output-only scopes end (RFC 9.8). */
  promptMark(): void {
    for (const scope of [...this.byKey.values()]) if (!scope.handshake && scope.armed) this.end(scope, 'prompt');
  }

  end(scope: Scope, reason: EndReason): void {
    if (this.byKey.get(scope.key) === scope) this.byKey.delete(scope.key);
    if (scope.short !== null && this.byShort.get(scope.short) === scope) this.byShort.delete(scope.short);
    this.onEnd(scope, reason);
  }

  /**
   * The stream was held from `since` to `now` (RFC 3.8): a heartbeat could be waiting in it, so no scope
   * lapses for that time. A scope heard from meanwhile (one answered ahead of the held output, RFC 6.7)
   * gets only the time since.
   */
  postpone(since: number, now: number): void {
    for (const scope of this.byShort.values()) scope.deadline += now - Math.max(since, scope.beatAt ?? since);
  }

  expire(now: number): void {
    for (const scope of [...this.byShort.values()]) if (scope.deadline <= now) this.end(scope, 'lapsed');
  }

  /** `ahead`: scopes opened ahead of this change's place in the stream, which it does not concern. */
  setForeground(pgid: number, ahead?: ReadonlySet<Scope>): void {
    this.foreground = pgid;
    for (const scope of [...this.byShort.values()]) {
      if (ahead?.has(scope)) continue;
      if (scope.foreground !== null && scope.foreground !== pgid) this.end(scope, 'lapsed');
    }
  }

  nextDeadline(): number | undefined {
    let next: number | undefined;
    for (const scope of this.byShort.values()) if (next === undefined || scope.deadline < next) next = scope.deadline;
    return next;
  }

  endAll(reason: EndReason): void {
    for (const scope of [...this.byKey.values()]) this.end(scope, reason);
  }
}
