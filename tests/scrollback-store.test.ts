/**
 * A pane's scrollback store (scrollback-store.ts): the rows leaving the buffer's memory kept on disk (a fake
 * file here), put back as the view nears the top and released at the bottom, found, cleared with the
 * scrollback, and deleted with the pane.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { ScrollbackStore, type StoreFile, type StoreTerminal } from '../src/scrollback-store';
import { memoryRows, savedRows, scrollbackLimit, storeRows } from '../src/scrollback';
import { scrollbackSetting } from '../src/settings';

/** The store's file in memory, as spill.rs keeps it (its trim past max at once). */
function fakeFile() {
  const files = new Map<string, string[]>();
  const file: StoreFile = {
    append: async (key, records, max) => {
      const rows = [...(files.get(key) ?? []), ...records];
      const kept = max === null ? rows : rows.slice(Math.max(0, rows.length - max));
      files.set(key, kept);
      return kept.length;
    },
    read: async (key, start, count) => (files.get(key) ?? []).slice(start, start + count),
    len: async (key) => files.get(key)?.length ?? 0,
    delete: async (key) => { files.delete(key); },
    search: async (key, query, _case, before, limit) => {
      const rows = (files.get(key) ?? []).slice(0, before ?? undefined);
      const found: number[] = [];
      for (let i = rows.length - 1; i >= 0 && found.length < limit; i--) {
        if ((JSON.parse(rows[i]!) as { t: string }).t.includes(query)) found.push(i);
      }
      return found;
    },
  };
  return { files, file };
}

const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
const lines = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => `L${from + i}`).join('\r\n');
const text = (t: Terminal, y: number) => t.buffer.normal.getLine(y)?.translateToString(true) ?? '';
const texts = (records: string[] | undefined) => (records ?? []).map((r) => (JSON.parse(r) as { t: string }).t);

function opened(scrollback: number) {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const t = new Terminal({ cols: 10, rows: 5, scrollback, allowProposedApi: true });
  t.open(host);
  return t;
}

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

describe('the scrollback setting', () => {
  it('keeps a whole number of rows, else unlimited', () => {
    expect(scrollbackSetting('5000')).toBe('5000');
    expect(scrollbackSetting(20000)).toBe('20000');
    expect(scrollbackSetting(' 0 ')).toBe('0');
    for (const bad of ['-1', '1.5', 'lots', null, undefined, 1.5, 'unlimited']) expect(scrollbackSetting(bad)).toBe('unlimited');
  });

  it('splits its rows between memory (10,000 at most) and the disk', () => {
    expect(scrollbackLimit('unlimited')).toBeNull();
    expect([memoryRows('unlimited'), storeRows('unlimited')]).toEqual([10_000, null]);
    expect([memoryRows('5000'), storeRows('5000')]).toEqual([5000, 0]);
    expect([memoryRows('50000'), storeRows('50000')]).toEqual([10_000, 40_000]);
  });

  it('saves the memory rows of a pane, not those put back from disk', () => {
    expect(savedRows({ rows: 5, prependedScrollback: 0, options: { scrollback: 100 }, buffer: { normal: { length: 50 } } })).toBe(45);
    expect(savedRows({ rows: 5, prependedScrollback: 20, options: { scrollback: 100 }, buffer: { normal: { length: 50 } } })).toBe(25);
    // Two short of the memory, so the restored history and its marker fit without trimming.
    expect(savedRows({ rows: 5, prependedScrollback: 0, options: { scrollback: 100 }, buffer: { normal: { length: 105 } } })).toBe(98);
  });
});

describe('ScrollbackStore', () => {
  it('keeps the rows that leave the memory on disk, the oldest first', async () => {
    const { files, file } = fakeFile();
    const t = opened(10);
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p1', null, false, file);
    await write(t, lines(0, 40));
    await store.settled();
    expect(texts(files.get('p1'))).toEqual(Array.from({ length: 25 }, (_, i) => `L${i}`));
    expect(store.length).toBe(25);
    expect(text(t, 0)).toBe('L25');
  });

  it('keeps no more than its limit on disk, and none for a limit memory holds', async () => {
    const { files, file } = fakeFile();
    const t = opened(10);
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p1', 5, false, file);
    await write(t, lines(0, 40));
    await store.settled();
    expect(texts(files.get('p1'))).toEqual(['L20', 'L21', 'L22', 'L23', 'L24']);
    store.setMax(0);
    await write(t, '\r\n' + lines(40, 45));
    await store.settled();
    expect(files.has('p1')).toBe(false);
  });

  it('puts rows back above the top as the view nears it, and releases them at the bottom', async () => {
    const { file } = fakeFile();
    const t = opened(10);
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p1', null, false, file);
    await write(t, lines(0, 40));
    await store.settled();
    t.scrollToTop();
    await vi.waitFor(() => expect(t.prependedScrollback).toBe(25));
    expect(text(t, 0)).toBe('L0');
    expect(text(t, t.buffer.normal.viewportY)).toBe('L25');  // the view stayed on what it showed
    expect(store.unseen).toBe(0);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    t.scrollToBottom();
    vi.advanceTimersByTime(2000);
    expect(t.prependedScrollback).toBe(0);
    expect(text(t, 0)).toBe('L25');
    expect(store.unseen).toBe(25);
  });

  it('puts every row on disk back at once, for the scrollback’s top (Shift+Home)', async () => {
    const { file } = fakeFile();
    const t = opened(10);
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p1', null, false, file);
    await write(t, lines(0, 1200));
    await store.settled();
    expect(store.unseen).toBe(1185);
    expect(await store.putBackAll()).toBe(1185);
    t.scrollToTop();
    expect(store.unseen).toBe(0);
    expect(text(t, t.buffer.normal.viewportY)).toBe('L0');
  });

  it('finds rows on disk and reveals one as the buffer’s first row', async () => {
    const { file } = fakeFile();
    const t = opened(10);
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p1', null, false, file);
    await write(t, lines(0, 40));
    expect(await store.search('L1', true, 10)).toEqual([19, 18, 17, 16, 15, 14, 13, 12, 11, 10]);
    expect(await store.reveal(12)).toBe(true);
    expect(text(t, 0)).toBe('L12');
    expect(store.unseen).toBe(12);
  });

  it('clears its file with the scrollback (ED 3)', async () => {
    const { files, file } = fakeFile();
    const t = opened(10);
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p1', null, false, file);
    await write(t, lines(0, 40));
    await store.settled();
    await write(t, '\x1b[3J');
    await store.settled();
    expect(files.has('p1')).toBe(false);
    expect(store.length).toBe(0);
  });

  it('counts a restored pane’s file first, and deletes it when the pane closes', async () => {
    const { files, file } = fakeFile();
    files.set('p1', ['{"t":"old0","w":0}', '{"t":"old1","w":0}']);
    const t = opened(10);
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p1', null, true, file);
    await write(t, lines(0, 20));
    await store.settled();
    expect(texts(files.get('p1'))).toEqual(['old0', 'old1', 'L0', 'L1', 'L2', 'L3', 'L4']);
    expect(store.length).toBe(7);
    await store.deleteFile();
    expect(files.has('p1')).toBe(false);
  });

  it('keeps the file when the pane’s parts are released (the window closing)', async () => {
    const { files, file } = fakeFile();
    const t = opened(10);
    const store = new ScrollbackStore(t as unknown as StoreTerminal, 'p1', null, false, file);
    await write(t, lines(0, 20));
    await store.settled();
    store.dispose();
    await write(t, '\r\n' + lines(20, 30));
    expect(texts(files.get('p1'))).toEqual(['L0', 'L1', 'L2', 'L3', 'L4']);
  });
});
