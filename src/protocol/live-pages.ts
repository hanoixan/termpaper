/**
 * Live pages (RFC 3.8): canvases and line feed content share one limit and one
 * order of ending. Each pane keeps a ledger of its live pages; the window's
 * panes share a total.
 *
 * - A scope past its own limit ends one of its own pages, never another
 *   program's (RFC 6: programs never touch each other's items).
 * - Past the pane's total, or the window's, the lowest-priority page of any
 *   scope ends.
 * - Priority: a page's score is (rows from the bottom of the buffer + 1) ×
 *   milliseconds since it was last on screen; the highest score ends first, and
 *   among equal scores the oldest page. A page on screen scores 0, so pages on
 *   screen end last; a page nothing in the buffer shows counts as farther back
 *   than the buffer's first line.
 */
import { LIVE_PAGES_PER_PANE, LIVE_PAGES_PER_SCOPE, LIVE_PAGES_PER_WINDOW } from './limits';

export interface LivePage {
  /** The program (scope) the page belongs to: pages are told apart by object. */
  readonly scope: object;
  /** The terminal ends the page for a limit (a canvas freezes or is removed, content ends; the program hears `e`). */
  end(): void;
  /** Already ended, its page only waiting to go (a canvas waiting for its first frame): it goes before any live page. */
  readonly ending?: boolean;
}

/** Where a pane's pages of one kind are in its buffers. */
export interface PagePlaces {
  /** The pages with a cell or a row in lines [from, to) of the buffer shown. */
  within(from: number, to: number): Iterable<LivePage>;
  /**
   * Each page's rows back: from its lowest line to the bottom of the buffer that holds it, the normal
   * buffer even while the alternate one is shown. A page nothing shows is left out.
   */
  rowsBack(): Map<LivePage, number>;
}

/**
 * The buffer shown: its first line on screen and the rows on screen; `length`, the normal buffer's
 * (scrollback included), the farthest back a page can be; and whether the pane is on screen at all.
 */
export interface Viewport {
  top: number;
  rows: number;
  length: number;
  shown: boolean;
}

interface LedgerClock {
  now(): number;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(timer: unknown): void;
}

interface LivePagesOptions {
  clock?: LedgerClock;
  /** The pane's buffer; null (no terminal): no page is on screen, and every page counts as at the bottom. */
  viewport?: () => Viewport | null;
  /** The window's ledger; null for none. */
  window?: WindowLivePages | null;
  perScope?: number;
  perPane?: number;
}

interface Entry {
  readonly page: LivePage;
  /** Order of making, across every pane: the tie-break. */
  readonly seq: number;
  lastOnScreen: number;
  onScreen: boolean;
}

/** Visibility is looked at again at most this often as the pane renders and scrolls. */
const REFRESH_MS = 250;

let made = 0;

const realLedgerClock: LedgerClock = {
  now: () => Date.now(),
  setTimer: (fn, ms) => setTimeout(fn, ms),
  clearTimer: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
};

/** One pane's live pages. */
export class PaneLivePages {
  private readonly entries = new Map<LivePage, Entry>();
  private readonly places = new Set<PagePlaces>();
  private readonly clock: LedgerClock;
  private readonly window: WindowLivePages | null;
  private readonly perScope: number;
  private readonly perPane: number;
  private lastRefresh = -Infinity;
  private timer: unknown = null;
  /** Each page's rows back, kept until the buffer changes (cachePlaces); null to look again. */
  private bottomsCache: Map<LivePage, number> | null = null;
  private caching = false;

  constructor(private readonly options: LivePagesOptions = {}) {
    this.clock = options.clock ?? realLedgerClock;
    this.window = options.window === undefined ? windowLivePages : options.window;
    this.perScope = options.perScope ?? LIVE_PAGES_PER_SCOPE;
    this.perPane = options.perPane ?? LIVE_PAGES_PER_PANE;
  }

  get size(): number {
    return this.entries.size;
  }

  has(page: LivePage): boolean {
    return this.entries.has(page);
  }

  addPlaces(places: PagePlaces): { dispose(): void } {
    this.places.add(places);
    this.bottomsCache = null;
    return { dispose: () => { this.places.delete(places); this.bottomsCache = null; } };
  }

  /**
   * Keep where pages are between buffer changes: looking means scanning the
   * whole buffer, which a program making pages past its limit would otherwise
   * cost once a page. The returned function says the buffer changed (call it
   * on every write parsed, scroll, resize and buffer switch).
   */
  cachePlaces(): () => void {
    this.caching = true;
    return () => { this.bottomsCache = null; };
  }

  /** A new live page: past a limit, the lowest-priority page it competes with ends. */
  add(page: LivePage): void {
    if (this.entries.has(page)) return;
    const now = this.clock.now();
    this.entries.set(page, { page, seq: ++made, lastOnScreen: now, onScreen: false });
    this.window?.join(this);
    this.refresh();
    while (this.count(page.scope) > this.perScope) this.endLowest((e) => e.page.scope === page.scope);
    while (this.entries.size > this.perPane) this.endLowest(() => true);
    this.window?.enforce();
  }

  /** The page ended for another reason, or went. */
  remove(page: LivePage): void {
    if (!this.entries.delete(page)) return;
    if (this.entries.size === 0) this.window?.leave(this);
  }

  /** The pane rendered, scrolled or resized: look at what is on screen, at most every REFRESH_MS. */
  seen(): void {
    if (this.entries.size === 0 || this.timer !== null) return;
    const wait = this.lastRefresh + REFRESH_MS - this.clock.now();
    if (wait <= 0) {
      this.refresh();
      return;
    }
    this.timer = this.clock.setTimer(() => {
      this.timer = null;
      this.refresh();
    }, wait);
  }

  /** Which pages are on screen now. A page that has just left the screen was last on it now. */
  refresh(): void {
    const now = this.clock.now();
    this.lastRefresh = now;
    const view = this.options.viewport?.() ?? null;
    const shown = new Set<LivePage>();
    if (view?.shown) {
      for (const places of this.places) for (const page of places.within(view.top, view.top + view.rows)) shown.add(page);
    }
    for (const entry of this.entries.values()) {
      const on = shown.has(entry.page);
      if (on || entry.onScreen) entry.lastOnScreen = now;
      entry.onScreen = on;
    }
  }

  /** Every page with its score now (refresh first): the highest ends first. */
  scored(filter: (entry: Entry) => boolean = () => true): { page: LivePage; score: number; seq: number }[] {
    const view = this.options.viewport?.() ?? null;
    const back = view ? this.rowsBack() : new Map<LivePage, number>();
    const now = this.clock.now();
    const out: { page: LivePage; score: number; seq: number }[] = [];
    for (const entry of this.entries.values()) {
      if (!filter(entry)) continue;
      out.push({ page: entry.page, score: this.score(entry, view, back.get(entry.page), now), seq: entry.seq });
    }
    return out;
  }

  /** Ends `page` for a limit: forgotten first, so its end cannot come back here. */
  endPage(page: LivePage): void {
    this.remove(page);
    page.end();
  }

  dispose(): void {
    if (this.timer !== null) this.clock.clearTimer(this.timer);
    this.timer = null;
    this.entries.clear();
    this.window?.leave(this);
  }

  private rowsBack(): Map<LivePage, number> {
    if (this.caching && this.bottomsCache) return this.bottomsCache;
    const back = new Map<LivePage, number>();
    for (const places of this.places) for (const [page, rows] of places.rowsBack()) back.set(page, rows);
    if (this.caching) this.bottomsCache = back;
    return back;
  }

  private count(scope: object): number {
    let n = 0;
    for (const entry of this.entries.values()) if (entry.page.scope === scope) n++;
    return n;
  }

  private endLowest(filter: (entry: Entry) => boolean): void {
    this.refresh();
    const lowest = pickLowest(this.scored(filter));
    if (lowest) this.endPage(lowest.page);
  }

  private score(entry: Entry, view: Viewport | null, rowsBack: number | undefined, now: number): number {
    if (entry.page.ending) return Infinity;
    if (entry.onScreen) return 0;
    const back = !view ? 0 : rowsBack === undefined ? view.length : Math.max(0, rowsBack);
    return (back + 1) * Math.max(0, now - entry.lastOnScreen);
  }
}

/** The highest score; among equals, the oldest. */
function pickLowest<T extends { score: number; seq: number }>(scored: T[]): T | undefined {
  let pick: T | undefined;
  for (const s of scored) if (!pick || s.score > pick.score || (s.score === pick.score && s.seq < pick.seq)) pick = s;
  return pick;
}

/** The window's panes' live pages, together: past the total, the lowest-priority page of any pane ends. */
export class WindowLivePages {
  private readonly panes = new Set<PaneLivePages>();

  constructor(private readonly limit = LIVE_PAGES_PER_WINDOW) {}

  /** Panes with live pages. */
  get size(): number {
    return this.panes.size;
  }

  /** Live pages, across the window's panes. */
  get pages(): number {
    return this.total();
  }

  join(pane: PaneLivePages): void {
    this.panes.add(pane);
  }

  leave(pane: PaneLivePages): void {
    this.panes.delete(pane);
  }

  enforce(): void {
    while (this.total() > this.limit) {
      const all: { page: LivePage; score: number; seq: number; pane: PaneLivePages }[] = [];
      for (const pane of this.panes) {
        pane.refresh();
        for (const s of pane.scored()) all.push({ ...s, pane });
      }
      const lowest = pickLowest(all);
      if (!lowest) return;
      lowest.pane.endPage(lowest.page);
    }
  }

  private total(): number {
    let n = 0;
    for (const pane of this.panes) n += pane.size;
    return n;
  }
}

/** This window's (each window has its own webview, and so its own module instance). */
export const windowLivePages = new WindowLivePages();

/** What terminalViewport needs of xterm's Terminal. */
interface ViewportTerminal {
  readonly rows: number;
  readonly buffer: {
    readonly active: { readonly viewportY: number; readonly length: number };
    readonly normal: { readonly length: number };
  };
}

/** A terminal's buffer shown, for a pane's ledger; `shown`: whether the pane is on screen at all. */
export function terminalViewport(terminal: ViewportTerminal, shown: () => boolean): Viewport {
  const { active, normal } = terminal.buffer;
  return { top: active.viewportY, rows: terminal.rows, length: Math.max(normal.length, active.length), shown: shown() };
}
