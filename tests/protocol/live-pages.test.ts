// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LivePage, PagePlaces, PaneLivePages, Viewport, WindowLivePages } from '../../src/protocol/live-pages';
import { LIVE_PAGES_PER_PANE, LIVE_PAGES_PER_SCOPE, LIVE_PAGES_PER_WINDOW } from '../../src/protocol/limits';

/** A page that records its end; `at` is its lowest buffer line, absent when nothing shows it. */
interface TestPage extends LivePage {
  name: string;
  at?: number;
  rows: number;
  ended: boolean;
}

function page(scope: object, name: string, at?: number, rows = 1): TestPage {
  const p: TestPage = { scope, name, at, rows, ended: false, end: () => { p.ended = true; } };
  return p;
}

/** A pane of `length` buffer lines showing `rows` of them from `top`, its pages placed by their `at`. */
function setup(options: { window?: WindowLivePages | null; perScope?: number; perPane?: number } = {}) {
  let t = 0;
  const view: Viewport = { top: 76, rows: 24, length: 100, shown: true };
  const placed = new Set<TestPage>();
  const places: PagePlaces = {
    within: (from, to) => [...placed].filter((p) => p.at !== undefined && p.at >= from && p.at - p.rows + 1 < to),
    rowsBack: () => new Map([...placed].filter((p) => p.at !== undefined).map((p) => [p, view.length - 1 - p.at!])),
  };
  const clock = { now: () => t, setTimer: (fn: () => void) => { fn(); return 0; }, clearTimer: () => {} };
  const ledger = new PaneLivePages({ clock, viewport: () => view, window: options.window ?? null, perScope: options.perScope, perPane: options.perPane });
  ledger.addPlaces(places);
  const add = (p: TestPage) => { placed.add(p); ledger.add(p); return p; };
  return { ledger, view, add, at: (ms: number) => { t = ms; }, placed };
}

const names = (pages: TestPage[]) => pages.filter((p) => p.ended).map((p) => p.name);

describe('PaneLivePages (RFC 3.8)', () => {
  it('limits are 8 per scope, 32 per pane and 48 per window', () => {
    expect([LIVE_PAGES_PER_SCOPE, LIVE_PAGES_PER_PANE, LIVE_PAGES_PER_WINDOW]).toEqual([8, 32, 48]);
  });

  it('past its own limit a scope ends only its own pages, leaving other scopes alone', () => {
    const t = setup({ perScope: 2 });
    const a = {};
    const b = {};
    const pages = [t.add(page(b, 'b1', 10)), t.add(page(a, 'a1', 99)), t.add(page(a, 'a2', 99))];
    t.at(1000);
    pages.push(t.add(page(a, 'a3', 99)));
    // b1 is far back and long unseen, yet it is b's, and b is within its limit.
    expect(names(pages)).toEqual(['a1']);
    expect(t.ledger.size).toBe(3);
  });

  it('past the pane total, the lowest-priority page of any scope ends', () => {
    const t = setup({ perPane: 3 });
    const pages = [t.add(page({}, 'near', 90)), t.add(page({}, 'far', 10)), t.add(page({}, 'shown', 99))];
    t.at(5000);
    pages.push(t.add(page({}, 'new', 99)));
    expect(names(pages)).toEqual(['far']);
  });

  it('ranks by (rows from the bottom + 1) × time since last on screen: an old page near the bottom outranks a new one far back', () => {
    const t = setup({ perPane: 2 });
    const old = t.add(page({}, 'old', 70)); // 29 rows back, unseen since 0
    t.at(9000);
    const recent = t.add(page({}, 'recent', 40)); // 59 rows back, unseen since 9000
    t.at(10_000);
    t.add(page({}, 'new', 99));
    // old: 30 × 10000 = 300000; recent: 60 × 1000 = 60000.
    expect(names([old, recent])).toEqual(['old']);
  });

  it('measures time since a page was last on screen, not since it was made', () => {
    const t = setup({ perPane: 2 });
    const a = t.add(page({}, 'a', 99));
    const b = t.add(page({}, 'b', 60));
    t.at(5000);
    t.view.top = 40; // scrolled back: a leaves the screen now, b comes on
    t.ledger.refresh();
    t.at(6000);
    t.view.top = 76;
    t.ledger.refresh(); // b leaves the screen at 6000
    t.at(7000);
    t.add(page({}, 'c', 99));
    // a: (0 + 1) × (7000 − 5000) = 2000; b: (39 + 1) × (7000 − 6000) = 40000.
    expect(names([a, b])).toEqual(['b']);
  });

  it('ends pages on screen last, the oldest first among equals', () => {
    const t = setup({ perPane: 2 });
    const a = t.add(page({}, 'a', 90));
    const b = t.add(page({}, 'b', 95));
    t.at(60_000);
    t.add(page({}, 'c', 99));
    expect(names([a, b])).toEqual(['a']);
  });

  it('a page nothing shows counts as farther back than the whole buffer', () => {
    const t = setup({ perPane: 2 });
    const shown = t.add(page({}, 'shown', 0)); // the top line, off screen
    const nowhere = t.add(page({}, 'nowhere'));
    t.at(1000);
    t.add(page({}, 'c', 99));
    expect(names([shown, nowhere])).toEqual(['nowhere']);
  });

  it('a pane not on screen shows none of its pages', () => {
    const t = setup({ perPane: 2 });
    const a = t.add(page({}, 'a', 99));
    const b = t.add(page({}, 'b', 98));
    t.view.shown = false;
    t.ledger.refresh();
    t.at(1000);
    t.add(page({}, 'c', 99));
    // Both left the screen at 0; b is a row farther back.
    expect(names([a, b])).toEqual(['b']);
  });

  it('a page already ending (waiting for its first frame) goes before any live page', () => {
    const t = setup({ perPane: 2 });
    const live = t.add(page({}, 'live', 10));
    t.at(1000);
    const waiting = t.add(Object.assign(page({}, 'waiting', 99), { ending: true }));
    t.add(page({}, 'c', 99));
    expect(names([live, waiting])).toEqual(['waiting']);
  });

  it('forgets a removed page, and a page it ended', () => {
    const t = setup({ perPane: 1 });
    const a = t.add(page({}, 'a', 99));
    t.add(page({}, 'b', 99));
    expect(a.ended).toBe(true);
    expect(t.ledger.size).toBe(1);
    t.ledger.remove(a);
    expect(t.ledger.size).toBe(1);
  });
});

describe('WindowLivePages (RFC 3.8)', () => {
  it('past the window total, ends the lowest-priority page of any pane', () => {
    const win = new WindowLivePages(3);
    const one = setup({ window: win });
    const two = setup({ window: win });
    const a = one.add(page({}, 'a', 99));
    const b = two.add(page({}, 'b', 5));
    const c = two.add(page({}, 'c', 99));
    one.at(1000);
    two.at(1000);
    one.add(page({}, 'd', 99));
    expect(names([a, b, c])).toEqual(['b']);
    expect(one.ledger.size + two.ledger.size).toBe(3);
  });

  it('a pane joins while it has live pages and leaves when it has none, or is disposed', () => {
    const win = new WindowLivePages(48);
    const t = setup({ window: win });
    expect(win.size).toBe(0);
    const a = t.add(page({}, 'a', 99));
    expect(win.size).toBe(1);
    t.ledger.remove(a);
    expect(win.size).toBe(0);
    t.add(page({}, 'b', 99));
    t.ledger.dispose();
    expect(win.size).toBe(0);
  });
});

describe('PaneLivePages: where pages are, cached (RFC 3.8)', () => {
  it('looks for every page\'s lines once until the buffer changes', () => {
    let t = 0;
    let scans = 0;
    const view: Viewport = { top: 76, rows: 24, length: 100, shown: true };
    const clock = { now: () => t, setTimer: () => 0, clearTimer: () => {} };
    const ledger = new PaneLivePages({ clock, viewport: () => view, window: null, perPane: 1 });
    const changed = ledger.cachePlaces();
    const placed: TestPage[] = [];
    ledger.addPlaces({
      within: () => [],
      rowsBack: () => { scans++; return new Map(placed.map((p) => [p, view.length - 1 - p.at!])); },
    });
    const add = (p: TestPage) => { placed.push(p); ledger.add(p); return p; };
    add(page({}, 'a', 10));
    t = 1000;
    add(page({}, 'b', 20));
    add(page({}, 'c', 30));
    expect(scans).toBe(1);
    changed();
    add(page({}, 'd', 40));
    expect(scans).toBe(2);
  });
});
