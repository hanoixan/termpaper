// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { BLOB_ID, BlobCache, MAX_LISTED, WindowBlobs, blobHash } from '../../src/canvas/blob-cache';
import { BLOB_BUDGET, WINDOW_BLOB_BUDGET } from '../../src/protocol/limits';
import { loadVectors } from '../protocol/vectors';

interface Vectors { blobs: { hashes: { text: string; h: string }[] } }
const { blobs } = loadVectors<Vectors>('canvas');
const T = 'AAAAAAAAAAAAAAAAAAAAAA';
const U = 'BBBBBBBBBBBBBBBBBBBBBB';
const blob = (n: number) => new Blob([new Uint8Array(n)]);

describe('blobHash (spec 1.3)', () => {
  it.each(blobs.hashes)('hashes "$text" to $h', async ({ text, h }) => {
    expect(await blobHash(new TextEncoder().encode(text))).toBe(h);
    expect(h).toMatch(BLOB_ID);
  });
});

describe('BlobCache (spec 1.5)', () => {
  it('keeps blobs per token and lists only that token\'s, most recently used first', () => {
    const c = new BlobCache(100);
    c.put(T, 'h1', blob(10), 'a/b');
    c.put(T, 'h2', blob(10), 'a/b');
    c.put(U, 'h3', blob(10), 'a/b');
    c.get(T, 'h1');
    expect(c.held(T)).toEqual(['h1', 'h2']);
    expect(c.held(U)).toEqual(['h3']);
    expect(c.get(U, 'h1')).toBeUndefined();
    expect(c.get(T, 'h2')?.type).toBe('a/b');
    expect(c.bytes).toBe(30);
  });

  it('evicts unpinned blobs least recently used first, past the budget', () => {
    const c = new BlobCache(30);
    c.put(T, 'h1', blob(10), 'x');
    c.put(T, 'h2', blob(10), 'x');
    c.put(T, 'h3', blob(10), 'x');
    c.get(T, 'h1');
    expect(c.put(T, 'h4', blob(10), 'x')).toBe(true);
    expect(c.held(T)).toEqual(['h4', 'h1', 'h3']);
    expect(c.bytes).toBe(30);
  });

  it('never evicts a pinned blob, and stores nothing it cannot make room for', () => {
    const c = new BlobCache(30);
    const canvas = {};
    for (const h of ['h1', 'h2', 'h3']) c.put(T, h, blob(10), 'x');
    c.pin(canvas, 'a', T, 'h1');
    c.pin(canvas, 'b', T, 'h2');
    c.pin(canvas, 'c', T, 'h3');
    expect(c.put(T, 'h4', blob(10), 'x')).toBe(false);
    expect(c.held(T)).toHaveLength(3);
    c.release(canvas);
    expect(c.put(T, 'h4', blob(10), 'x')).toBe(true);
    expect(c.held(T)).toEqual(['h4', 'h3', 'h2']);
  });

  it('evicts only the unpinned blobs, oldest first, when pinned and unpinned ones are mixed', () => {
    const c = new BlobCache(40);
    const canvas = {};
    for (const h of ['h1', 'h2', 'h3', 'h4']) c.put(T, h, blob(10), 'x');
    c.pin(canvas, 'a', T, 'h1'); // the oldest, but pinned
    c.pin(canvas, 'b', T, 'h3');
    expect(c.put(T, 'h5', blob(20), 'x')).toBe(true);
    expect(c.held(T)).toEqual(['h5', 'h3', 'h1']); // h2 and h4 went; the pinned h1 and h3 stayed
    expect(c.bytes).toBe(40);
  });

  it('keeps a hash pinned under two names until both let it go', () => {
    const c = new BlobCache(20);
    const canvas = {};
    c.put(T, 'h1', blob(10), 'x');
    c.pin(canvas, 'a', T, 'h1');
    c.pin(canvas, 'b', T, 'h1');
    c.unpin(canvas, 'a');
    expect(c.isPinned(T, 'h1')).toBe(true);
    expect(c.put(T, 'h2', blob(20), 'x')).toBe(false); // h1 cannot be evicted for it
    c.unpin(canvas, 'b');
    expect(c.isPinned(T, 'h1')).toBe(false);
    expect(c.put(T, 'h2', blob(20), 'x')).toBe(true);
  });

  it('refreshes a blob\'s place in the LRU order when it is put again', () => {
    const c = new BlobCache(30);
    for (const h of ['h1', 'h2', 'h3']) c.put(T, h, blob(10), 'x');
    expect(c.put(T, 'h1', blob(10), 'x')).toBe(true);
    expect(c.bytes).toBe(30); // stored once
    c.put(T, 'h4', blob(10), 'x');
    expect(c.held(T)).toEqual(['h4', 'h1', 'h3']); // h2 was the oldest now
  });

  it('does not store a blob larger than the whole budget', () => {
    const c = new BlobCache(30);
    expect(c.put(T, 'big', blob(31), 'x')).toBe(false);
    expect(c.bytes).toBe(0);
    expect(c.held(T)).toEqual([]);
  });

  it('moves a name\'s pin to its new blob, and counts pins from several canvases', () => {
    const c = new BlobCache(100);
    const a = {};
    const b = {};
    c.put(T, 'h1', blob(1), 'x');
    c.put(T, 'h2', blob(1), 'x');
    c.pin(a, 'img', T, 'h1');
    c.pin(a, 'img', T, 'h2');
    expect([c.isPinned(T, 'h1'), c.isPinned(T, 'h2')]).toEqual([false, true]);
    c.pin(b, 'other', T, 'h2');
    c.unpin(a, 'img');
    expect(c.isPinned(T, 'h2')).toBe(true);
    c.release(b);
    expect(c.isPinned(T, 'h2')).toBe(false);
  });

  it('pins nothing that is not stored, and clear forgets everything', () => {
    const c = new BlobCache(100);
    c.pin({}, 'img', T, 'missing');
    expect(c.isPinned(T, 'missing')).toBe(false);
    c.put(T, 'h1', blob(5), 'x');
    c.clear();
    expect([c.bytes, c.held(T).length]).toEqual([0, 0]);
  });

  it('lists few enough hashes that an sr fits the 65,536 bytes a client must accept (RFC 3.5)', () => {
    const c = new BlobCache(1 << 30);
    for (let i = 0; i < MAX_LISTED + 10; i++) c.put(T, `${i}`.padStart(22, 'h'), blob(1), 'x');
    const held = c.held(T);
    expect(held).toHaveLength(MAX_LISTED);
    const sr = `\x011533;sr;k=AbCdEf;s=99999;cs=y;bh=${held.join(',')}\x07`;
    expect(sr.length).toBeLessThanOrEqual(65536);
  });

  it('lists at most `max` hashes', () => {
    const c = new BlobCache(100);
    for (let i = 0; i < 5; i++) c.put(T, `h${i}`, blob(1), 'x');
    expect(c.held(T, 2)).toEqual(['h4', 'h3']);
  });
});

describe('WindowBlobs (RFC 3.8): the window\'s panes share a blob budget', () => {
  it('is 512 MiB per pane and 1 GiB per window', () => {
    expect([BLOB_BUDGET, WINDOW_BLOB_BUDGET]).toEqual([512 * 1024 * 1024, 1024 * 1024 * 1024]);
  });

  it('past the window budget, evicts the least recently used unpinned blob of any pane', () => {
    const win = new WindowBlobs(100);
    const a = new BlobCache(80, win);
    const b = new BlobCache(80, win);
    a.put(T, 'a1', blob(30), '');
    b.put(T, 'b1', blob(30), '');
    a.put(T, 'a2', blob(30), '');
    a.get(T, 'a1'); // b1 is now the least recently used
    b.put(T, 'b2', blob(30), '');
    expect(b.get(T, 'b1')).toBeUndefined();
    expect(a.held(T).sort()).toEqual(['a1', 'a2']);
    expect(win.bytes).toBe(90);
  });

  it('never evicts another pane\'s pinned blob, and stores nothing it cannot make room for', () => {
    const win = new WindowBlobs(100);
    const a = new BlobCache(100, win);
    const b = new BlobCache(100, win);
    const holder = {};
    a.put(T, 'a1', blob(70), '');
    a.pin(holder, 'n', T, 'a1');
    expect(b.put(T, 'b1', blob(40), '')).toBe(false);
    expect(a.get(T, 'a1')).toBeDefined();
    expect(b.put(T, 'b2', blob(30), '')).toBe(true);
  });

  it('forgets a pane whose cache is cleared', () => {
    const win = new WindowBlobs(100);
    const a = new BlobCache(100, win);
    a.put(T, 'a1', blob(70), '');
    a.clear();
    expect(win.bytes).toBe(0);
    expect(new BlobCache(100, win).put(T, 'b1', blob(90), '')).toBe(true);
  });
});

describe('BlobCache: blobs still arriving (RFC 3.8)', () => {
  it('counts their bytes against the budget, evicting unpinned blobs to make room', () => {
    const c = new BlobCache(100, null);
    c.put(T, 'h1', blob(60), '');
    expect(c.reserve(30)).toBe(true);
    expect(c.reserve(30)).toBe(true); // h1 goes for it
    expect(c.get(T, 'h1')).toBeUndefined();
    expect(c.reserve(50)).toBe(false);
    expect(c.put(T, 'h2', blob(50), '')).toBe(false);
    c.unreserve(60);
    expect(c.put(T, 'h2', blob(100), '')).toBe(true);
  });

  it('counts them against the window too', () => {
    const win = new WindowBlobs(100);
    const a = new BlobCache(100, win);
    const b = new BlobCache(100, win);
    a.put(T, 'a1', blob(50), '');
    a.pin({}, 'n', T, 'a1');
    expect(b.reserve(60)).toBe(false);
    expect(b.reserve(50)).toBe(true);
    expect(win.bytes).toBe(100);
    expect(b.put(T, 'b1', blob(10), '')).toBe(false);
  });
});
