import { describe, expect, it } from 'vitest';
import { LIMITS, MultipartAssembler } from '../../src/protocol/multipart';
import { Message, parseBody } from '../../src/protocol/wire';
import { loadVectors } from './vectors';

interface Case {
  name: string;
  steps: { at: number; body: string }[];
  complete: { cmd: string; keys: Record<string, string | true>; payload: string | null }[];
}

const cases = loadVectors<Case[]>('multipart');

function run(c: Case) {
  const m = new MultipartAssembler();
  const done: Message[] = [];
  for (const step of c.steps) {
    m.expire(step.at);
    const r = m.add(parseBody(step.body)!, step.at);
    if (r.kind === 'complete') done.push(r.message);
  }
  return done.map((d) => ({ cmd: d.cmd, keys: Object.fromEntries(d.keys), payload: d.payload }));
}

describe('MultipartAssembler', () => {
  it.each(cases)('$name', (c) => {
    expect(run(c)).toEqual(c.complete);
  });

  it('drops a part larger than the per-message limit', () => {
    const m = new MultipartAssembler();
    const body = 'c;k=1;i=0;h=1:' + 'A'.repeat(LIMITS.part);
    expect(m.add(parseBody(body)!, 0).kind).toBe('dropped');
  });

  it('drops an assembly past 10 MiB', () => {
    const m = new MultipartAssembler();
    const chunk = 'A'.repeat(60000);
    let last = m.add(parseBody(`c;k=1;i=0;h=1;p:${chunk}`)!, 0);
    for (let n = 0; n < 240 && last.kind === 'pending'; n++) last = m.add(parseBody(`c;k=1;i=0;p:${chunk}`)!, 0);
    expect(last.kind).toBe('dropped');
  });

  it('gives blobs no timeout, and forgets an ended scope', () => {
    const m = new MultipartAssembler();
    m.add(parseBody('bl;k=1;v=0;n=a;p:AAAA')!, 0);
    expect(m.nextDeadline()).toBeUndefined();
    m.expire(1e9);
    m.dropScope('1');
    expect(m.add(parseBody('bl;k=1;v=0;n=a:BBBB')!, 1e9)).toEqual(
      expect.objectContaining({ kind: 'complete', message: expect.objectContaining({ payload: 'BBBB' }) }),
    );
  });

  it('reports the nearest deadline', () => {
    const m = new MultipartAssembler();
    m.add(parseBody('c;k=1;i=0;h=1;p:AAAA')!, 100);
    expect(m.nextDeadline()).toBe(100 + LIMITS.timeoutMs);
  });
});
