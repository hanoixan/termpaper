/**
 * A pane's scrollback store: the rows that leave its buffer's memory (MEMORY_ROWS, scrollback.ts) kept in a
 * file on disk (src-tauri/src/spill.rs, `spill/<pane id>.jsonl`), and put back above the memory's top as the
 * user scrolls up into them (xterm patch 41), at most PUT_BACK_ROWS; they go again once the view is back at
 * the bottom. The file is cleared with the scrollback (ED 3, a reset), deleted when the pane closes or its
 * history is cleared by a restart, and kept with the window's saved session, so a restored pane has its
 * older rows back without replaying them: its session file keeps only the memory's rows (savedRows).
 */
import { invoke } from './invoke';
import type { Terminal } from '@xterm/xterm';
import { log } from './log';
import { PUT_BACK_ROWS } from './scrollback';

/** Rows read back from disk at a time. */
export const PAGE_ROWS = 500;

/** How the store reaches its file (the Tauri commands; a fake in tests). */
export interface StoreFile {
  append(key: string, records: string[], max: number | null): Promise<number>;
  read(key: string, start: number, count: number): Promise<string[]>;
  len(key: string): Promise<number>;
  delete(key: string): Promise<void>;
  search(key: string, query: string, caseSensitive: boolean, before: number | null, limit: number): Promise<number[]>;
}

export const tauriStoreFile: StoreFile = {
  append: (key, records, max) => invoke<number>('scrollback_store_append', { key, records, max }),
  read: (key, start, count) => invoke<string[]>('scrollback_store_read', { key, start, count }),
  len: (key) => invoke<number>('scrollback_store_len', { key }),
  delete: (key) => invoke<void>('scrollback_store_delete', { key }),
  search: (key, query, caseSensitive, before, limit) => invoke<number[]>('scrollback_store_search', { key, query, caseSensitive, before, limit }),
};

/** The terminal as the store uses it (patch 41). */
export type StoreTerminal = Pick<Terminal, 'onScrollbackTrim' | 'onScrollbackClear' | 'onScroll' | 'prependScrollback' | 'releaseScrollback' | 'prependedScrollback' | 'rows'> & {
  buffer: { active: { type: string; viewportY: number; baseY: number }; normal: unknown };
};

export class ScrollbackStore {
  /** Rows in the file (its appends and clears queued in order, this counted as they are queued). */
  private rows = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private loading: Promise<number> | null = null;
  private pending: string[] = [];
  private releaseTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly subscriptions: { dispose(): void }[] = [];
  private disposed = false;

  /**
   * `max`: the rows the file keeps (null: no limit; 0: none, the setting's rows all fit in memory).
   * `existing`: the pane had a life before (restored, carried, restarted with its history), so its file's
   * rows are counted first, before any of this buffer's.
   */
  constructor(
    private readonly terminal: StoreTerminal,
    readonly key: string,
    private max: number | null,
    existing = false,
    private readonly file: StoreFile = tauriStoreFile,
  ) {
    if (existing) {
      this.enqueue(async () => {
        this.rows += await this.file.len(this.key).catch(() => 0);
      });
    }
    this.subscriptions.push(
      terminal.onScrollbackTrim((records) => this.trimmed(records)),
      terminal.onScrollbackClear(() => this.clear()),
      terminal.onScroll(() => this.scrolled()),
    );
  }

  /** The rows on disk not in the buffer: those the user can still scroll up into or find. */
  get unseen(): number {
    return Math.max(0, this.rows - this.terminal.prependedScrollback);
  }

  /** The rows the file holds. */
  get length(): number {
    return this.rows;
  }

  /** The setting changed: the rows the file keeps from now on. */
  setMax(max: number | null): void {
    this.max = max;
    if (max === 0) this.clear();
  }

  /** Waits for the appends and clears queued so far (tests, and a search). */
  settled(): Promise<unknown> {
    return this.queue;
  }

  /** Work on the file, after what is queued already; a failure logged, the queue going on. */
  private enqueue(work: () => Promise<unknown>): void {
    this.queue = this.queue.then(work).catch((e) => log.warn('scrollback', 'The scrollback store failed:', e));
  }

  private trimmed(records: string[]): void {
    if (this.disposed || this.max === 0 || !records.length) return;
    this.rows += records.length;
    if (this.max !== null && this.rows > this.max) this.rows = this.max;
    // Gathered and written once a task: a burst of output trims a row at a time.
    const first = !this.pending.length;
    this.pending.push(...records);
    if (first) this.enqueue(() => this.flush());
  }

  /** The rows trimmed since the last write, written in one append. */
  private async flush(): Promise<void> {
    await new Promise<void>((r) => setTimeout(r, 0));
    const records = this.pending;
    this.pending = [];
    if (!records.length) return;
    const len = await this.file.append(this.key, records, this.max);
    // The file trims its oldest rows past `max` now and then (spill.rs): its count is the truth.
    if (!this.pending.length) this.rows = len;
  }

  /** The scrollback cleared: the file's rows go too. */
  clear(): void {
    this.rows = 0;
    this.pending = [];
    this.enqueue(() => this.file.delete(this.key));
  }

  /** The view moved: rows put back as it nears the top, and released once it is back at the bottom. */
  private scrolled(): void {
    const buffer = this.terminal.buffer.active;
    if (buffer.type !== 'normal') return;
    if (buffer.viewportY >= buffer.baseY) {
      this.releaseSoon();
      return;
    }
    if (this.releaseTimer) {
      clearTimeout(this.releaseTimer);
      this.releaseTimer = null;
    }
    if (buffer.viewportY < this.terminal.rows * 2) this.putBack(PAGE_ROWS).catch(() => {});
  }

  /** The rows put back go a moment after the view is back at the bottom (memory kept to its size). */
  private releaseSoon(): void {
    if (this.releaseTimer || !this.terminal.prependedScrollback) return;
    this.releaseTimer = setTimeout(() => {
      this.releaseTimer = null;
      const buffer = this.terminal.buffer.active;
      if (!this.disposed && buffer.type === 'normal' && buffer.viewportY >= buffer.baseY) this.terminal.releaseScrollback();
    }, 2000);
  }

  /**
   * Puts back up to `count` more rows above the buffer's top, at most PUT_BACK_ROWS in all; the rows put
   * back. The file's appends are waited for first, so the rows read are the ones just above the top.
   */
  async putBack(count: number): Promise<number> {
    // One read at a time: a second asker waits for the one under way.
    while (this.loading) await this.loading;
    if (this.disposed || PUT_BACK_ROWS - this.terminal.prependedScrollback <= 0) return 0;
    this.loading = this.load(count);
    try {
      return await this.loading;
    } finally {
      this.loading = null;
    }
  }

  private async load(count: number): Promise<number> {
    const room = PUT_BACK_ROWS - this.terminal.prependedScrollback;
    try {
      await this.queue;
      const unseen = this.unseen;
      const take = Math.min(count, room, unseen);
      if (take <= 0) return 0;
      const records = await this.file.read(this.key, unseen - take, take);
      if (this.disposed || this.unseen !== unseen) return 0;  // the scrollback cleared, or rows went, meanwhile
      return this.terminal.prependScrollback(records);
    } catch (e) {
      log.warn('scrollback', 'Could not read the scrollback store:', e);
      return 0;
    }
  }

  /**
   * The rows on disk not in the buffer whose text holds `query`, newest first, at most `limit` (file rows).
   */
  async search(query: string, caseSensitive: boolean, limit: number): Promise<number[]> {
    await this.queue;
    const unseen = this.unseen;
    if (!unseen || !query) return [];
    return this.file.search(this.key, query, caseSensitive, unseen, limit).catch((e) => {
      log.warn('scrollback', 'Could not search the scrollback store:', e);
      return [];
    });
  }

  /** Puts back every row the scroll view can take (PUT_BACK_ROWS in all), oldest last; the rows put back. */
  async putBackAll(): Promise<number> {
    let total = 0;
    for (let got = await this.putBack(PUT_BACK_ROWS); got > 0; got = await this.putBack(PUT_BACK_ROWS)) total += got;
    return total;
  }

  /**
   * Puts back the rows from file row `row` to the buffer's top, so `row` is the buffer's first; false when
   * that is more than PUT_BACK_ROWS in all (beyond the scroll view's reach).
   */
  async reveal(row: number): Promise<boolean> {
    const need = this.unseen - row;
    if (need <= 0) return true;
    if (this.terminal.prependedScrollback + need > PUT_BACK_ROWS) return false;
    while (this.unseen > row) {
      const got = await this.putBack(Math.min(this.unseen - row, PUT_BACK_ROWS));
      if (!got) return this.unseen <= row;
    }
    return true;
  }

  /** The pane's history is gone for good (closed, or restarted without it): the file is deleted. */
  async deleteFile(): Promise<void> {
    this.dispose();
    this.rows = 0;
    this.enqueue(() => this.file.delete(this.key));
    await this.queue;
  }

  /** The pane's parts released (the window closing, or the pane carried away): the file stays. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const s of this.subscriptions) s.dispose();
    if (this.releaseTimer) clearTimeout(this.releaseTimer);
  }
}
