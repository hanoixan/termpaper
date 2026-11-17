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

const scopeOf = (short: string | null, handshake = true) => ({ key: 'abcdef', short, handshake, hash: 0n, deadline: 0 }) as unknown as Scope;
const keys = (s: string) => parseBody(s)!.keys;
const KEY = { key: 'a', code: 'KeyA', alt: false, ctrl: false, shift: false, meta: false, repeat: false };

interface Page extends InputPage {
  posted: { name: string; data: any }[];
  set(h: Partial<Handlers>): void;
  shown: boolean;
  at: boolean;
  outlined: boolean;
  alive: boolean;
}

function page(scope: Scope, config: InputConfig, index = 0, item: 'i' | 'v' = 'i'): Page {
  let handlers: Handlers = NO_HANDLERS;
  const p: Page = {
    scope, item, index, posted: [], shown: true, at: false, outlined: false, alive: true,
    config: () => config,
    handlers: () => handlers,
    set: (h) => { handlers = { ...handlers, ...h }; },
    post: (m) => p.posted.push(m as any),
    live: () => p.alive,
    onScreen: () => p.shown,
    under: () => p.at,
    outline: (on) => { p.outlined = on; },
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
    expect(FIRST).toEqual({ focus: 'f', accepts: new Set(['k', 'm', 'b', 'w']), routed: false });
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
      expect({ focus: config.focus, accepts: [...config.accepts].sort().join(''), routed: config.routed }, v.body)
        .toEqual({ ...v.config, accepts: [...v.config.accepts].sort().join('') });
    }
  });
});

describe('PageInput: what each kind does over a page', () => {
  it('offers only what is accepted and has a handler; modal pages keep today\'s behaviour', () => {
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
    expect(t.input.mode(t.p, 'k')).toBe('today');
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
    expect(verdicts[1]).toEqual({ claimed: false, focus: false, route: 'c' });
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
    expect(p.posted.map((m) => m.data.event.x)).toEqual([1, 9, 3]);
    const scrolled: number[] = [];
    for (let i = 0; i < 3; i++) t.input.offer(p, 'w', { dx: 0, dy: 10 }, (v, e) => { if (!v.claimed) scrolled.push(Number(e.dy)); });
    const wheel = p.posted.filter((m) => m.data.kind === 'w');
    t.input.answer(p, { n: wheel[0]!.data.n, claimed: false });
    const next = p.posted.filter((m) => m.data.kind === 'w');
    expect(next.map((m) => m.data.event.dy)).toEqual([10, 20]);
    t.input.answer(p, { n: next[1]!.data.n, claimed: false });
    expect(scrolled).toEqual([10, 20]);
  });
});
