import { describe, it, expect, vi } from 'vitest';
import { OscParser } from '../../src/protocol/stream';
import { parseOsc } from '../../src/osc-protocol';
import { ChunkAssembler } from '../../src/chunk-assembler';

describe('Malformed OSC handling', () => {
  // removed in Task 10 (7770)
  it.skip('truncated OSC 7770 (no terminator) is buffered', () => {
    const parser = new OscParser();
    const segments = parser.parse(new TextEncoder().encode('\x1b]7770;Tpartial'));

    // No sequence extracted — still buffering
    expect(segments.filter((s) => s.kind === 'osc')).toEqual([]);
    expect(segments.filter((s) => s.kind === 'data')).toEqual([]);
  });

  it('non-7770 OSC is passed through to terminal', () => {
    const parser = new OscParser();
    const segments = parser.parse(
      new TextEncoder().encode('\x1b]0;window title\x07'),
    );

    // Parser passes it through to terminal data
    expect(segments.filter((s) => s.kind === 'osc')).toHaveLength(0);
    const data = segments.filter((s) => s.kind === 'data');
    expect(data).toHaveLength(1);
    expect(new TextDecoder().decode((data[0] as any).data)).toBe(
      '\x1b]0;window title\x07',
    );
  });

  it('invalid base64 payload throws on decode', () => {
    expect(() => {
      parseOsc('Ta=set,h=1;!!!notbase64!!!');
    }).toThrow();
  });

  it('unknown action is parsed but has no side effects', () => {
    // parseOsc should still parse it
    const { params, payload } = parseOsc('Ta=explode,h=1;cGF5bG9hZA==');
    expect(params.a).toBe('explode');
    expect(payload).toBe('payload');
  });

  it('missing handle param is still parseable', () => {
    const { params, payload } = parseOsc('Ta=set;cGF5bG9hZA==');
    expect(params.a).toBe('set');
    expect(params.h).toBeUndefined();
    expect(payload).toBe('payload');
  });
});

describe('Oversized payload handling', () => {
  it('chunk assembler rejects oversized reassembly', () => {
    const onComplete = vi.fn();
    const onError = vi.fn();
    const assembler = new ChunkAssembler(onComplete, onError);

    // 15MB of base64 data
    const bigChunk = 'A'.repeat(15 * 1024 * 1024);
    assembler.addChunk(
      { a: 'set', h: '1', tid: '1', ci: '0', m: '0' },
      bigChunk,
    );

    expect(onError).toHaveBeenCalledWith('1', 'Message exceeds maximum size');
    expect(onComplete).not.toHaveBeenCalled();
    assembler.dispose();
  });
});

describe('Chunk protocol abuse', () => {
  it('duplicate ci values are ignored', () => {
    vi.useFakeTimers();
    const onComplete = vi.fn();
    const onError = vi.fn();
    const assembler = new ChunkAssembler(onComplete, onError);

    const b64 = btoa('Hello');
    const mid = Math.ceil(b64.length / 2);

    assembler.addChunk(
      { a: 'set', h: '1', tid: '1', ci: '0', m: '1' },
      b64.slice(0, mid),
    );
    // Duplicate ci=0 with different data
    assembler.addChunk(
      { tid: '1', ci: '0', m: '1' },
      btoa('WRONG'),
    );
    // Final chunk
    assembler.addChunk(
      { tid: '1', ci: '1', m: '0' },
      b64.slice(mid),
    );

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][1]).toBe('Hello');

    assembler.dispose();
    vi.useRealTimers();
  });

  it('final chunk with missing earlier ci waits', () => {
    vi.useFakeTimers();
    const onComplete = vi.fn();
    const onError = vi.fn();
    const assembler = new ChunkAssembler(onComplete, onError);

    // Send only final chunk (ci=2, m=0), missing ci=0 and ci=1
    assembler.addChunk(
      { tid: '1', ci: '2', m: '0' },
      btoa('end'),
    );

    expect(onComplete).not.toHaveBeenCalled();

    // Timeout should eventually clean up
    vi.advanceTimersByTime(10_000);
    expect(onError).toHaveBeenCalledWith('1', 'Transfer timed out');

    assembler.dispose();
    vi.useRealTimers();
  });

  it('tid reuse after completion starts fresh assembly', () => {
    vi.useFakeTimers();
    const onComplete = vi.fn();
    const assembler = new ChunkAssembler(onComplete, vi.fn());

    assembler.addChunk(
      { a: 'set', h: '1', tid: '1', ci: '0', m: '0' },
      btoa('first'),
    );
    expect(onComplete).toHaveBeenCalledTimes(1);

    // Reuse tid=1
    assembler.addChunk(
      { a: 'set', h: '2', tid: '1', ci: '0', m: '0' },
      btoa('second'),
    );
    expect(onComplete).toHaveBeenCalledTimes(2);
    expect(onComplete.mock.calls[1][1]).toBe('second');

    assembler.dispose();
    vi.useRealTimers();
  });

  it('chunk arriving after timeout is treated as new transfer', () => {
    vi.useFakeTimers();
    const onComplete = vi.fn();
    const onError = vi.fn();
    const assembler = new ChunkAssembler(onComplete, onError);

    assembler.addChunk(
      { a: 'set', h: '1', tid: '1', ci: '0', m: '1' },
      btoa('part1'),
    );

    // Timeout
    vi.advanceTimersByTime(10_000);
    expect(onError).toHaveBeenCalledWith('1', 'Transfer timed out');

    // Late chunk treated as new transfer
    assembler.addChunk(
      { tid: '1', ci: '1', m: '0' },
      btoa('late'),
    );

    // This starts a new transfer but ci=0 is missing
    // It won't complete yet
    expect(onComplete).not.toHaveBeenCalled();

    assembler.dispose();
    vi.useRealTimers();
  });
});
