import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { encodeBase62 } from '../../src/protocol/base62';
import {
  ASSEMBLED_BYTES, BLOB_BYTES, BLOB_PART_TIMEOUT_MS, DRAW_RECT_ROWS, LIVE_PAGES_PER_PANE, LIVE_PAGES_PER_SCOPE,
  MAX_CANVAS_SIZE, MAX_MESSAGE, MAX_TEXTURES, PAGE_LOAD_MS, PAGE_QUEUE_BYTES, PAGE_QUEUE_MESSAGES, PART_TIMEOUT_MS,
  SCOPES_PER_PANE, SUBSCRIPTIONS_PER_SCOPE, TRANSFERS_PER_PANE, TRANSFERS_PER_SCOPE,
  X_BURST_SECONDS, X_BYTES_PER_SECOND, X_MESSAGES_PER_SECOND, INPUT_WAITING_PER_SCOPE,
} from '../../src/protocol/limits';
import { WindowLivePages } from '../../src/protocol/live-pages';
import { MultipartAssembler } from '../../src/protocol/multipart';
import { Clock, DecodedMessage, Handler, PaneIO, PaneProtocol, scopeK } from '../../src/protocol/pane-protocol';
import { countingShortIds, Scope } from '../../src/protocol/scopes';
import { TokenBucket } from '../../src/protocol/x-rate';
import { parseBody } from '../../src/protocol/wire';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const out = (body: string) => enc(`\x1b]1338;${body}\x07`);
const tick = () => new Promise((r) => setTimeout(r, 0));

class FakeClock implements Clock {
  t = 0;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  now() { return this.t; }
  setTimer(fn: () => void, ms: number) { const id = this.next++; this.timers.push({ at: this.t + ms, fn, id }); return id; }
  clearTimer(id: unknown) { this.timers = this.timers.filter((x) => x.id !== id); }
  advance(to: number) {
    this.t = to;
    for (const due of this.timers.filter((x) => x.at <= to)) { this.clearTimer(due.id); due.fn(); }
  }
}

function pane(window: WindowLivePages | null = null) {
  const clock = new FakeClock();
  const written: string[] = [];
  const io: PaneIO = {
    writeTerminal: () => {},
    writePty: (d) => written.push(dec(d)),
    metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
    requestFrame: () => {},
    promptConsent: vi.fn(),
  };
  const p = new PaneProtocol(io, clock, 'y', countingShortIds(), window);
  const replies = () => written.splice(0).map((w) => w.replace(/^\x011338;/, '').replace(/\x07$/, ''));
  return { p, clock, replies };
}

function recorder(commands: string[]) {
  const seen: { cmd: string; k: string; data: string | null }[] = [];
  const h: Handler = {
    commands,
    handle: (m: DecodedMessage, s: Scope) => { seen.push({ cmd: m.cmd, k: scopeK(s), data: m.data && dec(m.data) }); },
    scopeEnded: () => {},
    dispose: () => {},
  };
  return { h, seen };
}

/** A 6-character scope key, n in Base62. */
const key = (n: number) => encodeBase62(n).padStart(6, '0');

describe('scopes per pane (RFC 3.8)', () => {
  it(`past ${SCOPES_PER_PANE}, ends the oldest output-only scope to make room`, () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    for (let n = 1; n <= SCOPES_PER_PANE; n++) t.p.feed(out(`sc;k=${key(n)}`));
    t.p.feed(out(`sc;k=${key(100)};h`));
    expect(t.replies()).toEqual([`sr;k=${key(100)};s=1;cs=y`]);
    t.p.feed(out(`sc;k=${key(101)}`));
    t.p.feed(out(`c;k=${key(1)};i=0;cb=0:PGI+`)); // key 1 was the oldest: ended
    t.p.feed(out(`c;k=${key(2)};i=0;cb=0:PGI+`)); // key 2 made room for 101
    t.p.feed(out(`c;k=${key(3)};i=0;cb=0:PGI+`));
    t.p.feed(out(`c;k=${key(101)};i=0;cb=0:PGI+`));
    expect(r.seen.map((s) => s.k)).toEqual([key(3), key(101)]);
  });

  it(`refuses a scope only when all ${SCOPES_PER_PANE} are handshake scopes: an sr without s, or an output-only sc ignored`, () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    for (let n = 1; n <= SCOPES_PER_PANE; n++) t.p.feed(out(`sc;k=${key(n)};h`));
    t.replies();
    t.p.feed(out(`sc;k=${key(100)};h`));
    expect(t.replies()).toEqual([`sr;k=${key(100)};cs=y`]);
    t.p.feed(out(`sc;k=${key(101)}`));
    t.p.feed(out(`c;k=${key(101)};i=0;cb=0:PGI+`));
    expect(r.seen).toEqual([]);
    // Opening a key again ends its scope first: it is not one more.
    t.p.feed(out(`sc;k=${key(1)};h`));
    expect(t.replies()).toEqual([`sr;k=${key(1)};s=${encodeBase62(SCOPES_PER_PANE + 1)};cs=y`]);
  });
});

describe('ms subscriptions per scope (RFC 3.8)', () => {
  it(`keeps ${SUBSCRIPTIONS_PER_SCOPE}, and refuses a new handle past them with le`, () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    for (let n = 0; n < SUBSCRIPTIONS_PER_SCOPE; n++) t.p.feed(out(`ms;k=1;h=h${n};r`));
    expect(t.replies()).toHaveLength(SUBSCRIPTIONS_PER_SCOPE);
    t.p.feed(out('ms;k=1;h=extra;r'));
    expect(t.replies()).toEqual(['le;k=1;c=ms;h=extra']);
    // A handle already held changes its flags; a cancelled one makes room.
    t.p.feed(out('ms;k=1;h=h0;c'));
    expect(t.replies()).toEqual(['mr;h=h0;k=1;c=80']);
    t.p.feed(out('ms;k=1;h=h1'));
    t.p.feed(out('ms;k=1;h=extra;r'));
    expect(t.replies()).toEqual(['mr;h=extra;k=1;r=24']);
  });
});

describe('multipart transfers at once (RFC 3.8)', () => {
  const first = (m: MultipartAssembler, body: string) => m.add(parseBody(body)!, 0);

  it(`refuses a new transfer past ${TRANSFERS_PER_SCOPE} of one scope or ${TRANSFERS_PER_PANE} of the pane`, () => {
    const m = new MultipartAssembler();
    for (let i = 0; i < TRANSFERS_PER_SCOPE; i++) expect(first(m, `c;k=1;i=${i};cb=0;p:AAAA`).kind).toBe('pending');
    expect(first(m, 'c;k=1;i=9;cb=0;p:AAAA')).toMatchObject({ kind: 'refused', message: { cmd: 'c' } });
    // A message in one part is never refused, nor a first part that replaces its own transfer.
    expect(first(m, 'c;k=1;i=9;cb=0:AAAA').kind).toBe('complete');
    expect(first(m, 'c;k=1;i=0;cb=0;p:AAAA').kind).toBe('pending');
    for (let k = 2; k <= 4; k++) for (let i = 0; i < TRANSFERS_PER_SCOPE; i++) first(m, `c;k=${k};i=${i};cb=0;p:AAAA`);
    expect(first(m, 'cv;k=5;v=0;w=1;h=1;p:AAAA').kind).toBe('refused');
    m.dropScope('1');
    expect(first(m, 'cv;k=5;v=0;w=1;h=1;p:AAAA').kind).toBe('pending');
  });

  it('gives back held time once: only to a transfer whose last part came before the hold', () => {
    const m = new MultipartAssembler();
    m.add(parseBody('c;k=1;i=0;cb=0;p:AAAA')!, 0);
    m.add(parseBody('c;k=1;i=1;cb=0;p:AAAA')!, 0);
    m.add(parseBody('c;k=1;i=1;q;p:AAAA')!, 500); // came during a hold from 100 to 700: due at 10,500 already
    m.postpone(600, 100);
    m.expire(10_550);
    expect(m.add(parseBody('c;k=1;i=1;q:AAAA')!, 10_550).kind).toBe('dropped');
    expect(m.add(parseBody('c;k=1;i=0;q:AAAA')!, 10_550).kind).toBe('complete'); // due at 10,600
  });

  it(`gives a blob no overall timeout, only ${BLOB_PART_TIMEOUT_MS / 1000} s between parts`, () => {
    const m = new MultipartAssembler();
    m.add(parseBody('bl;k=1;v=0;n=a;p:AAAA')!, 0);
    expect(m.nextDeadline()).toBe(BLOB_PART_TIMEOUT_MS);
    m.add(parseBody('bl;k=1;v=0;n=a;q;p:AAAA')!, 50_000);
    m.expire(BLOB_PART_TIMEOUT_MS + 1);
    expect(m.nextDeadline()).toBe(50_000 + BLOB_PART_TIMEOUT_MS);
    m.expire(50_000 + BLOB_PART_TIMEOUT_MS);
    expect(m.add(parseBody('bl;k=1;v=0;n=a;q:BBBB')!, 200_000).kind).toBe('dropped');
  });

  it('counts a blob\'s bytes against the blob budget as they arrive, and lets them go however it ends', () => {
    let reserved = 0;
    const room = { reserve: (n: number) => (reserved + n <= 6 ? ((reserved += n), true) : false), unreserve: (n: number) => { reserved -= n; } };
    const m = new MultipartAssembler(undefined, room);
    expect(m.add(parseBody('bl;k=1;v=0;n=a;p:AAAA')!, 0).kind).toBe('pending');
    expect(reserved).toBe(3);
    expect(m.add(parseBody('bl;k=1;v=0;n=b;p:AAAA')!, 0).kind).toBe('pending');
    expect(m.add(parseBody('bl;k=1;v=0;n=b;q;p:AAAA')!, 0)).toMatchObject({ kind: 'refused', message: { cmd: 'bl' } });
    expect(reserved).toBe(3);
    expect(m.add(parseBody('bl;k=1;v=0;n=a;q:AAAA')!, 0).kind).toBe('complete');
    expect(reserved).toBe(0);
    m.add(parseBody('bl;k=1;v=0;n=c;p:AAAA')!, 0);
    m.dropScope('1');
    expect(reserved).toBe(0);
    m.add(parseBody('bl;k=1;v=0;n=c;p:AAAA')!, 0);
    m.expire(BLOB_PART_TIMEOUT_MS);
    expect(reserved).toBe(0);
    // Other commands are not blobs.
    m.add(parseBody('c;k=1;i=0;cb=0;p:AAAAAAAAAAAA')!, 0);
    expect(reserved).toBe(0);
  });

  it('tells a handshake program its refused transfer, a blob\'s included, with le', () => {
    const t = pane();
    t.p.addHandler(recorder(['c']).h);
    t.p.addHandler(recorder(['bl']).h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    for (let i = 0; i < TRANSFERS_PER_SCOPE; i++) t.p.feed(out(`c;k=1;i=${i};cb=0;p:AAAA`));
    t.p.feed(out('c;k=1;i=7;cb=0;p:AAAA'));
    expect(t.replies()).toEqual(['le;k=1;c=c;i=7']);
    t.p.feed(out('bl;k=1;v=0;n=a;h=AAAAAAAAAAAAAAAAAAAAAA;p:AAAA'));
    // Not be: a program answers be at most once per name and hash (RFC 9.9), and this refusal may pass.
    expect(t.replies()).toEqual(['le;k=1;c=bl;v=0;n=a;h=AAAAAAAAAAAAAAAAAAAAAA']);
    t.p.feed(out('bl;k=1;v=0;n=a!;h=AAAAAAAAAAAAAAAAAAAAAA;p:AAAA'));
    expect(t.replies()).toEqual(['le;k=1;c=bl;v=0;h=AAAAAAAAAAAAAAAAAAAAAA']); // a name outside 9.9's grammar is never echoed
  });
});

describe('x from programs, per pane (RFC 3.8)', () => {
  it('is 1000 messages and 8 MiB a second, in bursts of twice that', () => {
    expect([X_MESSAGES_PER_SECOND, X_BYTES_PER_SECOND, X_BURST_SECONDS]).toEqual([1000, 8 * 1024 * 1024, 2]);
  });

  it('a token bucket: what it holds goes at once, then the wait until it refills', () => {
    const b = new TokenBucket(1000, 2000, 0);
    expect(b.take(2000, 0)).toBe(0);
    expect(b.take(1, 0)).toBe(1);
    expect(b.take(1, 1)).toBe(1);
    expect(b.take(1, 10)).toBe(0);
    expect(b.take(5000, 10_000)).toBe(3000);
  });

  it('past the burst, holds the pane\'s stream (its acknowledgements with it) until the bucket refills; nothing is dropped', async () => {
    const t = pane();
    const r = recorder(['x:v']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    const burst = X_MESSAGES_PER_SECOND * X_BURST_SECONDS;
    for (let n = 0; n <= burst; n++) t.p.feed(out('x;k=1;v=0:e30='));
    const parsed = vi.fn();
    t.p.afterFeed(parsed);
    await tick();
    expect(r.seen).toHaveLength(burst);
    expect(parsed).not.toHaveBeenCalled();
    t.clock.advance(1);
    await tick();
    expect(r.seen).toHaveLength(burst + 1);
    expect(parsed).toHaveBeenCalled();
  });

  it('a handler that returns a promise holds the stream until it settles', async () => {
    const t = pane();
    let release!: () => void;
    t.p.addHandler({ commands: ['c'], handle: () => new Promise<void>((r) => { release = r; }), scopeEnded: () => {}, dispose: () => {} });
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(out('c;k=AAAAAA;i=0;cb=0:PGI+'));
    const parsed = vi.fn();
    t.p.afterFeed(parsed);
    await tick();
    expect(parsed).not.toHaveBeenCalled();
    release();
    await tick();
    expect(parsed).toHaveBeenCalled();
  });
});

describe('the pane\'s live pages (RFC 3.8)', () => {
  it('are one ledger for every handler, in the window\'s total until the pane is disposed', () => {
    const win = new WindowLivePages();
    const t = pane(win);
    t.p.pages.add({ scope: {}, end: () => {} });
    expect(win.size).toBe(1);
    t.p.dispose();
    expect(win.size).toBe(0);
  });
});

describe('the RFC states the same limits (3.8)', () => {
  const rfc = readFileSync(resolve(__dirname, '..', '..', 'reference', 'designs', 'termpaper-rfc.md'), 'utf8');
  const table = rfc.slice(rfc.indexOf('## Limits {#limits}'), rfc.indexOf('# Command summary {#command-summary}'));
  const row = (resource: string) => table.split('\n').find((line) => line.startsWith(`| ${resource}`)) ?? '';
  const MiB = 1024 * 1024;

  it('in one table, with each number limits.ts keeps', () => {
    expect(row('Message, either direction')).toContain(`${MAX_MESSAGE.toLocaleString('en')} bytes`);
    expect(row('Assembled message')).toContain(`${ASSEMBLED_BYTES / MiB} MiB`);
    expect(row('Blob, after')).toContain(`${BLOB_BYTES / MiB} MiB`);
    expect(row('Time between parts')).toContain(`${PART_TIMEOUT_MS / 1000} s; for a blob, ${BLOB_PART_TIMEOUT_MS / 1000} s`);
    expect(row('Transfers at once')).toContain(`${TRANSFERS_PER_SCOPE} per scope, ${TRANSFERS_PER_PANE} per pane`);
    expect(row('Open scopes')).toContain(`${SCOPES_PER_PANE} per pane`);
    expect(row('`ms` subscriptions')).toContain(`${SUBSCRIPTIONS_PER_SCOPE} per scope`);
    expect(row('Live pages')).toContain(`${LIVE_PAGES_PER_SCOPE} per scope; ${LIVE_PAGES_PER_PANE} per pane`);
    expect(row('A canvas page that has not loaded')).toContain(`${PAGE_QUEUE_MESSAGES} messages or ${PAGE_QUEUE_BYTES / MiB} MiB`);
    expect(row('A canvas page that has not loaded')).toContain(`waits ${PAGE_LOAD_MS / 1000} s for it to load`);
    expect(row('Textures')).toContain(`${MAX_TEXTURES} per pane`);
    expect(row('Canvas size')).toContain(`${MAX_CANVAS_SIZE} × ${MAX_CANVAS_SIZE} pixels`);
    expect(row('`dr` size')).toContain(`${DRAW_RECT_ROWS} rows`);
    expect(row('`x` from programs')).toContain(`${X_MESSAGES_PER_SECOND} messages and ${X_BYTES_PER_SECOND / MiB} MiB a second`);
    expect(row('Events waiting for `ir`')).toContain(`${INPUT_WAITING_PER_SCOPE} per scope`);
  });

  it('and no longer states them three ways', () => {
    expect(rfc).not.toContain('Terminals MUST support at least 8 live canvases');
    expect(rfc).not.toContain('Terminals SHOULD enforce');
    expect(rfc).not.toContain('Every implementation MUST accept a multipart message');
    expect(rfc).not.toMatch(/^\| 25 \| 9\.5 \|/m);
  });
});

describe('holding the stream for backpressure (RFC 3.8, 6.6)', () => {
  it('does not count toward a lapse or a part timeout', async () => {
    const t = pane();
    const seen: string[] = [];
    let release!: () => void;
    t.p.addHandler({
      commands: ['c'],
      handle: (m) => {
        seen.push(String(m.keys.get('i')));
        if (m.keys.get('i') === '1') return new Promise<void>((r) => { release = r; });
      },
      scopeEnded: () => {},
      dispose: () => {},
    });
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.feed(out('c;k=1;i=0;cb=0;p:AAAA')); // a transfer in progress
    t.p.feed(out('c;k=1;i=1;cb=0:PGI+')); // held, as by a page that has not loaded or the x rate
    t.p.feed(out('hb;k=1'));
    t.clock.advance(12_000); // past a lapse (6 s) and a part timeout (10 s), all of it held
    await tick();
    expect(t.replies()).toEqual([]);
    release();
    await tick();
    expect(t.replies()[0]).toMatch(/^hr;k=1;y;/);
    t.p.feed(out('c;k=1;i=0;q:AAAA'));
    expect(seen).toEqual(['1', '0']);
    // Unheld, the clocks run again.
    t.clock.advance(12_000 + 6001);
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual(['hr;k=1']);
  });
});

describe('holding the stream, end to end (RFC 3.8, 6.6)', () => {
  it('an x flood past the burst, paced for more than a lapse, with an hb behind it: the scope stays live', async () => {
    const t = pane();
    const r = recorder(['x:v']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    const burst = X_MESSAGES_PER_SECOND * X_BURST_SECONDS;
    const paced = 7000; // 7 s at 1000 a second
    for (let n = 0; n < burst + paced; n++) t.p.feed(out('x;k=1;v=0:e30='));
    t.p.feed(out('hb;k=1'));
    for (let ms = 1; r.seen.length < burst + paced && ms < 2 * paced; ms++) {
      t.clock.advance(ms);
      for (let i = 0; i < 4; i++) await Promise.resolve();
    }
    await tick();
    expect(r.seen).toHaveLength(burst + paced);
    expect(t.clock.now()).toBeGreaterThan(6000);
    expect(t.replies()[0]).toMatch(/^hr;k=1;y;/);
  });

  it('a page that never loads holds the stream until it ends at 10 s; then a silent program lapses 6 s later', async () => {
    vi.useFakeTimers();
    try {
      const { CanvasHandler } = await import('../../src/protocol/handlers/canvas');
      const { fakeFactory, fakeTerminal } = await import('../canvas/fakes');
      const written: string[] = [];
      const io: PaneIO = {
        writeTerminal: () => {},
        writePty: (d) => written.push(dec(d).replace(/^\x011338;/, '').replace(/\x07$/, '')),
        metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
        requestFrame: () => {},
        promptConsent: vi.fn(),
      };
      const p = new PaneProtocol(io, { now: () => Date.now(), setTimer: (fn, ms) => setTimeout(fn, ms), clearTimer: (x) => clearTimeout(x as never) }, 'y', countingShortIds(), null);
      const { factory, pages } = fakeFactory(false, true);
      p.addHandler(new CanvasHandler(fakeTerminal(), p, factory, document.createElement('div')));
      p.feed(out('sc;k=AAAAAA;h'));
      p.feed(out(`cv;k=1;v=0;w=8;h=8:${btoa('<p>')}`));
      await vi.advanceTimersByTimeAsync(0);
      pages[0].backlog!.bytes = 16 * 1024 * 1024; // it holds all it may
      p.feed(out(`x;k=1;v=0:${btoa('{"name":"m","data":1}')}`));
      p.feed(out('hb;k=1'));
      written.splice(0);
      await vi.advanceTimersByTimeAsync(9000);
      expect(written).toEqual([]); // held: the hb waits, and nothing lapses
      await vi.advanceTimersByTimeAsync(1000); // the page's 10 s are up: it ends, and the stream goes on
      expect(written).toContain('e;k=1;v=0');
      expect(written.some((w) => /^hr;k=1;y;/.test(w))).toBe(true);
      written.splice(0);
      await vi.advanceTimersByTimeAsync(6001); // silent since: it lapses
      p.feed(out('hb;k=1'));
      await vi.advanceTimersByTimeAsync(0);
      expect(written).toEqual(['hr;k=1']);
      p.dispose();
    } finally {
      vi.useRealTimers();
    }
  });
});
