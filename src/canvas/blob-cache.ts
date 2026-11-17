/**
 * Blobs (RFC 9.9, spec 1.5). Each pane keeps the blobs programs sent, by cache
 * token and then by hash, so a rebuild can send references instead of data.
 * A blob delivered to a live page under a name is pinned and never evicted;
 * past the budget, unpinned blobs go least recently used first. The window's
 * panes share a total too (RFC 3.8): past it, the least recently used unpinned
 * blob of any pane goes. Blobs still arriving count against both.
 */
import { BLOB_BUDGET, WINDOW_BLOB_BUDGET } from '../protocol/limits';

/**
 * Hashes listed in an sr's bh at most: a terminal MAY leave some out (spec 1.2). 2048 × 23 characters
 * keeps the sr inside the 65,536 bytes a client must accept (RFC 3.5).
 * @internal Exported for its tests.
 */
export const MAX_LISTED = 2048;
/**
 * A blob name: 1 to 64 of 0-9 A-Z a-z . _ - (RFC 9.9). be and le echo it into stdin, so it may hold no
 * text a shell would act on (RFC 11, "Replies reaching the wrong reader").
 */
export const BLOB_NAME = /^[0-9A-Za-z._-]{1,64}$/;
/** A blob hash or a cache token: 128 bits in Base64url without padding. */
export const BLOB_ID = /^[A-Za-z0-9_-]{22}$/;

/** A blob's h: the first 16 bytes of the SHA-256 of its bytes, Base64url without padding (spec 1.3). */
export async function blobHash(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  let bin = '';
  for (const byte of digest.subarray(0, 16)) bin += String.fromCharCode(byte);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

interface CachedBlob {
  readonly token: string;
  readonly hash: string;
  readonly blob: Blob;
  readonly type: string;
}

const entryKey = (token: string, hash: string) => `${token}\u0000${hash}`;

/** Order of use across every cache of the window, so the window can tell which blob was used least recently. */
let uses = 0;

/**
 * The blob caches of one window's panes, under one total (RFC 3.8).
 * @internal Exported for its tests.
 */
export class WindowBlobs {
  private readonly caches = new Set<BlobCache>();

  constructor(readonly budget = WINDOW_BLOB_BUDGET) {}

  /** Bytes stored and reserved, across the window. */
  get bytes(): number {
    let n = 0;
    for (const cache of this.caches) n += cache.bytes + cache.reservedBytes;
    return n;
  }

  join(cache: BlobCache): void {
    this.caches.add(cache);
  }

  leave(cache: BlobCache): void {
    this.caches.delete(cache);
  }

  /** Whether `size` more bytes can fit once every unpinned blob of the window is gone. */
  fits(size: number): boolean {
    let reclaimable = 0;
    for (const cache of this.caches) reclaimable += cache.reclaimable();
    return size <= this.budget - this.bytes + reclaimable;
  }

  /** Evict unpinned blobs, least recently used of any pane first, until `size` more bytes fit. */
  makeRoom(size: number): void {
    while (this.budget - this.bytes < size) {
      let oldest: { cache: BlobCache; key: string; use: number } | undefined;
      for (const cache of this.caches) {
        const candidate = cache.oldestUnpinned();
        if (candidate && (!oldest || candidate.use < oldest.use)) oldest = { cache, ...candidate };
      }
      if (!oldest) return;
      oldest.cache.evict(oldest.key);
    }
  }
}

/** This window's (each window has its own webview, and so its own module instance). */
const windowBlobs = new WindowBlobs();

/** This window's blob storage, stored and reserved (renderer-health.ts). */
export function windowBlobBytes(): number {
  return windowBlobs.bytes;
}

export class BlobCache {
  /** In order of last use, oldest first. */
  private readonly entries = new Map<string, CachedBlob>();
  /** Each entry's place in the window's order of use. */
  private readonly lastUse = new Map<string, number>();
  /** holder (a canvas) → blob name → entry key. */
  private readonly pins = new Map<object, Map<string, string>>();
  private readonly pinCounts = new Map<string, number>();
  private used = 0;
  /** Bytes of blobs still arriving (RFC 3.8): room is kept for them. */
  private reserved = 0;

  /** `window`: the window's total, shared with its other panes (this window's by default); null for none. */
  constructor(private readonly budget = BLOB_BUDGET, private readonly window: WindowBlobs | null = windowBlobs) {}

  /** Bytes stored. */
  get bytes(): number {
    return this.used;
  }

  /** Bytes kept for blobs still arriving. */
  get reservedBytes(): number {
    return this.reserved;
  }

  /**
   * Keep room for `bytes` more of a blob still arriving, evicting unpinned
   * blobs (here first, then the window's least recently used) as needed.
   * False, and nothing evicted, when they cannot fit.
   */
  reserve(bytes: number): boolean {
    if (!this.makeRoom(bytes)) return false;
    this.reserved += bytes;
    return true;
  }

  /** The blob arrived, or was dropped: its room is no longer kept. */
  unreserve(bytes: number): void {
    this.reserved = Math.max(0, this.reserved - bytes);
    if (this.used + this.reserved === 0) this.window?.leave(this);
  }

  /** Bytes of unpinned blobs. */
  reclaimable(): number {
    let n = 0;
    for (const [key, entry] of this.entries) if (!this.pinCounts.get(key)) n += entry.blob.size;
    return n;
  }

  /** The least recently used unpinned blob, for the window to evict. */
  oldestUnpinned(): { key: string; use: number } | undefined {
    for (const key of this.entries.keys()) if (!this.pinCounts.get(key)) return { key, use: this.lastUse.get(key) ?? 0 };
    return undefined;
  }

  /** Evict one blob (the window's choice). */
  evict(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.lastUse.delete(key);
    this.used -= entry.blob.size;
  }

  /** Hashes held under `token`, most recently used first. Other tokens' blobs are never listed (spec 1.1). */
  held(token: string, max = MAX_LISTED): string[] {
    const out: string[] = [];
    for (const entry of [...this.entries.values()].reverse()) {
      if (out.length >= max) break;
      if (entry.token === token) out.push(entry.hash);
    }
    return out;
  }

  /** The blob, marked as just used. */
  get(token: string, hash: string): CachedBlob | undefined {
    const key = entryKey(token, hash);
    const entry = this.entries.get(key);
    if (entry) {
      this.entries.delete(key);
      this.entries.set(key, entry);
      this.lastUse.set(key, ++uses);
    }
    return entry;
  }

  /**
   * Store a verified blob. A hash already stored under the token is not stored
   * again, only marked as just used (its place in the LRU order refreshed).
   * False when it is not stored: it is larger than the space free, here or in
   * the window, after evicting every unpinned blob, and then nothing is evicted.
   */
  put(token: string, hash: string, blob: Blob, type: string): boolean {
    if (this.get(token, hash)) return true;
    const size = blob.size;
    if (!this.makeRoom(size)) return false;
    const key = entryKey(token, hash);
    this.entries.set(key, { token, hash, blob, type });
    this.lastUse.set(key, ++uses);
    this.used += size;
    return true;
  }

  /** Evict unpinned blobs until `size` more bytes fit, here and in the window; false (nothing evicted) if they cannot. */
  private makeRoom(size: number): boolean {
    const free = () => this.budget - this.used - this.reserved;
    if (size > free() + this.reclaimable()) return false;
    if (this.window && !this.window.fits(size)) return false;
    for (const key of [...this.entries.keys()]) {
      if (free() >= size) break;
      if (!this.pinCounts.get(key)) this.evict(key);
    }
    this.window?.join(this);
    this.window?.makeRoom(size);
    return true;
  }

  /** `holder`'s blob `name` is now this one; it is not evicted while pinned. */
  pin(holder: object, name: string, token: string, hash: string): void {
    this.unpin(holder, name);
    const key = entryKey(token, hash);
    if (!this.entries.has(key)) return;
    let names = this.pins.get(holder);
    if (!names) this.pins.set(holder, (names = new Map()));
    names.set(name, key);
    this.pinCounts.set(key, (this.pinCounts.get(key) ?? 0) + 1);
  }

  unpin(holder: object, name: string): void {
    const names = this.pins.get(holder);
    const key = names?.get(name);
    if (!names || key === undefined) return;
    names.delete(name);
    if (names.size === 0) this.pins.delete(holder);
    const count = (this.pinCounts.get(key) ?? 1) - 1;
    if (count > 0) this.pinCounts.set(key, count);
    else this.pinCounts.delete(key);
  }

  /** The holder's canvas froze or was released: every pin it holds goes. */
  release(holder: object): void {
    for (const name of [...(this.pins.get(holder)?.keys() ?? [])]) this.unpin(holder, name);
  }

  isPinned(token: string, hash: string): boolean {
    return (this.pinCounts.get(entryKey(token, hash)) ?? 0) > 0;
  }

  clear(): void {
    this.entries.clear();
    this.lastUse.clear();
    this.pins.clear();
    this.pinCounts.clear();
    this.used = 0;
    this.reserved = 0;
    this.window?.leave(this);
  }
}
