import { encodeBase62 } from './base62';
import { FNV_BASIS, Fnv64, fnvUpdate } from './fnv';

export type Consent = 'y' | 'n' | 'p';
export type EndReason = 'ended' | 'lapsed' | 'reopened' | 'exited' | 'prompt';

/** A handshake scope lapses this long after it opened or after its last hb (RFC 6.6). */
export const LAPSE_MS = 6000;
/** Short ids are 1–5 Base62 characters: 1 … 62^5 − 1. */
export const MAX_SHORT_IDS = 916_132_831;

const KEY = /^[0-9A-Za-z]{6}$/;
/** A short id's grammar (RFC 6.3): 1–5 Base62 characters. */
export const SHORT_ID = /^[0-9A-Za-z]{1,5}$/;

export interface Scope {
  readonly key: string;
  readonly short: string | null;
  readonly handshake: boolean;
  hash: Fnv64;
  deadline: number;
  /** Unix: the PTY's foreground process group when the scope opened. */
  readonly foreground: number | null;
  /** The program's blob cache token (bc, spec 1.1). Handshake scopes only. */
  readonly cacheToken?: string;
  /**
   * Output-only: the terminal has parsed the scope's sc, so a prompt mark later
   * in the stream ends it (spec 1.3). A mark parsed before it never does.
   */
  armed?: boolean;
}

export type OpenResult = { kind: 'opened'; scope: Scope } | { kind: 'refused' } | { kind: 'malformed' };

/** One pane's scopes (RFC 6). */
export class ScopeRegistry {
  consent: Consent;
  private foreground: number | null = null;
  private byKey = new Map<string, Scope>();
  private byShort = new Map<string, Scope>();
  private nextShort = 1;
  /** Every short id this pane has issued, live or not: an hb is answered only for one of these. */
  private issued = new Set<string>();

  constructor(consent: Consent, private onEnd: (scope: Scope, reason: EndReason) => void) {
    this.consent = consent;
  }

  open(key: string, handshake: boolean, body: string, now: number, cacheToken?: string): OpenResult {
    if (!KEY.test(key)) return { kind: 'malformed' };
    const old = this.byKey.get(key);
    if (old) this.end(old, 'reopened');
    if (!handshake) {
      const scope: Scope = { key, short: null, handshake: false, hash: FNV_BASIS, deadline: Infinity, foreground: null };
      this.byKey.set(key, scope);
      return { kind: 'opened', scope };
    }
    if (this.consent === 'n' || this.nextShort > MAX_SHORT_IDS) return { kind: 'refused' };
    const scope: Scope = {
      key,
      short: encodeBase62(this.nextShort++),
      handshake: true,
      hash: fnvUpdate(FNV_BASIS, body),
      deadline: now + LAPSE_MS,
      foreground: this.foreground,
      cacheToken,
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

  /** Whether this pane has ever issued `k` as a short id (its scope may since have ended or lapsed). */
  wasIssued(k: string): boolean {
    return SHORT_ID.test(k) && this.issued.has(k);
  }

  heartbeat(k: string, now: number): Scope | undefined {
    const scope = this.byShort.get(k);
    if (scope) scope.deadline = now + LAPSE_MS;
    return scope;
  }

  /** The terminal has parsed the scope's sc (PaneIO.atStream). */
  arm(scope: Scope): void {
    scope.armed = true;
  }

  /** A shell prompt mark: the foreground program is done, so its output-only scopes end (spec 1.3). */
  promptMark(): void {
    for (const scope of [...this.byKey.values()]) if (!scope.handshake && scope.armed) this.end(scope, 'prompt');
  }

  end(scope: Scope, reason: EndReason): void {
    if (this.byKey.get(scope.key) === scope) this.byKey.delete(scope.key);
    if (scope.short !== null && this.byShort.get(scope.short) === scope) this.byShort.delete(scope.short);
    this.onEnd(scope, reason);
  }

  expire(now: number): void {
    for (const scope of [...this.byShort.values()]) if (scope.deadline <= now) this.end(scope, 'lapsed');
  }

  setForeground(pgid: number): void {
    this.foreground = pgid;
    for (const scope of [...this.byShort.values()]) {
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
