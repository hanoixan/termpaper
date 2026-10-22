/**
 * Blobs (RFC 9.9, spec 1.5). Each pane keeps the blobs programs sent, by cache
 * token and then by hash, so a rebuild can send references instead of data.
 * A blob delivered to a live page under a name is pinned and never evicted;
 * past the budget, unpinned blobs go least recently used first.
 */
import { BLOB_BUDGET } from '../protocol/limits';

/** Per pane (spec 1.5, RFC 3.8). */
export { BLOB_BUDGET } from '../protocol/limits';
/** Hashes listed in an sr's bh at most: a terminal MAY leave some out (spec 1.2). 2048 × 23 characters
    keeps the sr inside the 65,536 bytes a client must accept (RFC 3.5). */
export const MAX_LISTED = 2048;
/** A blob hash or a cache token: 128 bits in Base64url without padding. */
export const BLOB_ID = /^[A-Za-z0-9_-]{22}$/;

/** A blob's h: the first 16 bytes of the SHA-256 of its bytes, Base64url without padding (spec 1.3). */
export async function blobHash(bytes: Uint8Array): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as BufferSource));
  let bin = '';
  for (let i = 0; i < 16; i++) bin += String.fromCharCode(digest[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface CachedBlob {
  readonly token: string;
  readonly hash: string;
  readonly blob: Blob;
  readonly type: string;
}

const entryKey = (token: string, hash: string) => `${token}\u0000${hash}`;

export class BlobCache {
  /** In order of last use, oldest first. */
  private readonly entries = new Map<string, CachedBlob>();
  /** holder (a canvas) → blob name → entry key. */
  private readonly pins = new Map<object, Map<string, string>>();
  private readonly pinCounts = new Map<string, number>();
  private used = 0;

  constructor(private readonly budget = BLOB_BUDGET) {}

  /** Bytes stored. */
  get bytes(): number {
    return this.used;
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
    }
    return entry;
  }

  /**
   * Store a verified blob. A hash already stored under the token is not stored
   * again, only marked as just used (its place in the LRU order refreshed).
   * False when it is not stored: it is larger than the space free after
   * evicting every unpinned blob, and then nothing is evicted.
   */
  put(token: string, hash: string, blob: Blob, type: string): boolean {
    if (this.get(token, hash)) return true;
    const size = blob.size;
    const unpinned = [...this.entries].filter(([key]) => !this.pinCounts.get(key));
    const reclaimable = unpinned.reduce((sum, [, entry]) => sum + entry.blob.size, 0);
    if (size > this.budget - this.used + reclaimable) return false;
    for (const [key, entry] of unpinned) {
      if (this.budget - this.used >= size) break;
      this.entries.delete(key);
      this.used -= entry.blob.size;
    }
    this.entries.set(entryKey(token, hash), { token, hash, blob, type });
    this.used += size;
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
    this.pins.clear();
    this.pinCounts.clear();
    this.used = 0;
  }
}
