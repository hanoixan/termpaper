// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { LIMITS, MultipartAssembler } from '../../src/protocol/multipart';
import { INPUT_FRAME_BYTES } from '../../src/protocol/wire';
import { Message, parseBody } from '../../src/protocol/wire';
import { fuzzCases, int, rng } from './fuzz';
import { loadVectors } from './vectors';

/** Text, or a list of text and {repeat, count} runs (a long body). */
type Pieces = string | (string | { repeat: string; count: number })[];

interface Case {
  name: string;
  /** Which direction's framing bounds the parts; absent, either. */
  direction?: 'input' | 'output';
  steps: { at: number; body: Pieces }[];
  complete: { cmd: string; keys: Record<string, string | true>; payload: Pieces | null }[];
}

const expand = (p: Pieces): string => (typeof p === 'string' ? p : p.map((x) => (typeof x === 'string' ? x : x.repeat.repeat(x.count))).join(''));

const cases = loadVectors<Case[]>('multipart');

function run(c: Case) {
  const m = c.direction === 'input' ? new MultipartAssembler(INPUT_FRAME_BYTES) : new MultipartAssembler();
  const done: Message[] = [];
  for (const step of c.steps) {
    m.expire(step.at);
    const r = m.add(parseBody(expand(step.body))!, step.at);
    if (r.kind === 'complete') done.push(r.message);
  }
  return done.map((d) => ({ cmd: d.cmd, keys: Object.fromEntries(d.keys), payload: d.payload }));
}

describe('MultipartAssembler', () => {
  it.each(cases)('$name', (c) => {
    expect(run(c)).toEqual(c.complete.map((m) => ({ ...m, payload: m.payload === null ? null : expand(m.payload) })));
  });

  it('drops a part larger than the per-message limit', () => {
    const m = new MultipartAssembler();
    const body = 'c;k=1;i=0;cb=0:' + 'A'.repeat(LIMITS.part);
    expect(m.add(parseBody(body)!, 0).kind).toBe('dropped');
  });

  it('drops an assembly past 10 MiB', () => {
    const m = new MultipartAssembler();
    const chunk = 'A'.repeat(60000);
    let last = m.add(parseBody(`c;k=1;i=0;cb=0;p:${chunk}`)!, 0);
    for (let n = 0; n < 240 && last.kind === 'pending'; n++) last = m.add(parseBody(`c;k=1;i=0;q;p:${chunk}`)!, 0);
    expect(last.kind).toBe('dropped');
  });

  it("forgets an ended scope's transfers, blobs included", () => {
    const m = new MultipartAssembler();
    m.add(parseBody('bl;k=1;v=0;n=a;p:AAAA')!, 0);
    m.dropScope('1');
    expect(m.nextDeadline()).toBeUndefined();
    expect(m.add(parseBody('bl;k=1;v=0;n=a;h=1:BBBB')!, 1e9)).toEqual(
      expect.objectContaining({ kind: 'complete', message: expect.objectContaining({ payload: 'BBBB' }) }),
    );
  });

  it('reports the nearest deadline', () => {
    const m = new MultipartAssembler();
    m.add(parseBody('c;k=1;i=0;cb=0;p:AAAA')!, 100);
    expect(m.nextDeadline()).toBe(100 + LIMITS.timeoutMs);
  });
});

describe('MultipartAssembler: fuzz', () => {
  it('assembles every well-formed transfer exactly, whatever junk is interleaved with it', () => {
    for (let seed = 1; seed <= fuzzCases(200); seed++) {
      const r = rng(seed);
      const m = new MultipartAssembler();
      const sent = new Map<string, string>();
      const steps: string[] = [];
      for (let t = 0; t < 1 + int(r, 3); t++) {
        const quads = Array.from({ length: 1 + int(r, 5) }, () => 'ABCD'.slice(int(r, 4)) + 'QUJD'.slice(0, int(r, 4) + 1));
        const payload = quads.map((q) => q.padEnd(4, 'A').slice(0, 4)).join('');
        const parts = payload.match(/.{1,4}/g)!;
        sent.set(String(t), payload);
        parts.forEach((p, n) => {
          const flags = `${n > 0 ? ';q' : ''}${n < parts.length - 1 ? ';p' : ''}`;
          steps.push(`c;k=1;i=${t}${n === 0 ? ';h=1' : ''}${flags}:${p}`);
        });
      }
      // Junk on other routing: continuations of nothing, parts with bad Base64 splits, single parts.
      for (let j = 0; j < int(r, 6); j++) {
        steps.splice(int(r, steps.length + 1), 0, ['c;k=9;i=0;q:AAAA', 'c;k=9;i=1;p:AA==', 'c;k=9;i=2:AAAA', 'cv;k=1;v=0;q;p:AAA='][int(r, 4)]);
      }
      // Shuffle transfers against each other, keeping each transfer's own order.
      const byT = new Map<string, string[]>();
      for (const [n, s] of steps.entries()) {
        const key = /[iv]=(\d+)/.exec(s)![1] + (s.startsWith('c;k=1') ? '' : `junk${n}`);
        byT.set(key, [...(byT.get(key) ?? []), s]);
      }
      const queues = [...byT.values()];
      const done = new Map<string, string>();
      while (queues.some((q) => q.length)) {
        const live = queues.filter((q) => q.length);
        const body = live[int(r, live.length)].shift()!;
        const res = m.add(parseBody(body)!, 0);
        if (res.kind === 'complete' && res.message.keys.get('k') === '1' && res.message.cmd === 'c') {
          done.set(String(res.message.keys.get('i')), res.message.payload ?? '');
        }
      }
      expect(done).toEqual(sent);
    }
  });
});
