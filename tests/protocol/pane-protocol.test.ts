// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import * as zlib from 'node:zlib';
import { log } from '../../src/log';
import { Clock, DecodedMessage, Handler, PaneIO, PaneProtocol, scopeK } from '../../src/protocol/pane-protocol';
import { Consent, Scope, ShortIdSource } from '../../src/protocol/scopes';
import { countingShortIds } from '../../src/protocol/scopes';
import { OscParser } from '../../src/protocol/stream';
import { inputParts } from '../../src/protocol/multipart';
import { MAX_DROP_BYTES } from '../../src/protocol/page-runtime';
import { encodeBase64Utf8 } from '../../src/protocol/wire';
import { loadVectors } from './vectors';

const enc = (s: string) => new TextEncoder().encode(s);
const dec = (b: Uint8Array) => new TextDecoder().decode(b);
const out = (body: string) => enc(`\x1b]1533;${body}\x07`);
/** Lets a stream released by the consent bar's answer run on (its steps are promise callbacks). */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

/**
 * Everything fed has been handled: the protocol's own chain of stream-order steps (its private promise,
 * which never rejects) is awaited until none is left. A compressed message is inflated in that chain, and
 * the text after it waits there, so a test waits for the inflate itself, however long the machine takes, and
 * not for a fixed time (vi.waitFor's second, which a loaded run of the whole suite outlasted).
 */
async function drained(p: PaneProtocol): Promise<void> {
  for (let chain = (p as unknown as { chain: Promise<void> | null }).chain; chain; chain = (p as unknown as { chain: Promise<void> | null }).chain) {
    await chain;
  }
}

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

/** Short ids 1, 2, 3 … unless a test passes the terminal's draws (Termpaper's own are random). */
function pane(consent: Consent = 'y', shortIds: ShortIdSource = countingShortIds()) {
  const clock = new FakeClock();
  const written: string[] = [];
  const text: string[] = [];
  const frames: (() => void)[] = [];
  const io: PaneIO = {
    writeTerminal: (d) => text.push(dec(d)),
    writePty: (d) => written.push(dec(d)),
    metrics: () => ({ rows: 24, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 384 }),
    requestFrame: (fn) => frames.push(fn),
    promptConsent: vi.fn(),
  };
  const p = new PaneProtocol(io, clock, consent, shortIds);
  const replies = () => written.splice(0).map((w) => w.replace(/^\x011533;/, '').replace(/\x07$/, ''));
  return { p, io, clock, written, text, frames, replies };
}

function recorder(commands: string[]) {
  const seen: { cmd: string; keys: Record<string, unknown>; data: string | null; k: string }[] = [];
  const ended: string[] = [];
  const h: Handler = {
    commands,
    handle: (m: DecodedMessage, s: Scope) => {
      seen.push({ cmd: m.cmd, keys: Object.fromEntries(m.keys), data: m.data && dec(m.data), k: scopeK(s) });
    },
    scopeEnded: (s: Scope, r) => ended.push(`${scopeK(s)}:${r}`),
    dispose: vi.fn(),
  };
  return { h, seen, ended };
}

interface Script {
  name: string;
  consent: Consent;
  /** What the terminal's random short id source draws, in order. */
  draws?: string[];
  steps: ({ at: number; send: string; replies: string[] } | { at: number; consent: Consent })[];
}

describe('PaneProtocol: scopes.json', () => {
  it.each(loadVectors<Script[]>('scopes'))('$name', async (script) => {
    const draws = [...(script.draws ?? [])];
    const t = pane(script.consent, () => {
      const id = draws.shift();
      if (id === undefined) throw new Error('the script drew more short ids than it lists');
      return id;
    });
    for (const step of script.steps) {
      t.clock.advance(step.at);
      if ('consent' in step) {
        t.p.setConsent(step.consent);
        await settle();
        continue;
      }
      t.p.feed(out(step.send));
      expect(t.replies()).toEqual(step.replies);
    }
  });
});

describe('PaneProtocol', () => {
  it('writes text and dispatches messages in stream order, even byte by byte', () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    const wire = 'A\x1b]1533;sc;k=BBBBBB\x07B\x1b]1533;c;k=BBBBBB;i=0;cb=1:PGI+aGk8L2I+\x07C';
    for (const ch of wire) t.p.feed(enc(ch));
    expect(t.text.join('')).toBe('ABC');
    expect(r.seen).toEqual([{ cmd: 'c', keys: { k: 'BBBBBB', i: '0', cb: '1' }, data: '<b>hi</b>', k: 'BBBBBB' }]);
  });

  it('ignores display messages before the handshake, for unknown k, and after a lapse', () => {
    const t = pane();
    const r = recorder(['c', 'x:i']);
    t.p.addHandler(r.h);
    t.p.feed(out('c;k=1;i=0;cb=1:PGI+'));
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.feed(out('c;k=9;i=0;cb=1:PGI+'));
    t.clock.advance(6001);
    t.p.feed(out('c;k=1;i=0;cb=1:PGI+'));
    expect(r.seen).toEqual([]);
    expect(t.written).toEqual([]);
  });

  it('only lets a handler write to a live handshake scope', () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.feed(out('sc;k=BBBBBB'));
    t.replies();
    const scopes = [t.p.scopes.find('1')!, t.p.scopes.find('BBBBBB')!];
    expect(t.p.send('x', [['k', '1'], ['i', '0']], 'AA==', scopes[0])).toBe(true);
    expect(t.p.send('x', [['k', 'BBBBBB'], ['i', '0']], 'AA==', scopes[1])).toBe(false);
    t.clock.advance(6001);
    expect(t.p.send('x', [['k', '1'], ['i', '0']], 'AA==', scopes[0])).toBe(false);
    expect(t.replies()).toEqual(['x;k=1;i=0:AA==']);
  });

  it('routes x and e by i or v, and ignores both or neither', () => {
    const t = pane();
    const lf = recorder(['x:i', 'e:i']);
    const cv = recorder(['x:v']);
    t.p.addHandler(lf.h);
    t.p.addHandler(cv.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    for (const b of ['x;k=1;i=0:e30=', 'x;k=1;v=0:e30=', 'x;k=1;i=0;v=0:e30=', 'x;k=1:e30=', 'e;k=1;i=0']) t.p.feed(out(b));
    expect(lf.seen.map((s) => s.cmd)).toEqual(['x', 'e']);
    expect(cv.seen.map((s) => s.cmd)).toEqual(['x']);
  });

  it('assembles interleaved multipart content of two scopes', () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(out('sc;k=BBBBBB'));
    t.p.feed(out('c;k=AAAAAA;i=0;cb=1;p:PGI+'));
    t.p.feed(out('c;k=BBBBBB;i=0;cb=2;p:PGk+'));
    t.p.feed(out('c;k=BBBBBB;i=0;q:aGk8L2k+'));
    t.p.feed(out('c;k=AAAAAA;i=0;q:aGk8L2I+'));
    expect(r.seen.map((s) => [s.k, s.data])).toEqual([['BBBBBB', '<i>hi</i>'], ['AAAAAA', '<b>hi</b>']]);
  });

  it('decodes a compressed message once, and writes later text only after it', async () => {
    const t = pane();
    const order: string[] = [];
    t.p.addHandler({
      commands: ['c'],
      handle: (m) => { order.push(`c:${dec(m.data!)}`); },
      scopeEnded: () => {},
      dispose: () => {},
    });
    (t.io as any).writeTerminal = (d: Uint8Array) => order.push(`text:${dec(d)}`);
    const gz = new Uint8Array(await new Response(
      new Response(enc('<b>z</b>')).body!.pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer());
    const b64 = btoa(String.fromCharCode(...gz));
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(enc(`\x1b]1533;c;k=AAAAAA;i=0;cb=0;z:${b64}\x07after`));
    await drained(t.p);
    expect(order).toEqual(['c:<b>z</b>', 'text:after']);
  });

  it('holds what follows the sc that raised the consent bar, prompts once, and shows it on Allow', async () => {
    const t = pane('p');
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(out('sc;k=BBBBBB'));
    t.p.feed(out('c;k=AAAAAA;i=0;cb=1:PGI+'));
    expect(r.seen).toEqual([]);
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
    t.p.setConsent('y');
    await settle();
    expect(r.seen.map((m) => m.k)).toEqual(['AAAAAA']);
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
  });

  it('tells handlers when scopes end, for every reason', () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.feed(out('sc;k=BBBBBB'));
    t.p.feed(out('sc;k=BBBBBB'));
    t.p.feed(out('sc;k=1;x'));
    t.p.foregroundChanged(5);
    t.p.feed(out('sc;k=CCCCCC;h'));
    t.p.foregroundChanged(6);
    t.p.processExited();
    expect(r.ended).toEqual(['BBBBBB:reopened', '1:ended', '2:lapsed', 'BBBBBB:exited']);
  });

  it('sends subscription updates once per frame, only for live scopes', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.feed(out('ms;k=1;h=s;r'));
    expect(t.replies()).toEqual(['sr;k=AAAAAA;s=1;cs=y', 'mr;h=s;k=1;r=24']);
    (t.io as any).metrics = () => ({ rows: 30, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 480 });
    t.p.resized();
    t.p.resized();
    expect(t.frames).toHaveLength(1);
    t.frames[0]();
    expect(t.replies()).toEqual(['mr;h=s;k=1;r=30']);
  });

  it('sends subscription updates at most once per 50 ms, by time, whatever the frame rate (RFC 5.4)', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.feed(out('ms;k=1;h=s;r'));
    t.replies();
    let rows = 30;
    (t.io as any).metrics = () => ({ rows, cols: 80, cellWidth: 8, cellHeight: 16, dpr: 1, widthPx: 640, heightPx: 480 });
    t.clock.advance(100);
    t.p.resized();
    t.frames.shift()!();
    expect(t.replies()).toEqual(['mr;h=s;k=1;r=30']);
    rows = 31;
    t.clock.advance(110);
    t.p.resized();
    expect(t.frames).toHaveLength(0);  // 10 ms after the last: waits for the interval
    t.clock.advance(150);
    expect(t.frames).toHaveLength(1);
    t.frames.shift()!();
    expect(t.replies()).toEqual(['mr;h=s;k=1;r=31']);
  });

  it('answers mq with the requested values', () => {
    const t = pane();
    t.p.feed(out('mq;h=q;r;c;cw;ch;dpr;wh;ww'));
    expect(t.replies()).toEqual(['mr;h=q;v=1;f=lf,cv,bl,ip,er;wh=384;ww=640;r=24;c=80;cw=8;ch=16;dpr=1']);
  });
});

/**
 * Any displayed byte stream (a cat'd file, curl, git log) can carry 1533 messages. A reply to one
 * goes to stdin, where whoever reads it (the shell) takes it as typed input: the terminal must never
 * echo text the stream chose, beyond the narrow grammars of handles, keys and short ids (RFC 11).
 */
describe('PaneProtocol: replies reaching the wrong reader (RFC 11)', () => {
  const hostileText = [
    'a b', ' x', '$(reboot)', '`id`', 'a&b|c>d', 'rm -rf ~', '"q"', "'q'", 'x\\y', '..', 'a-b', 'a_b', 'a.b', 'a/b',
    'x\x01y', '\x01', 'x\x1bz', 'tab\there', 'del\x7f', 'café', ' ', 'q'.repeat(17), 'q'.repeat(300),
  ];
  const feedAll = (t: ReturnType<typeof pane>, bodies: string[]) => { for (const b of bodies) t.p.feed(out(b)); };

  it('answers no mq whose handle is not 1 to 16 Base62 characters', () => {
    const t = pane();
    feedAll(t, hostileText.map((h) => `mq;h=${h};cs`));
    feedAll(t, ['mq;h;cs', 'mq;h=;cs', 'mq;cs']);
    expect(t.written).toEqual([]);
  });

  it('still answers mq with handles of 1 to 16 Base62 characters', () => {
    const t = pane();
    feedAll(t, ['mq;h=q;cs', `mq;h=${'Az09'.repeat(4)};cs`]);
    expect(t.replies()).toEqual(['mr;h=q;v=1;f=lf,cv,bl,ip,er;cs=y', `mr;h=${'Az09'.repeat(4)};v=1;f=lf,cv,bl,ip,er;cs=y`]);
  });

  it('ends an mq at a BEL or SOH in its handle, so nothing after it is echoed', () => {
    const t = pane();
    t.p.feed(enc('\x1b]1533;mq;h=evil\x01;rm -rf ~\x07'));
    t.p.feed(enc('\x1b]1533;mq;h=\x07rm -rf ~\x07'));
    expect(t.written).toEqual([]);
  });

  it('answers no hb whose k is not 1 to 5 Base62 characters', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    feedAll(t, [...hostileText, '999999', 'AAAAAA', 'Ab3dEf7'].map((k) => `hb;k=${k}`));
    feedAll(t, ['hb', 'hb;k', 'hb;k=']);
    expect(t.written).toEqual([]);
  });

  it('answers a short id it never issued as lapsed, so a program carried here from another pane rebuilds', () => {
    // A torn-off or adopted tab gets a new PaneProtocol on the same PTY: the running program's
    // short id was issued by the old one.
    const t = pane();
    feedAll(t, ['hb;k=Xk2Q9', 'hb;k=1', 'hb;k=zzzzz']);
    expect(t.replies()).toEqual(['hr;k=Xk2Q9', 'hr;k=1', 'hr;k=zzzzz']);
  });

  it('answers no hb for an output-only scope\'s key', () => {
    const t = pane();
    t.p.feed(out('sc;k=BBBBBB'));
    t.p.feed(out('hb;k=BBBBBB'));
    expect(t.written).toEqual([]);
  });

  it('still answers hb for a live short id, and for one that lapsed or ended', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.feed(out('sc;k=BBBBBB;h'));
    const [a, b] = t.replies().map((sr) => /;s=([0-9A-Za-z]+)/.exec(sr)![1]);
    t.p.feed(out(`hb;k=${a}`));
    expect(t.replies()).toEqual([expect.stringMatching(new RegExp(`^hr;k=${a};y;f=[0-9a-f]{16};cs=y$`))]);
    t.p.feed(out(`sc;k=${b};x`));
    t.clock.advance(6001);
    feedAll(t, [`hb;k=${a}`, `hb;k=${b}`]);
    expect(t.replies()).toEqual([`hr;k=${a}`, `hr;k=${b}`]);
  });

  it('sends no reply to a program that ended behind the message in the same read (sc;x, or the prompt)', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    const a = /;s=([0-9A-Za-z]+)/.exec(t.replies()[0]!)![1]!;
    // The terminal reads a heartbeat and the program's end at once (it was busy): the hr would reach the shell.
    t.p.feed(enc(`\x1b]1533;hb;k=${a}\x07\x1b]1533;sc;k=${a};x\x07`));
    expect(t.replies()).toEqual([]);
    // A rebuild's handshake read with the shell's next prompt behind it (the program was killed).
    t.p.feed(enc('\x1b]1533;sc;k=BBBBBB;h\x07done\r\n\x1b]9;9;C:\\Users\x07PS C:\\Users> '));
    expect(t.replies()).toEqual([]);
    // An sr whose short id the program then ends at once: by that id.
    t.p.feed(enc('\x1b]1533;sc;k=CCCCCC;h\x07'));
    const c = /;s=([0-9A-Za-z]+)/.exec(t.replies()[0]!)![1]!;
    t.p.feed(enc(`\x1b]1533;hb;k=${c}\x07`));
    expect(t.replies()).toEqual([expect.stringMatching(new RegExp(`^hr;k=${c};y`))]);
    t.p.feed(enc(`\x1b]1533;sc;k=DDDDDD;h\x07\x1b]1533;hb;k=${c}\x07\x1b]1533;sc;k=${c};x\x07`));
    // DDDDDD's sr goes (nothing ends it behind); c's hr does not.
    expect(t.replies()).toEqual([expect.stringMatching(/^sr;k=DDDDDD;/)]);
  });

  it('sends a reply whose program goes on, prompt marks and ends of other scopes aside', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    const a = /;s=([0-9A-Za-z]+)/.exec(t.replies()[0]!)![1]!;
    t.p.feed(out('sc;k=BBBBBB;h'));
    const b = /;s=([0-9A-Za-z]+)/.exec(t.replies()[0]!)![1]!;
    t.p.feed(enc(`\x1b]1533;hb;k=${a}\x07\x1b]1533;sc;k=${b};x\x07more text`));
    expect(t.replies()).toEqual([expect.stringMatching(new RegExp(`^hr;k=${a};y`))]);
  });

  it('answers no sc whose key is not 6 Base62 characters, open or end', () => {
    const t = pane('n');
    feedAll(t, hostileText.flatMap((k) => [`sc;k=${k};h`, `sc;k=${k};x`, `sc;k=${k}`]));
    feedAll(t, ['sc;h', 'sc;k;h', 'sc;k=;h', 'sc;k=AAAAA;h', 'sc;k=AAAAAAA;h', 'sc;k=AAAA-A;h']);
    expect(t.written).toEqual([]);
  });

  it('sends no subscription reply for a handle that is not 1 to 16 Base62 characters', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    const s = /;s=([0-9A-Za-z]+)/.exec(t.replies()[0])![1];
    feedAll(t, hostileText.map((h) => `ms;k=${s};h=${h};r`));
    expect(t.written).toEqual([]);
    t.p.feed(out(`ms;k=${s};h=s1;r`));
    expect(t.replies()).toEqual([`mr;h=s1;k=${s};r=24`]);
  });
});

describe('PaneProtocol: a failing compressed message', () => {
  it('does not stop later text from being written', async () => {
    const t = pane();
    t.p.addHandler({ commands: ['c'], handle: () => {}, scopeEnded: () => {}, dispose: () => {} });
    const gz = new Uint8Array(await new Response(
      new Response(enc('<b>z</b>')).body!.pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer());
    const good = btoa(String.fromCharCode(...gz));
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(enc(`\x1b]1533;c;k=AAAAAA;i=0;cb=0;z:${good}\x07\x1b]1533;c;k=AAAAAA;i=1;cb=0;z:bm90IGd6aXA=\x07after1`));
    await drained(t.p);
    expect(t.text.join('')).toBe('after1');
    t.p.feed(enc('after2'));
    await drained(t.p);
    expect(t.text.join('')).toBe('after1after2');
    expect(warn).toHaveBeenCalledExactlyOnceWith('1533', 'a message failed:', 'TypeError'); // not gzip
  });

  it('logs a program that keeps sending bad messages once a minute, not once a message', async () => {
    const t = pane();
    t.p.addHandler({ commands: ['c'], handle: () => {}, scopeEnded: () => {}, dispose: () => {} });
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    t.p.feed(out('sc;k=AAAAAA'));
    let bad = '';
    for (let i = 0; i < 20; i++) bad += `]1533;c;k=AAAAAA;i=${i};cb=0;z:bm90IGd6aXA=`;
    t.p.feed(enc(`${bad}after`));
    await drained(t.p);
    expect(t.text.join('')).toBe('after');
    expect(warn).toHaveBeenCalledExactlyOnceWith('1533', 'a message failed:', 'TypeError');
  });
});

describe('PaneProtocol: a payload that inflates past the limit (RFC 3.5)', () => {
  it('is dropped as malformed, and later messages and text go on', async () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    const gzip = async (data: Uint8Array) => new Uint8Array(await new Response(
      new Response(data as BodyInit).body!.pipeThrough(new CompressionStream('gzip')),
    ).arrayBuffer());
    const b64 = (gz: Uint8Array) => btoa(Array.from(gz, (c) => String.fromCharCode(c)).join(''));
    const big = b64(await gzip(new Uint8Array(10 * 1024 * 1024 + 1)));
    const small = b64(await gzip(enc('<b>ok</b>')));
    expect(big.length).toBeLessThan(65536 - 64);
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(enc(`\x1b]1533;c;k=AAAAAA;i=0;cb=0;z:${big}\x07\x1b]1533;c;k=AAAAAA;i=1;cb=0;z:${small}\x07after`));
    await drained(t.p);
    expect(t.text.join('')).toBe('after');
    expect(r.seen.map((m) => [m.keys.i, m.data])).toEqual([['1', '<b>ok</b>']]);
    expect(warn).toHaveBeenCalledExactlyOnceWith('1533', 'a message failed:', 'TooLargeError');
  });
});

describe('PaneProtocol: Allow Page Content turned to Ask First', () => {
  // A pane created while the setting is on starts at y because of the setting.
  it('sends a pane whose y came only from the setting back to p, and its stream waits for the answer', async () => {
    const t = pane('y');
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.setContentMode('ask');
    expect(t.p.scopes.consent).toBe('p');
    t.p.feed(out('hb;k=1'));
    // Answered as it comes, while the rest waits (RFC 6.7).
    expect(t.replies()).toEqual([expect.stringMatching(/^hr;k=1;y;f=[0-9a-f]+;cs=p$/)]);
    t.p.feed(out('sc;k=BBBBBB'));
    t.p.feed(out('sc;k=CCCCCC'));
    t.p.feed(out('c;k=BBBBBB;i=0;cb=1:PGI+'));
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
    expect(r.seen).toEqual([]);
    t.p.setConsent('n');
    await settle();
    expect(t.replies()).toEqual([]);
    expect(r.seen).toEqual([]);
  });

  it('prompts at the next sc when no scope is open, and holds what follows it', async () => {
    const t = pane('y');
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.setContentMode('ask');
    t.p.feed(out('sc;k=BBBBBB'));
    t.p.feed(out('c;k=BBBBBB;i=0;cb=1:PGI+'));
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
    expect(r.seen).toEqual([]);
    t.p.setConsent('y');
    await settle();
    expect(r.seen).toHaveLength(1);
  });

  it('keeps y where the user pressed Allow', () => {
    const t = pane('p');
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.setConsent('y'); // Allow
    t.p.setContentMode('ask');
    expect(t.p.scopes.consent).toBe('y');
  });

  it('prompts again after the setting is turned on and off again', () => {
    const t = pane('y');
    t.p.setContentMode('ask');
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.setContentMode('always');
    expect(t.p.scopes.consent).toBe('y');
    t.p.setContentMode('ask');
    t.p.feed(out('sc;k=BBBBBB'));
    expect(t.io.promptConsent).toHaveBeenCalledTimes(2);
  });

  it('leaves a pending or denied pane alone while the setting stays off', () => {
    const t = pane('p');
    t.p.setContentMode('ask');
    expect(t.p.scopes.consent).toBe('p');
    t.p.setConsent('n'); // Deny
    t.p.setContentMode('ask');
    expect(t.p.scopes.consent).toBe('n');
  });
});

describe('PaneProtocol: turning the setting off under a running program', () => {
  // A live client keeps heartbeating and sends no new sc, so the bar must appear at once.
  it('prompts once, straight away, when a scope is open', () => {
    const t = pane('y');
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.setContentMode('ask');
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
    t.p.feed(out('hb;k=1'));
    t.p.feed(out('sc;k=BBBBBB'));
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
  });

  it('does not prompt when no scope is open', () => {
    const t = pane('y');
    t.p.setContentMode('ask');
    expect(t.io.promptConsent).not.toHaveBeenCalled();
  });

  it('holds the program\'s messages until the answer; on Deny it may still end and release what it shows', async () => {
    const t = pane('y');
    const r = recorder(['cx', 'tx', 'e:i', 'x:i', 'c', 'cv']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.setContentMode('ask');
    t.p.feed(out('cx;k=1;i=1'));
    t.p.feed(out('tx;k=1;i=1'));
    t.p.feed(out('e;k=1;i=1'));
    t.p.feed(out('x;k=1;i=1:aGk='));
    t.p.feed(out('c;k=1;i=2;cb=1:PGI+'));
    t.p.feed(out('cv;k=1;i=3;w=4;h=4'));
    expect(r.seen).toEqual([]);
    t.p.setConsent('n');
    await settle();
    expect(r.seen.map((m) => m.cmd)).toEqual(['cx', 'tx', 'e']);
  });
});

/** A shell prompt mark (OSC 133;A): the mock terminal reports it as xterm does, when it is written. */
const MARK = '\x1b]133;A\x07';

/** A pane under p whose writes, handled messages and scope ends go into one list, in order. */
function heldPane() {
  const t = pane('p');
  const order: string[] = [];
  const h: Handler = {
    commands: ['c', 'cx', 'e:i'],
    handle: (m: DecodedMessage, s: Scope) => { order.push(`${m.cmd}:${scopeK(s)}`); },
    scopeEnded: (s: Scope, reason) => order.push(`end:${scopeK(s)}:${reason}`),
    dispose: vi.fn(),
  };
  t.p.addHandler(h);
  t.io.writeTerminal = (d) => {
    const s = dec(d);
    order.push(`text:${JSON.stringify(s)}`);
    if (s.includes(MARK)) t.p.promptMark();
  };
  return { ...t, order };
}

/** A one-shot output-only program (cat of a .tans file), then the shell's prompt. */
const ONE_SHOT = `before${'\x1b]1533;sc;k=AAAAAA\x07'}${'\x1b]1533;c;k=AAAAAA;i=0;cb=1:PGI+aGk8L2I+\x07'}\n\nafter${MARK}$ `;

describe('PaneProtocol: output held while the consent bar waits (RFC 6.7)', () => {
  it('writes nothing past the sc that raised the bar; on Allow shows the content, then its text, and ends the scope at the prompt mark', async () => {
    const t = heldPane();
    t.p.feed(enc(ONE_SHOT));
    expect(t.order).toEqual(['text:"before"']);
    expect(t.io.promptConsent).toHaveBeenCalledTimes(1);
    t.p.setConsent('y');
    await settle();
    expect(t.order).toEqual([
      'text:"before"',
      'c:AAAAAA',
      `text:${JSON.stringify(`\n\nafter${MARK}$ `)}`,
      'end:AAAAAA:prompt',
    ]);
  });

  it('on Deny writes the held text and shows no content', async () => {
    const t = heldPane();
    t.p.feed(enc(ONE_SHOT));
    t.p.setConsent('n');
    await settle();
    expect(t.order).toEqual(['text:"before"', `text:${JSON.stringify(`\n\nafter${MARK}$ `)}`, 'end:AAAAAA:prompt']);
    // Ask First asks once each time a program runs: the Deny went with its run (ended at the prompt), so
    // the next program asks again, its output held until answered.
    expect(t.p.scopes.consent).toBe('p');
    t.p.feed(enc('\x1b]1533;sc;k=BBBBBB\x07next'));
    expect(t.io.promptConsent).toHaveBeenCalledTimes(2);
    expect(t.order[t.order.length - 1]).toBe('end:AAAAAA:prompt');
  });

  it('holds later reads too, and their acknowledgments (afterFeed), until the answer', async () => {
    const t = heldPane();
    const acked: string[] = [];
    t.p.feed(enc('\x1b]1533;sc;k=AAAAAA\x07'));
    t.p.afterFeed(() => acked.push('sc'));
    t.p.feed(enc('more'));
    t.p.afterFeed(() => acked.push('more'));
    await settle();
    expect(acked).toEqual([]);
    expect(t.order).toEqual([]);
    t.p.setConsent('y');
    await settle();
    expect(acked).toEqual(['sc', 'more']);
    expect(t.order).toEqual(['text:"more"']);
  });

  it('answers a handshake, its mq and its hb at once (cs=p), and nothing of them after the answer', async () => {
    const t = heldPane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    expect(t.replies()).toEqual(['sr;k=AAAAAA;s=1;cs=p']);
    t.p.feed(out('mq;h=q1;cs'));
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual(['mr;h=q1;v=1;f=lf,cv,bl,ip,er;cs=p', expect.stringMatching(/^hr;k=1;y;f=[0-9a-f]+;cs=p$/)]);
    t.p.setConsent('y');
    await settle();
    expect(t.replies()).toEqual([]);
    // The next hb hears the answer.
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual([expect.stringMatching(/^hr;k=1;y;f=[0-9a-f]+;cs=y$/)]);
  });

  it('answers an mq after an output-only sc at once, so the program lays out its fallback and no late reply reaches the shell', async () => {
    const t = heldPane();
    t.p.feed(enc('\x1b]1533;sc;k=AAAAAA\x07\x1b]1533;mq;h=q1;c;cs\x07fallback'));
    expect(t.replies()).toEqual(['mr;h=q1;v=1;f=lf,cv,bl,ip,er;c=80;cs=p']);
    t.p.setConsent('n');
    await settle();
    expect(t.replies()).toEqual([]);
    expect(t.order).toEqual(['text:"fallback"']);
  });

  it('answers no hb whose scope the held output ends before it (sc;x by its short id): no program is left to read the reply', () => {
    const t = heldPane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.feed(out('hb;k=1'));
    t.replies();
    t.p.feed(out('sc;k=1;x')); // as the clients close a handshake scope
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual([]);
  });

  it('still answers an hb after a held sc;x by the key: that does not end a handshake scope', () => {
    const t = heldPane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.feed(out('sc;k=AAAAAA;x'));
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual([expect.stringMatching(/^hr;k=1;y;f=[0-9a-f]+;cs=p$/)]);
  });

  it('answers no hb whose key the held output opens again', () => {
    const t = heldPane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.feed(out('sc;k=AAAAAA')); // the key opened again, output-only: it waits in the held output
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual([]);
  });

  it('answers an hb for a short id it has not issued as lapsed, and none whose k is not a short id', () => {
    const t = heldPane();
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(out('hb;k=Zz9'));
    t.p.feed(out('hb;k=AAAAAA'));
    expect(t.replies()).toEqual(['hr;k=Zz9']);
  });

  it('answers a handshake sc behind the bar at once (cs=p): a program that gives up hears nothing later', async () => {
    const t = heldPane();
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(out('sc;k=BBBBBB;h'));
    expect(t.replies()).toEqual(['sr;k=BBBBBB;s=1;cs=p']);
    t.p.feed(enc('fallback'));
    t.p.setConsent('y');
    await settle();
    expect(t.replies()).toEqual([]);
    expect(t.order).toEqual(['text:"fallback"']);
  });

  it('opens a handshake sc answered at once under the foreground group queued before it', async () => {
    const t = heldPane();
    t.p.foregroundChanged(5);
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.foregroundChanged(6); // the next program, queued behind the held output
    t.p.feed(out('sc;k=BBBBBB;h'));
    expect(t.replies()).toEqual(['sr;k=BBBBBB;s=1;cs=p']);
    t.p.setConsent('y');
    await settle();
    expect(t.order).toEqual([]); // the queued change to 6 does not lapse it
    t.p.foregroundChanged(7);
    expect(t.order).toEqual(['end:1:lapsed']);
  });

  it('keeps a handshake answered at once live through the foreground changes queued before it (A exits, the shell, then B)', async () => {
    const t = heldPane();
    t.p.foregroundChanged(5); // program A
    t.p.feed(out('sc;k=AAAAAA')); // A raises the bar
    t.p.feed(enc('A output'));
    t.p.foregroundChanged(1); // A exits: the shell
    t.p.feed(enc('$ b'));
    t.p.foregroundChanged(6); // program B
    t.p.feed(out('sc;k=BBBBBB;h'));
    expect(t.replies()).toEqual(['sr;k=BBBBBB;s=1;cs=p']);
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual([expect.stringMatching(/^hr;k=1;y;f=[0-9a-f]+;cs=p$/)]);
    t.p.feed(out('c;k=1;i=0;cb=1:PGI+'));
    t.p.setConsent('y');
    await settle();
    expect(t.order).toEqual(['text:"A output"', 'text:"$ b"', 'c:1']);
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual([expect.stringMatching(/^hr;k=1;y;f=[0-9a-f]+;cs=y$/)]);
    t.p.foregroundChanged(1); // B exits
    expect(t.order[t.order.length - 1]).toBe('end:1:lapsed');
  });

  it('answers no hb for a scope opened at once whose program leaves the foreground after its sc', () => {
    const t = heldPane();
    t.p.foregroundChanged(5);
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.foregroundChanged(1);
    t.p.foregroundChanged(6);
    t.p.feed(out('sc;k=BBBBBB;h'));
    t.replies();
    t.p.foregroundChanged(1); // B exits while the bar waits
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual([]);
  });

  it('expires no scope or part ahead of the held output when a handshake sc is answered at once', async () => {
    const t = pane('y');
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.feed(out('c;k=1;i=0;cb=1;p:PGI+')); // assembled before the bar rises
    t.p.setContentMode('ask');
    t.p.feed(out('c;k=1;i=1;cb=1:PGI+')); // the stream waits from here, so the part's timeout moves on by the wait
    t.clock.advance(120000);
    t.p.feed(out('sc;k=BBBBBB;h')); // answered at once, while the last part is still to come
    t.p.feed(out('c;k=1;i=0;q:aGk8L2I+'));
    t.p.setConsent('y');
    await settle();
    expect(r.seen.map((m) => m.data)).toEqual(['<b>', '<b>hi</b>']);
  });

  it('answers an hb queued before the bar rose as the stream reaches it, not on the answer', async () => {
    const t = pane('y');
    const r = recorder(['x:i']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    // Past the x rate's burst the stream waits for the bucket: the hb is queued behind it.
    for (let i = 0; i < 2001; i++) t.p.feed(out('x;k=1;i=1:aGk='));
    t.p.feed(out('hb;k=1'));
    t.p.setContentMode('ask');
    expect(t.replies()).toEqual([]);
    t.clock.advance(5000);
    await settle();
    expect(t.replies()).toEqual([expect.stringMatching(/^hr;k=1;y;f=[0-9a-f]+;cs=p$/)]);
  });

  it('moves a lapse on only by the time since the scope was last heard from while held (RFC 3.8, 6.6)', async () => {
    const t = heldPane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.clock.advance(1000);
    t.p.feed(out('hb;k=1')); // answered at once: its program was there at 1000
    t.replies();
    t.clock.advance(60000);
    t.p.setConsent('y');
    await settle();
    // Six seconds from the release, not from 1000 plus the whole hold.
    t.clock.advance(66001);
    t.p.feed(out('hb;k=1'));
    expect(t.replies()).toEqual(['hr;k=1']);
  });

  it('applies a foreground change in stream order: a program gone before the answer still shows its content', async () => {
    const t = heldPane();
    t.p.foregroundChanged(5);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.feed(out('c;k=1;i=0;cb=1:PGI+'));
    t.p.feed(enc('text'));
    t.p.foregroundChanged(6); // the program exited, or was stopped
    t.p.feed(out('hb;k=1')); // read after the change: its program is gone, and no reply goes to the shell
    expect(t.replies()).toEqual([]);
    expect(t.order).toEqual([]);
    t.p.setConsent('y');
    await settle();
    expect(t.order).toEqual(['c:1', 'text:"text"', 'end:1:lapsed']);
  });

  it('takes the foreground at once when nothing is held', () => {
    const t = heldPane();
    t.p.foregroundChanged(5);
    t.p.setConsent('y');
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.foregroundChanged(6);
    expect(t.order).toEqual(['end:1:lapsed']);
  });

  it('does not let the time held count toward a lapse (RFC 3.8)', async () => {
    const t = heldPane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.feed(out('hb;k=1'));
    t.clock.advance(60000);
    t.p.setConsent('y');
    await settle();
    expect(t.replies()).toEqual([expect.stringMatching(/^hr;k=1;y;/)]);
    expect(t.order).toEqual([]);
  });

  it('releases the hold when the pane is disposed: nothing is written and nothing is left waiting', async () => {
    const t = heldPane();
    t.p.feed(enc(ONE_SHOT));
    const after = vi.fn();
    t.p.afterFeed(after);
    t.p.dispose();
    await settle();
    expect(t.order).toEqual(['text:"before"', 'end:AAAAAA:exited']);
    expect(after).not.toHaveBeenCalled();
    expect(t.p.heldOutput()).toBeNull();
  });

  it('releases the hold when Allow Page Content is turned to Always', async () => {
    const t = heldPane();
    t.p.feed(enc(ONE_SHOT));
    t.p.setContentMode('always');
    await settle();
    expect(t.order).toContain('c:AAAAAA');
    expect(t.order[t.order.length - 1]).toBe('end:AAAAAA:prompt');
  });

  it('gives back what it holds, as it came, with the output-only sc that raised the bar', async () => {
    const t = heldPane();
    t.p.feed(enc(ONE_SHOT));
    expect(dec(t.p.heldOutput()!)).toBe(ONE_SHOT.slice('before'.length));
    // Fed to another pane, it asks again there and holds the same.
    const u = heldPane();
    u.p.feed(t.p.heldOutput()!);
    expect(u.order).toEqual([]);
    expect(u.io.promptConsent).toHaveBeenCalledTimes(1);
    u.p.setConsent('y');
    await settle();
    expect(u.order).toEqual(['c:AAAAAA', `text:${JSON.stringify(`\n\nafter${MARK}$ `)}`, 'end:AAAAAA:prompt']);
  });

  it('gives back what follows a handshake sc it has answered, without that sc or the hb it answered', () => {
    const t = heldPane();
    t.p.feed(enc('\x1b]1533;sc;k=AAAAAA;h\x07\x1b]1533;hb;k=1\x07\x1b]1533;c;k=1;i=0;cb=1:PGI+\x07text'));
    expect(dec(t.p.heldOutput()!)).toBe('\x1b]1533;c;k=1;i=0;cb=1:PGI+\x07text');
  });

  it('gives back the start of a message still arriving, so the new pane parses its rest', async () => {
    const t = heldPane();
    t.p.feed(enc('\x1b]1533;sc;k=AAAAAA\x07text\x1b]1533;c;k=AAAAAA;i=0;cb=1:PG'));
    const carried = t.p.heldOutput()!;
    expect(dec(carried)).toBe('\x1b]1533;sc;k=AAAAAA\x07text\x1b]1533;c;k=AAAAAA;i=0;cb=1:PG');
    const u = heldPane();
    u.p.feed(carried);
    u.p.feed(enc('I+\x07after'));
    u.p.setConsent('y');
    await settle();
    expect(u.order).toEqual(['text:"text"', 'c:AAAAAA', 'text:"after"']);
  });

  it('gives back what a bar raised by turning the setting off holds: the message that waits, and what follows', () => {
    const t = pane('y');
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.setContentMode('ask');
    t.p.feed(enc('\x1b]1533;c;k=1;i=0;cb=1:PGI+\x07after'));
    expect(dec(t.p.heldOutput()!)).toBe('\x1b]1533;c;k=1;i=0;cb=1:PGI+\x07after');
  });

  it('gives back nothing once the stream runs', async () => {
    const t = heldPane();
    t.p.feed(enc(ONE_SHOT));
    t.p.setConsent('y');
    await settle();
    expect(t.p.heldOutput()).toBeNull();
  });

  it('keeps no output it has handled: the queue is empty once the stream has caught up', async () => {
    const t = pane('y');
    for (let i = 0; i < 10; i++) t.p.feed(enc(`read ${i}
`));
    await settle();
    expect(t.p.heldOutput()).toBeNull();
    expect((t.p as unknown as { unhandled: unknown[] }).unhandled).toHaveLength(0);
  });
});

describe('PaneProtocol: prompt marks (spec 1.3)', () => {
  it('ends an output-only scope only once the terminal has parsed its sc (review focus 1)', () => {
    const t = pane();
    const parsed: (() => void)[] = [];
    t.io.atStream = (fn) => parsed.push(fn);
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.promptMark(); // a mark earlier in the stream than the sc
    expect(r.ended).toEqual([]);
    parsed.splice(0).forEach((fn) => fn());
    t.p.promptMark();
    expect(r.ended).toEqual(['AAAAAA:prompt']);
  });

  it('never ends a handshake scope at a prompt mark', () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.promptMark();
    expect(r.ended).toEqual([]);
  });

  it('arms at once when the pane has no stream callback', () => {
    const t = pane();
    const r = recorder(['c']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.promptMark();
    expect(r.ended).toEqual(['AAAAAA:prompt']);
  });
});

describe('PaneProtocol: a parser that throws', () => {
  it('shows the chunk as text, starts the parser afresh, and parses later chunks', () => {
    const t = pane();
    t.p.feed(enc('a\x1b]1533;hb')); // the parser now holds part of a message
    const spy = vi.spyOn(OscParser.prototype, 'parse').mockImplementationOnce(() => { throw new RangeError('boom'); });
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    t.p.feed(enc('bad'));
    spy.mockRestore();
    warn.mockRestore();
    t.p.feed(enc(';k=1\x07z'));
    expect(t.text.join('')).toBe('abad;k=1\x07z');
  });
});

describe('PaneProtocol: input messages over 64 KiB go in parts (RFC 3.6)', () => {
  it('splits an x into frames of at most 65,536 bytes that assemble to it', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    const scope = t.p.scopes.find('1')!;
    const payload = 'QUJD'.repeat(50_000) + 'QQ==';
    expect(t.p.send('x', [['k', '1'], ['i', '7']], payload, scope)).toBe(true);
    const frames = t.written.splice(0);
    expect(frames.length).toBeGreaterThan(1);
    for (const f of frames) expect(new TextEncoder().encode(f).length).toBeLessThanOrEqual(65536);
    const bodies = frames.map((f) => f.replace(/^\x011533;/, '').replace(/\x07$/, ''));
    expect(bodies[0].startsWith('x;k=1;i=7;p:')).toBe(true);
    for (const b of bodies.slice(1, -1)) expect(b.startsWith('x;k=1;i=7;q;p:')).toBe(true);
    expect(bodies[bodies.length - 1].startsWith('x;k=1;i=7;q:')).toBe(true);
    const chunks = bodies.map((b) => b.slice(b.indexOf(':') + 1));
    for (const c of chunks.slice(0, -1)) expect(c.length % 4 === 0 && !c.includes('=')).toBe(true);
    expect(chunks.join('')).toBe(payload);
  });

  it('does not send an x whose payload decodes past the 10 MiB assembled limit', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    expect(t.p.send('x', [['k', '1'], ['i', '7']], 'QUJD'.repeat(3_500_000), t.p.scopes.find('1')!)).toBe(false);
    expect(t.written).toEqual([]);
  });

  it('sends a small x in one frame, as before', () => {
    const t = pane();
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    t.p.send('x', [['k', '1'], ['i', '0']], 'e30=', t.p.scopes.find('1')!);
    expect(t.replies()).toEqual(['x;k=1;i=0:e30=']);
  });
});

describe('a dropped file fits an x (RFC 3.5, 7.5.2)', () => {
  const dropX = (bytes: number) => encodeBase64Utf8(JSON.stringify({
    name: 'drop',
    data: { name: '\u00e9'.repeat(255), size: bytes, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: 'A'.repeat(4 * Math.ceil(bytes / 3)) },
  }));

  it('sends the largest file a page takes, and would refuse one the old 10 MB limit let through', () => {
    expect(inputParts('x', [['k', '1'], ['i', '0']], dropX(MAX_DROP_BYTES))).not.toBeNull();
    expect(inputParts('x', [['k', '1'], ['i', '0']], dropX(10 * 1024 * 1024))).toBeNull();
  });
});

describe('PaneProtocol: a repeated k (RFC 3.1: the last value)', () => {
  it('hashes the message into the chain of the scope it is dispatched to', () => {
    const t = pane();
    const r = recorder(['x:i']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.p.feed(out('sc;k=BBBBBB;h'));
    const [a, b] = t.replies().map((sr) => /;s=([0-9A-Za-z]+)/.exec(sr)![1]);
    const hash = (k: string) => {
      t.p.feed(out(`hb;k=${k}`));
      return /;f=([0-9a-f]{16})/.exec(t.replies()[0])![1];
    };
    const before = [hash(a), hash(b)];
    t.p.feed(out(`x;k=${a};k=${b};i=1:e30=`));
    expect(r.seen.map((m) => m.k)).toEqual([b]);
    expect(hash(a)).toBe(before[0]);
    expect(hash(b)).not.toBe(before[1]);
  });
});

describe('PaneProtocol: a payload that fails to decode (RFC 3.4, 6.8)', () => {
  it('answers EINVAL to a scope that asked for errors when the gunzip fails', async () => {
    const t = pane();
    t.p.addHandler({ commands: ['c'], handle: () => {}, scopeEnded: () => {}, dispose: () => {} });
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    t.p.feed(out('sc;k=AAAAAA;h;q=1'));
    t.replies();
    t.p.feed(out('c;k=1;i=0;cb=0;z:bm90IGd6aXA='));
    await drained(t.p);
    expect(t.replies()).toEqual(['er;k=1;c=c;e=EINVAL']);
  });

  it('answers EINVAL to a payload that is not padded Base64, which atob would refuse', () => {
    const t = pane();
    const r = recorder(['x:i']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h;q=1'));
    t.replies();
    t.p.feed(out('x;k=1;i=1:A'));
    expect(r.seen).toEqual([]);
    expect(t.replies()).toEqual(['er;k=1;c=x;e=EINVAL']);
  });
});

describe('PaneProtocol: the x byte rate counts inflated bytes (RFC 3.8)', () => {
  it('slows a program whose small compressed x messages inflate past the rate', async () => {
    const t = pane();
    const r = recorder(['x:i']);
    t.p.addHandler(r.h);
    t.p.feed(out('sc;k=AAAAAA;h'));
    t.replies();
    const big = zlib.gzipSync(Buffer.alloc(9 * 1024 * 1024)).toString('base64');
    expect(big.length).toBeLessThan(60000);
    for (let i = 0; i < 2; i++) t.p.feed(out(`x;k=1;i=${i};z:${big}`));
    await vi.waitFor(() => expect(r.seen.length).toBe(1));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(r.seen.length).toBe(1); // the second waits for the bucket: 18 MiB inflated past a 16 MiB burst
    t.clock.advance(10_000);
    await drained(t.p);
    expect(r.seen.length).toBe(2);
  });
});

describe('PaneProtocol: draw runs the user denied', () => {
  // An output-only program sends its content while the consent bar waits (RFC 6.7): on Deny its letters print
  // as text, and the pane is told where each draw run lay, so the rows it leaves blank can go at the prompt.
  function denied() {
    const t = pane('p');
    const runs: string[] = [];
    t.io.deniedRun = (edge) => runs.push(edge);
    t.p.addHandler(recorder(['d', 'td']).h);
    return { ...t, runs };
  }

  it('tells the pane where each run starts and ends, in stream order, once the user denies', async () => {
    const t = denied();
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(out('td;k=AAAAAA;t=33;v=1;rows=3;cols=2'));
    t.p.feed(enc('\x1b]1533;d;k=AAAAAA;t=33\x07H \x1b]1533;d;k=AAAAAA\x07'));
    t.p.feed(enc('\x1b]1533;d;k=AAAAAA;t=34\x07i\x1b]1533;d;k=AAAAAA;t=35\x07!\x1b]1533;d;k=AAAAAA\x07'));
    expect(t.runs).toEqual([]);
    t.p.setConsent('n');
    await settle();
    // A d with t while a run is open ends that run and starts another.
    expect(t.runs).toEqual(['start', 'end', 'start', 'end', 'start', 'end']);
    expect(t.text.join('')).toBe('H i!');
  });

  it('ends a run the program left open at the prompt mark', async () => {
    const t = denied();
    t.p.feed(out('sc;k=AAAAAA'));
    t.p.feed(enc('\x1b]1533;d;k=AAAAAA;t=33\x07H'));
    t.p.setConsent('n');
    await settle();
    expect(t.runs).toEqual(['start']);
    t.p.promptMark();
    expect(t.runs).toEqual(['start', 'end']);
    t.p.promptMark();
    expect(t.runs).toEqual(['start', 'end']);
  });

  it('tells nothing under Allow, or under Ignore', async () => {
    const allowed = denied();
    allowed.p.feed(out('sc;k=AAAAAA'));
    allowed.p.feed(out('d;k=AAAAAA;t=33'));
    allowed.p.setConsent('y');
    await settle();
    allowed.p.feed(out('d;k=AAAAAA'));
    expect(allowed.runs).toEqual([]);
    const ignored = denied();
    ignored.p.setContentMode('ignore');
    ignored.p.feed(out('sc;k=AAAAAA'));
    ignored.p.feed(out('d;k=AAAAAA;t=33'));
    ignored.p.feed(out('d;k=AAAAAA'));
    await settle();
    expect(ignored.runs).toEqual([]);
  });
});
