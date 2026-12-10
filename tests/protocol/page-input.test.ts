import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  type Handlers, type InputConfig, type InputPage, MODAL, NO_HANDLERS, PageInput, inputConfigScript, parseHandlers, parseInputConfig,
  type Verdict,
} from '../../src/protocol/page-input';
import { INPUT_ANSWER_MS, INPUT_ROUTE_MS, INPUT_TIMEOUTS_IN_A_ROW, INPUT_WAITING_PER_SCOPE } from '../../src/protocol/limits';
import type { Clock, DecodedMessage } from '../../src/protocol/pane-protocol';
import type { Scope } from '../../src/protocol/scopes';
import { parseBody, type KeyValue } from '../../src/protocol/wire';

class FakeClock implements Clock {
  t = 0;
  private timers: { at: number; fn: () => void; id: number }[] = [];
  private next = 1;
  now() { return this.t; }
  setTimer(fn: () => void, ms: number) { const id = this.next++; this.timers.push({ at: this.t + ms, fn, id }); return id; }
  clearTimer(id: unknown) { this.timers = this.timers.filter((x) => x.id !== id); }
  advance(ms: number) {
    this.t += ms;
    for (;;) {
      const due = this.timers.filter((x) => x.at <= this.t).sort((a, b) => a.at - b.at)[0];
      if (!due) return;
      this.clearTimer(due.id);
      due.fn();
    }
  }
}

const scopeOf = (short: string | null, handshake = true) => ({ key: 'abcdef', short, handshake, hash: 0n, deadline: 1e9 }) as unknown as Scope;
const keys = (s: string) => parseBody(s)!.keys;
const KEY = { key: 'a', code: 'KeyA', alt: false, ctrl: false, shift: false, meta: false, repeat: false };

interface Page extends InputPage {
  posted: { name: string; data: any }[];
  set(h: Partial<Handlers>): void;
  shown: boolean;
  at: boolean;
  outlined: boolean;
  alive: boolean;
  keyboard: boolean;
}

function page(scope: Scope, config: InputConfig, index = 0, item: 'i' | 'v' = 'i'): Page {
  let handlers: Handlers = NO_HANDLERS;
  const p: Page = {
    scope, item, index, posted: [], shown: true, at: false, outlined: false, alive: true, keyboard: false,
    config: () => config,
    handlers: () => handlers,
    set: (h) => { handlers = { ...handlers, ...h }; },
    post: (m) => p.posted.push(m as any),
    live: () => p.alive,
    onScreen: () => p.shown,
    under: () => p.at,
    outline: (on) => { p.outlined = on; },
    hasKeyboard: () => p.keyboard,
  };
  return p;
}

function setup() {
  const clock = new FakeClock();
  const sent: { cmd: string; keys: [string, KeyValue][]; payload: string | null; scope: Scope }[] = [];
  const typed: string[] = [];
  let live = true;
  const input = new PageInput({
    send: (cmd, k, payload, scope) => {
      if (!live) return false;
      sent.push({ cmd, keys: [...k] as [string, KeyValue][], payload, scope });
      return true;
    },
    writePty: (d) => typed.push(d),
  }, clock);
  const wire = () => sent.splice(0).map((m) => `${m.cmd};${m.keys.map(([k, v]) => (v === true ? k : `${k}=${v}`)).join(';')}${m.payload ? `:${atob(m.payload)}` : ''}`);
  const route = (scope: Scope, body: string) => input.handle({ ...parseBody(body)!, data: null } as DecodedMessage, scope);
  return { clock, input, sent, typed, wire, route, die: () => { live = false; } };
}

const FIRST = parseInputConfig(keys('c;h=1'), true);
const ROUTED = parseInputConfig(keys('c;rf'), true);

describe('the input keys on c and cv (RFC 7.4)', () => {
  it('are first focus and every kind by default, for a page made without them too', () => {
    expect(FIRST).toEqual({ focus: 'f', accepts: new Set(['k', 'm', 'b', 'w']), routed: false, signalKeys: true });
  });

  it('read fo, ac (unknown letters ignored, so ac=0 is none) and rf', () => {
    expect(parseInputConfig(keys('c;fo=m'), true).focus).toBe('m');
    expect(parseInputConfig(keys('c;fo=x'), true).focus).toBe('f');
    expect([...parseInputConfig(keys('c;ac=bmz'), true).accepts]).toEqual(['b', 'm']);
    expect(parseInputConfig(keys('c;ac=0'), true).accepts.size).toBe(0);
    expect(parseBody('c;ac=')).toBeNull(); // an empty value is malformed (RFC 3.1)
    expect(parseInputConfig(keys('c;ac'), true).accepts.size).toBe(4);
    expect(parseInputConfig(keys('c;rf'), true).routed).toBe(true);
  });

  it('give an output-only scope modal focus, whatever it says', () => {
    expect(parseInputConfig(keys('c;fo=f;ac=k;rf'), false)).toBe(MODAL);
  });

  it('are told to the page before its own scripts', () => {
    expect(inputConfigScript(parseInputConfig(keys('c;ac=k'), true))).toBe(
      '<script>window.termpaper._configureInput({"focusMode":"first","accepts":{"key":true,"move":false,"button":false,"wheel":false}})</script>');
  });

  it('take a page\'s _handlers as booleans, anything else as none', () => {
    expect(parseHandlers({ key: true, pointer: 1, wheel: true })).toEqual({ key: true, pointer: false, wheel: true });
    expect(parseHandlers('x')).toEqual(NO_HANDLERS);
  });
});

describe('the shared page-input vectors (fixtures/1338/page-input.json)', () => {
  const vectors = JSON.parse(readFileSync(resolve(__dirname, '..', '..', 'fixtures', '1338', 'page-input.json'), 'utf8'));
  it('read as the clients mean them', () => {
    for (const v of vectors.pageKeys) {
      const config = parseInputConfig(parseBody(v.body)!.keys, true);
      expect({ focus: config.focus, accepts: [...config.accepts].sort().join(''), routed: config.routed, signalKeys: config.signalKeys }, v.body)
        .toEqual({ ...v.config, accepts: [...v.config.accepts].sort().join('') });
    }
  });
});

describe('PageInput: what each kind does over a page', () => {
  it('offers only what is accepted and has a handler; modal pages keep today\'s behavior', () => {
    const t = setup();
    const scope = scopeOf('3');
    const first = page(scope, parseInputConfig(keys('c;ac=kb'), true));
    const modal = page(scope, parseInputConfig(keys('c;fo=m'), true));
    t.input.add(first);
    t.input.add(modal);
    expect(t.input.mode(first, 'k')).toBe('today'); // no handler yet: as before
    first.set({ key: true, pointer: true });
    expect(t.input.mode(first, 'k')).toBe('offer');
    expect(t.input.mode(first, 'b')).toBe('offer');
    expect(t.input.mode(first, 'm')).toBe('terminal'); // not accepted
    expect(t.input.mode(first, 'w')).toBe('terminal');
    modal.set({ key: true, pointer: true, wheel: true });
    expect(t.input.mode(modal, 'k')).toBe('today');
    first.alive = false;
    expect(t.input.mode(first, 'k')).toBe('today');
  });
});

describe('PageInput: the key page', () => {
  it('is the page under the pointer, else the newest on screen, of pages that take keys; it is outlined', () => {
    const t = setup();
    const scope = scopeOf('3');
    const a = page(scope, FIRST, 0);
    const b = page(scope, FIRST, 1);
    const none = page(scope, FIRST, 2); // no key handler
    for (const p of [a, b, none]) t.input.add(p);
    expect(t.input.keyPage()).toBeNull();
    a.set({ key: true });
    b.set({ key: true });
    t.input.handlersChanged(b);
    expect(t.input.keyPage()).toBe(b);
    expect(b.outlined).toBe(true);
    b.shown = false;
    t.input.refresh();
    expect(t.input.keyPage()).toBe(a);
    expect([a.outlined, b.outlined]).toEqual([true, false]);
    b.shown = true;
    a.at = true;
    t.input.pointerAt({ x: 1, y: 1 });
    expect(t.input.keyPage()).toBe(a);
    t.input.pointerAt(null);
    expect(t.input.keyPage()).toBe(b);
  });

  it('is never a page of an output-only scope', () => {
    const t = setup();
    const p = page(scopeOf(null, false), parseInputConfig(keys('c'), false));
    p.set({ key: true });
    t.input.add(p);
    expect(t.input.keyPage()).toBeNull();
  });
});

describe('PageInput: keys on the direct path', () => {
  function keyed() {
    const t = setup();
    const p = page(scopeOf('3'), FIRST);
    p.set({ key: true });
    t.input.add(p);
    return { ...t, p };
  }

  it('types at once when there is no key page', () => {
    const t = setup();
    t.input.typed('a', KEY);
    t.input.typed('\x1b[200~paste', null);
    expect(t.typed).toEqual(['a', '\x1b[200~paste']);
  });

  it('offers a key to the key page, types it when left and drops it when claimed, in order', () => {
    const t = keyed();
    t.input.typed('a', KEY);
    t.input.typed('b', { ...KEY, key: 'b' });
    t.input.typed('pasted', null); // waits behind the keys offered
    expect(t.p.posted.map((m) => [m.name, m.data.n, m.data.kind, m.data.event.typed])).toEqual([['_offer', 1, 'k', 'a'], ['_offer', 2, 'k', 'b']]);
    expect(t.typed).toEqual([]);
    t.input.answer(t.p, { n: 2, claimed: false });
    expect(t.typed).toEqual([]); // b waits for a
    t.input.answer(t.p, { n: 1, claimed: true });
    expect(t.typed).toEqual(['b', 'pasted']);
    expect(t.sent).toEqual([]); // the program hears nothing new on the direct path
  });

  it(`counts a key the page does not answer in ${INPUT_ANSWER_MS} ms as left, and skips a page that keeps not answering`, () => {
    const t = keyed();
    for (let i = 0; i < INPUT_TIMEOUTS_IN_A_ROW; i++) {
      t.input.typed('x', KEY);
      t.clock.advance(INPUT_ANSWER_MS);
    }
    expect(t.typed).toEqual(['x', 'x', 'x']);
    // Offered nothing, and given nothing: not the keyboard either (a press is the terminal's).
    expect(t.input.mode(t.p, 'k')).toBe('terminal');
    expect(t.input.mode(t.p, 'b')).toBe('terminal');
    expect(t.input.keyPage()).toBeNull();
    t.input.typed('y', KEY);
    expect(t.typed).toEqual(['x', 'x', 'x', 'y']);
    // A late answer brings it back.
    t.input.answer(t.p, { n: 1, claimed: true });
    expect(t.input.keyPage()).toBe(t.p);
  });

  it('types the keys a page was offered when it ends', () => {
    const t = keyed();
    t.input.typed('a', KEY);
    t.input.remove(t.p);
    expect(t.typed).toEqual(['a']);
  });
});

describe('PageInput: the routed path (ie, ir, ia)', () => {
  function routed() {
    const t = setup();
    const scope = scopeOf('3');
    const p = page(scope, ROUTED, 0);
    p.set({ key: true, pointer: true, wheel: true });
    t.input.add(p);
    return { ...t, p, scope };
  }

  it('sends the event to the program, offers it to the page on r=p, and answers with ia', () => {
    const t = routed();
    t.input.typed('a', KEY);
    expect(t.wire()).toEqual(['ie;k=3;i=0;n=1;t=k:{"key":"a","code":"KeyA","alt":false,"ctrl":false,"shift":false,"meta":false,"repeat":false,"typed":"a"}']);
    expect(t.p.posted).toEqual([]);
    t.route(t.scope, 'ir;k=3;n=1;r=p');
    expect(t.p.posted.map((m) => m.data.n)).toEqual([1]);
    t.input.answer(t.p, { n: 1, claimed: false });
    expect(t.wire()).toEqual(['ia;k=3;n=1;c=n']);
    // The program's library types it, not the terminal.
    expect(t.typed).toEqual([]);
  });

  it('settles r=c and r=d without the page, a run of events at once', () => {
    const t = routed();
    const verdicts: Verdict[] = [];
    for (let i = 0; i < 3; i++) t.input.offer(t.p, 'b', { type: 'down', x: i, y: 0 }, (v) => verdicts.push(v));
    t.route(t.scope, 'ir;k=3;n=1-2;r=c');
    t.route(t.scope, 'ir;k=3;n=3;r=d');
    expect(verdicts.map((v) => v.route)).toEqual(['c', 'c', 'd']);
    expect(t.p.posted).toEqual([]);
    t.wire();
    expect(t.wire()).toEqual([]); // no ia for c or d
  });

  it(`stops waiting for a route after ${INPUT_ROUTE_MS} ms, and tells the program c=t`, () => {
    const t = routed();
    const verdicts: Verdict[] = [];
    t.input.offer(t.p, 'w', { x: 0, y: 0, dx: 0, dy: 3 }, (v) => verdicts.push(v));
    t.wire();
    t.clock.advance(INPUT_ROUTE_MS);
    expect(t.wire()).toEqual(['ia;k=3;n=1;c=t']);
    expect(verdicts).toEqual([{ claimed: false, focus: false, route: 'c' }]);
    t.route(t.scope, 'ir;k=3;n=1;r=p'); // too late: nothing
    expect(t.p.posted).toEqual([]);
  });

  it('answers c=t when the page does not answer in time, and c=y for a claim or a focus', () => {
    const t = routed();
    t.input.offer(t.p, 'b', { type: 'down', x: 0, y: 0 }, () => {});
    t.input.offer(t.p, 'b', { type: 'down', x: 0, y: 0 }, () => {});
    t.input.offer(t.p, 'b', { type: 'up', x: 0, y: 0 }, () => {});
    t.route(t.scope, 'ir;k=3;n=1-3;r=p');
    t.wire();
    t.input.answer(t.p, { n: 2, focus: true });
    t.input.answer(t.p, { n: 3, focus: true }); // only a press may take focus: a release so answered is left
    t.clock.advance(INPUT_ANSWER_MS);
    expect(t.wire()).toEqual(['ia;k=3;n=2;c=y', 'ia;k=3;n=3;c=n', 'ia;k=3;n=1;c=t']);
  });

  it('ignores a route for another scope, and a malformed one', () => {
    const t = routed();
    t.input.offer(t.p, 'b', { type: 'down' }, () => {});
    t.route(scopeOf('4'), 'ir;k=4;n=1;r=p');
    t.route(t.scope, 'ir;k=3;n=1;r=x');
    t.route(t.scope, 'ir;k=3;n=2-1;r=p');
    expect(t.p.posted).toEqual([]);
  });

  it(`holds keys and buttons past ${INPUT_WAITING_PER_SCOPE} events waiting for a route, and drops moves`, () => {
    const t = routed();
    for (let i = 0; i < INPUT_WAITING_PER_SCOPE; i++) t.input.offer(t.p, 'b', { type: 'down' }, () => {});
    const moved = vi.fn();
    t.input.offer(t.p, 'b', { type: 'up' }, () => {});
    expect(t.sent.length).toBe(INPUT_WAITING_PER_SCOPE);
    t.route(t.scope, 'ir;k=3;n=1;r=c');
    expect(t.sent.length).toBe(INPUT_WAITING_PER_SCOPE + 1); // the held release goes now
    t.input.offer(t.p, 'm', { type: 'move' }, moved);
    expect(moved).toHaveBeenCalledWith({ claimed: false, focus: false, route: 'd' }, { type: 'move' });
  });

  it('settles a scope\'s waits when it ends, and sends nothing to an ended scope', () => {
    const t = routed();
    const verdicts: Verdict[] = [];
    t.input.offer(t.p, 'b', { type: 'down' }, (v) => verdicts.push(v));
    t.input.scopeEnded(t.scope);
    expect(verdicts.length).toBe(1);
    t.die();
    t.input.offer(t.p, 'b', { type: 'down' }, (v) => verdicts.push(v));
    expect(verdicts[1]).toEqual({ claimed: false, focus: false, route: 'c', unsent: true });
  });
});

describe('PageInput: a key the terminal does itself (a font size key: keys/font-keys.ts)', () => {
  const PLUS = { ...KEY, key: '=', code: 'Equal', ctrl: true };

  it('is done at once with no key page, and nothing written', () => {
    const t = setup();
    const done = vi.fn();
    t.input.typed('', PLUS, { typed: '', instead: done });
    expect(done).toHaveBeenCalledTimes(1);
    expect(t.typed).toEqual([]);
  });

  it('is offered to the key page first: done when left, in its turn, and not when claimed', () => {
    const t = setup();
    const p = page(scopeOf('3'), FIRST);
    p.set({ key: true });
    t.input.add(p);
    const done = vi.fn();
    t.input.typed('a', KEY);
    t.input.typed('', PLUS, { typed: '', instead: done });
    t.input.typed('', PLUS, { typed: '', instead: done });
    expect(p.posted.map((m) => [m.data.n, m.data.event.key, m.data.event.typed])).toEqual([[1, 'a', 'a'], [2, '=', ''], [3, '=', '']]);
    t.input.answer(p, { n: 2, claimed: false });
    expect(done).not.toHaveBeenCalled(); // behind a, still offered
    t.input.answer(p, { n: 1, claimed: false });
    expect(done).toHaveBeenCalledTimes(1);
    t.input.answer(p, { n: 3, claimed: true });
    expect(done).toHaveBeenCalledTimes(1);
    expect(t.typed).toEqual(['a']);
  });

  it('on the routed path is done unless claimed, its program told it typed nothing', () => {
    const t = setup();
    const scope = scopeOf('3');
    const p = page(scope, ROUTED, 0);
    p.set({ key: true });
    t.input.add(p);
    const done = vi.fn();
    t.input.typed('', PLUS, { typed: '', instead: done });
    expect(t.wire()).toEqual(['ie;k=3;i=0;n=1;t=k:{"key":"=","code":"Equal","alt":false,"ctrl":true,"shift":false,"meta":false,"repeat":false,"typed":""}']);
    t.route(scope, 'ir;k=3;n=1;r=p');
    t.input.answer(p, { n: 1, claimed: false });
    expect(done).toHaveBeenCalledTimes(1);
    t.input.typed('', PLUS, { typed: '', instead: done });
    t.route(scope, 'ir;k=3;n=2;r=p');
    t.input.answer(p, { n: 2, claimed: true });
    expect(done).toHaveBeenCalledTimes(1);
    expect(t.typed).toEqual([]);
  });
});

describe('PageInput: moves and wheel turns are coalesced', () => {
  it('keeps the newest move while one waits, and adds wheel turns together', () => {
    const t = setup();
    const p = page(scopeOf('3'), FIRST);
    p.set({ pointer: true, wheel: true });
    t.input.add(p);
    for (let x = 1; x <= 3; x++) t.input.offer(p, 'm', { type: 'move', x }, () => {});
    t.input.offer(p, 'm', { type: 'leave', x: 9 }, () => {}); // never dropped
    expect(p.posted.map((m) => [m.data.event.type, m.data.event.x])).toEqual([['move', 1], ['leave', 9]]);
    t.input.answer(p, { n: 1, claimed: true });
    // The move that waited is dropped: the page never sees a move older than the leave after it.
    expect(p.posted.map((m) => m.data.event.x)).toEqual([1, 9]);
    t.input.offer(p, 'm', { type: 'move', x: 4 }, () => {});
    t.input.offer(p, 'm', { type: 'move', x: 5 }, () => {});
    t.input.answer(p, { n: 3, claimed: true });
    expect(p.posted.map((m) => m.data.event.x)).toEqual([1, 9, 4, 5]);
    const scrolled: number[] = [];
    for (const dy of [10, 20, 30]) t.input.offer(p, 'w', { dx: 0, dy, mode: 0 }, (v) => { if (!v.claimed) scrolled.push(dy); });
    const wheel = p.posted.filter((m) => m.data.kind === 'w');
    t.input.answer(p, { n: wheel[0]!.data.n, claimed: false });
    const next = p.posted.filter((m) => m.data.kind === 'w');
    expect(next.map((m) => m.data.event.dy)).toEqual([10, 50]);
    t.input.answer(p, { n: next[1]!.data.n, claimed: false });
    // Each turn left scrolls by its own amount: nothing lost to the merge.
    expect(scrolled).toEqual([10, 20, 30]);
  });

  it('settles a waiting wheel turn, unclaimed, when its page goes', () => {
    const t = setup();
    const p = page(scopeOf('3'), FIRST);
    p.set({ wheel: true });
    t.input.add(p);
    const verdicts: Verdict[] = [];
    for (const dy of [1, 2]) t.input.offer(p, 'w', { dx: 0, dy, mode: 0 }, (v) => verdicts.push(v));
    t.input.remove(p);
    // Both turns are heard as left to the terminal, so each still scrolls the pane.
    expect(verdicts.map((v) => v.claimed)).toEqual([false, false]);
  });

  it('merges wheel turns of one deltaMode only', () => {
    const t = setup();
    const p = page(scopeOf('3'), FIRST);
    p.set({ wheel: true });
    t.input.add(p);
    for (const [dy, mode] of [[1, 0], [3, 1], [40, 0]]) t.input.offer(p, 'w', { dx: 0, dy, mode }, () => {});
    t.input.answer(p, { n: 1, claimed: true });
    expect(p.posted.map((m) => [m.data.event.dy, m.data.event.mode])).toEqual([[1, 0], [3, 1]]);
  });
});

describe('PageInput: order across pages and paths (review I6, M1)', () => {
  it('sends a routed key only once a key held for another page before it is settled', () => {
    const t = setup();
    const direct = page(scopeOf('3'), FIRST, 0);
    const routed = page(scopeOf('3'), ROUTED, 1);
    for (const p of [direct, routed]) { p.set({ key: true }); t.input.add(p); }
    routed.shown = false; // the direct page is the key page
    t.input.typed('l', KEY);
    routed.shown = true;
    direct.shown = false; // now the routed one is
    t.input.typed('s', { ...KEY, key: 's' });
    expect(t.wire()).toEqual([]); // s waits: l is still with its page
    t.input.answer(direct, { n: 1, claimed: false });
    expect(t.typed).toEqual(['l']);
    expect(t.wire().map((w) => w.split(':')[0])).toEqual(['ie;k=3;i=1;n=1;t=k']);
  });

  it('lets routed keys of one program go on together', () => {
    const t = setup();
    const p = page(scopeOf('3'), ROUTED);
    p.set({ key: true });
    t.input.add(p);
    t.input.typed('a', KEY);
    t.input.typed('b', { ...KEY, key: 'b' });
    expect(t.wire().length).toBe(2);
  });

  it('types a routed key the program was never sent when its page ends', () => {
    const t = setup();
    const p = page(scopeOf('3'), ROUTED);
    p.set({ key: true, pointer: true });
    t.input.add(p);
    for (let i = 0; i < INPUT_WAITING_PER_SCOPE; i++) t.input.offer(p, 'b', { type: 'down' }, () => {});
    t.input.typed('k', KEY); // held: past the waiting limit
    t.input.remove(p);
    expect(t.typed).toEqual(['k']);
  });
});

describe('PageInput: no key page while a page has the keyboard, or after a prompt (review M4, M5)', () => {
  it('offers no first-focus page the keys while a page of the pane has modal focus', () => {
    const t = setup();
    const first = page(scopeOf('3'), FIRST, 0);
    const modal = page(scopeOf('3'), parseInputConfig(keys('c;fo=m'), true), 1);
    first.set({ key: true });
    t.input.add(first);
    t.input.add(modal);
    expect(t.input.keyPage()).toBe(first);
    modal.keyboard = true;
    t.input.refresh();
    expect(t.input.keyPage()).toBeNull();
    expect(first.outlined).toBe(false);
  });

  it('offers no keys to a page whose program has not been heard from since the shell\'s prompt', () => {
    const t = setup();
    const scope = { key: 'abcdef', short: '3', handshake: true, hash: 0n, deadline: 6000 } as unknown as Scope;
    const p = page(scope, FIRST);
    p.set({ key: true });
    t.input.add(p);
    expect(t.input.keyPage()).toBe(p);
    t.input.promptMark();
    expect(t.input.keyPage()).toBeNull();
    (scope as { deadline: number }).deadline = 100 + 6000; // its next heartbeat
    expect(t.input.keyPage()).toBe(p);
  });

  it('leaves a page made after the prompt mark alone, however late xterm parses the mark', () => {
    const later: (() => void)[] = [];
    const clock = { now: () => 0, setTimer: () => 0, clearTimer: () => {} };
    const input = new PageInput({ send: () => true, writePty: () => {}, atStream: (fn) => later.push(fn) }, clock);
    const scope = { key: 'abcdef', short: '3', handshake: true, hash: 0n, deadline: 6000 } as unknown as Scope;
    const p = page(scope, FIRST);
    p.set({ key: true });
    input.add(p);
    input.promptMark(); // the mark before the program's page, parsed only now
    expect(input.keyPage()).toBe(p);
    for (const fn of later) fn(); // the stream reaches the page
    input.promptMark(); // a mark after it: the program may have ended
    expect(input.keyPage()).toBeNull();
  });
});

describe('PageInput: re-review (N1, N5) and Ctrl+C', () => {
  it('holds a routed key behind bytes the terminal has still to write (a paste after a key still offered)', () => {
    const t = setup();
    const p = page(scopeOf('3'), ROUTED);
    p.set({ key: true });
    t.input.add(p);
    t.input.typed('a', KEY); // routed: sent at once
    t.input.typed('PASTE', null); // settled, waiting behind a
    t.input.typed('b', { ...KEY, key: 'b' });
    expect(t.wire().map((w) => w.split(':')[0])).toEqual(['ie;k=3;i=0;n=1;t=k']); // b waits for the paste
    t.route(p.scope, 'ir;k=3;n=1;r=c');
    expect(t.typed).toEqual(['PASTE']);
    expect(t.wire().map((w) => w.split(':')[0])).toEqual(['ie;k=3;i=0;n=2;t=k']);
  });

  it('offers a skipped page again 10 s later, and skips it again after one more unanswered offer', () => {
    const t = setup();
    const p = page(scopeOf('3'), FIRST);
    p.set({ key: true });
    t.input.add(p);
    for (let i = 0; i < 3; i++) {
      t.input.typed('x', KEY);
      t.clock.advance(200);
    }
    expect(t.input.mode(p, 'k')).toBe('terminal');
    t.clock.advance(10_000);
    expect(t.input.mode(p, 'k')).toBe('offer');
    t.input.typed('y', KEY);
    t.clock.advance(200);
    expect(t.input.mode(p, 'k')).toBe('terminal');
  });

  it('offers Ctrl+C like any key to a page that asked for the signal keys (sk): claimed, kept; left on the direct path, written; left on the routed path, the program\'s', () => {
    const t = setup();
    const direct = page(scopeOf('3'), parseInputConfig(keys('c;sk'), true));
    direct.set({ key: true });
    t.input.add(direct);
    const ctrlC = { ...KEY, key: 'c', ctrl: true };
    t.input.typed('\x03', ctrlC);
    t.input.answer(direct, { n: 1, claimed: true });
    t.input.typed('\x03', ctrlC);
    t.input.answer(direct, { n: 2, claimed: false });
    expect(t.typed).toEqual(['\x03']);
    t.input.remove(direct);
    const routed = page(scopeOf('4'), parseInputConfig(keys('c;rf;sk'), true));
    routed.set({ key: true });
    t.input.add(routed);
    t.input.typed('\x03', ctrlC);
    t.route(routed.scope, 'ir;k=4;n=1;r=c');
    expect(t.typed).toEqual(['\x03']); // the program's library raises it, not the terminal
  });
});

describe('PageInput: Ctrl+C with the key page scrolled off the screen (owner retest, WSL and the Mac)', () => {
  it('offers it to no page: it is typed, and the program\'s client raises it (the first Ctrl+C ends the program)', () => {
    const t = setup();
    const blue = page(scopeOf('3'), FIRST);
    blue.set({ key: true });
    t.input.add(blue);
    blue.shown = false; // the program's lines pushed it above the screen
    t.input.typed('\x03', { ...KEY, key: 'c', ctrl: true });
    expect(t.wire()).toEqual([]);
    expect(blue.posted).toEqual([]);
    expect(t.typed).toEqual(['\x03']);
  });
});

describe('PageInput: the signal keys with sk=0 (final review F1: the C client\'s default)', () => {
  it('offers Ctrl+C, Ctrl+Z and Ctrl+\\ to no page whose program keeps them for the system: typed, for the tty', () => {
    const t = setup();
    const direct = page(scopeOf('3'), parseInputConfig(keys('c;sk=0'), true));
    direct.set({ key: true });
    t.input.add(direct);
    for (const [data, key] of [['\x03', 'c'], ['\x1a', 'z'], ['\x1c', '\\']] as const) t.input.typed(data, { ...KEY, key, ctrl: true });
    t.input.typed('x', KEY);
    expect(direct.posted.map((m) => (m as { name: string }).name)).toEqual(['_offer']); // x alone
    expect(t.typed).toEqual(['\x03', '\x1a', '\x1c']);
    t.input.remove(direct);
    const routed = page(scopeOf('4'), parseInputConfig(keys('c;rf;sk=0'), true));
    routed.set({ key: true });
    t.input.add(routed);
    t.input.typed('\x03', { ...KEY, key: 'c', ctrl: true });
    expect(t.wire()).toEqual([]); // not sent to the program to route: the tty's
    expect(t.typed[t.typed.length - 1]).toBe('\x03');
  });
});

describe('PageInput: keys in a keyboard mode (keys/pane-keys.ts)', () => {
  const WIN32_CTRL_ENTER = '\x1b[13;28;10;1;8;1_';
  const WIN32_CTRL_ENTER_UP = '\x1b[13;28;10;0;8;1_';

  it('writes a release only after its press, and only if the press was written', () => {
    const t = setup();
    const p = page(scopeOf('3'), FIRST);
    p.set({ key: true });
    t.input.add(p);
    const press = t.input.typed(WIN32_CTRL_ENTER, { ...KEY, key: 'Enter', code: 'Enter', ctrl: true });
    t.input.typed(WIN32_CTRL_ENTER_UP, null, { follows: press });
    expect(t.typed).toEqual([]); // the release waits behind its press
    t.input.answer(p, { n: 1, claimed: false });
    expect(t.typed).toEqual([WIN32_CTRL_ENTER, WIN32_CTRL_ENTER_UP]);
    const kept = t.input.typed(WIN32_CTRL_ENTER, { ...KEY, key: 'Enter', code: 'Enter', ctrl: true });
    t.input.typed(WIN32_CTRL_ENTER_UP, null, { follows: kept });
    t.input.answer(p, { n: 2, claimed: true });
    expect(t.typed).toEqual([WIN32_CTRL_ENTER, WIN32_CTRL_ENTER_UP]); // the page kept it: no release either
  });

  it("tells a routed page's program the key's legacy bytes, which its library types as ConPTY would give them", () => {
    const t = setup();
    const scope = scopeOf('3');
    const p = page(scope, ROUTED, 0);
    p.set({ key: true });
    t.input.add(p);
    t.input.typed('\x1b[65;30;97;1;0;1_', KEY, { typed: 'a' });
    expect(t.wire()[0]).toContain('"typed":"a"');
  });

  it('keeps Ctrl+C from a page whose program leaves the signal keys to the tty (sk=0), however the mode types it', () => {
    const t = setup();
    const p = page(scopeOf('3'), parseInputConfig(keys('c;sk=0'), true));
    p.set({ key: true });
    t.input.add(p);
    t.input.typed('\x1b[67;46;3;1;8;1_', { ...KEY, key: 'c', code: 'KeyC', ctrl: true });
    t.input.typed('\x1b[99;5u', { ...KEY, key: 'c', code: 'KeyC', ctrl: true });
    expect(p.posted).toEqual([]);
    expect(t.typed).toEqual(['\x1b[67;46;3;1;8;1_', '\x1b[99;5u']);
  });
});

describe('PageInput: bytes that type nothing hold back no routed key', () => {
  it("starts a routed key at once behind a release or a modifier's record (win32-input-mode), as behind nothing", () => {
    const t = setup();
    const scope = scopeOf('3');
    const p = page(scope, ROUTED, 0);
    p.set({ key: true });
    t.input.add(p);
    const a = t.input.typed('\x1b[65;30;97;1;0;1_', KEY, { typed: 'a' });
    t.input.typed('\x1b[65;30;97;0;0;1_', null, { follows: a, textless: true });
    t.input.typed('\x1b[16;42;0;1;16;1_', null, { textless: true });
    t.input.typed('\x1b[66;48;66;1;16;1_', { ...KEY, key: 'B', code: 'KeyB', shift: true }, { typed: () => 'B' });
    // Both keys went to the program to route, the second without waiting for the first's answer.
    expect(t.wire().map((w) => w.split(':')[0])).toEqual(['ie;k=3;i=0;n=1;t=k', 'ie;k=3;i=0;n=2;t=k']);
  });

  it("offers Ctrl+C on a layout whose letters are not Latin as Ctrl+C (sk=0 keeps it for the tty), and Ctrl+Z on AZERTY's Z", () => {
    const t = setup();
    const p = page(scopeOf('3'), parseInputConfig(keys('c;sk=0'), true));
    p.set({ key: true });
    t.input.add(p);
    t.input.typed('\x1b[1089;5u', { ...KEY, key: 'с', code: 'KeyC', ctrl: true });
    t.input.typed('\x1a', { ...KEY, key: 'z', code: 'KeyW', ctrl: true });
    expect(p.posted).toEqual([]);
    expect(t.typed).toEqual(['\x1b[1089;5u', '\x1a']);
  });
});
