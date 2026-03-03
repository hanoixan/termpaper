import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { ChunkAssembler } from '../src/chunk-assembler';

describe('ChunkAssembler', () => {
  let onComplete: ReturnType<typeof vi.fn>;
  let onError: ReturnType<typeof vi.fn>;
  let assembler: ChunkAssembler;

  beforeEach(() => {
    vi.useFakeTimers();
    onComplete = vi.fn();
    onError = vi.fn();
    assembler = new ChunkAssembler(onComplete, onError);
  });

  afterEach(() => {
    assembler.dispose();
    vi.useRealTimers();
  });

  it('returns false for messages without tid', () => {
    const result = assembler.addChunk({ a: 'set', h: '1' }, 'cGF5bG9hZA==');
    expect(result).toBe(false);
  });

  it('reassembles in-order chunks', () => {
    // btoa('Hello World') split into 'SGVsbG8g' + 'V29ybGQ='
    const b64 = btoa('Hello World');
    const mid = Math.ceil(b64.length / 2);
    const chunk0 = b64.slice(0, mid);
    const chunk1 = b64.slice(mid);

    assembler.addChunk(
      { a: 'set', h: '1', tid: '42', ci: '0', m: '1' },
      chunk0,
    );
    assembler.addChunk(
      { tid: '42', ci: '1', m: '0' },
      chunk1,
    );

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][1]).toBe('Hello World');
  });

  it('reassembles out-of-order chunks', () => {
    const b64 = btoa('out of order');
    const mid = Math.ceil(b64.length / 2);
    const chunk0 = b64.slice(0, mid);
    const chunk1 = b64.slice(mid);

    // Send chunk 1 first, then chunk 0
    assembler.addChunk(
      { tid: '99', ci: '1', m: '0' },
      chunk1,
    );
    expect(onComplete).not.toHaveBeenCalled();

    assembler.addChunk(
      { a: 'set', h: '1', tid: '99', ci: '0', m: '1' },
      chunk0,
    );
    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][1]).toBe('out of order');
  });

  it('handles single-chunk transfer (m=0, ci=0)', () => {
    assembler.addChunk(
      { a: 'set', h: '1', tid: '1', ci: '0', m: '0' },
      btoa('single'),
    );

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][1]).toBe('single');
  });

  it('times out incomplete transfers', () => {
    assembler.addChunk(
      { a: 'set', h: '1', tid: '50', ci: '0', m: '1' },
      btoa('part'),
    );

    vi.advanceTimersByTime(10_000);

    expect(onError).toHaveBeenCalledWith('50', 'Transfer timed out');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('rejects when too many concurrent transfers', () => {
    // Fill up 16 concurrent transfers
    for (let i = 0; i < 16; i++) {
      assembler.addChunk(
        { tid: `tid-${i}`, ci: '0', m: '1' },
        btoa('x'),
      );
    }

    // 17th should be rejected
    assembler.addChunk(
      { tid: 'tid-overflow', ci: '0', m: '1' },
      btoa('x'),
    );

    expect(onError).toHaveBeenCalledWith(
      'tid-overflow',
      'Too many concurrent transfers',
    );
  });

  it('rejects oversized payloads', () => {
    // Create a very large base64 string that exceeds 10MB when decoded
    const bigChunk = 'A'.repeat(15 * 1024 * 1024); // ~15MB of base64

    assembler.addChunk(
      { a: 'set', h: '1', tid: '100', ci: '0', m: '0' },
      bigChunk,
    );

    expect(onError).toHaveBeenCalledWith('100', 'Message exceeds maximum size');
    expect(onComplete).not.toHaveBeenCalled();
  });

  it('ignores duplicate ci values', () => {
    const b64 = btoa('no-dup');
    const mid = Math.ceil(b64.length / 2);

    assembler.addChunk(
      { a: 'set', h: '1', tid: '200', ci: '0', m: '1' },
      b64.slice(0, mid),
    );
    // Duplicate ci=0
    assembler.addChunk(
      { tid: '200', ci: '0', m: '1' },
      btoa('different'),
    );
    // Final chunk
    assembler.addChunk(
      { tid: '200', ci: '1', m: '0' },
      b64.slice(mid),
    );

    expect(onComplete).toHaveBeenCalledTimes(1);
    expect(onComplete.mock.calls[0][1]).toBe('no-dup');
  });

  it('allows tid reuse after completion', () => {
    assembler.addChunk(
      { a: 'set', h: '1', tid: '300', ci: '0', m: '0' },
      btoa('first'),
    );
    expect(onComplete).toHaveBeenCalledTimes(1);

    // Reuse same tid
    assembler.addChunk(
      { a: 'set', h: '2', tid: '300', ci: '0', m: '0' },
      btoa('second'),
    );
    expect(onComplete).toHaveBeenCalledTimes(2);
    expect(onComplete.mock.calls[1][1]).toBe('second');
  });

  it('preserves params from first chunk (ci=0)', () => {
    const b64 = btoa('Hello params test');
    const mid = Math.ceil(b64.length / 2);

    assembler.addChunk(
      { a: 'set', h: '5', tid: '400', ci: '0', m: '1' },
      b64.slice(0, mid),
    );
    assembler.addChunk(
      { tid: '400', ci: '1', m: '0' },
      b64.slice(mid),
    );

    expect(onComplete.mock.calls[0][0]).toMatchObject({
      a: 'set',
      h: '5',
      tid: '400',
    });
  });

  it('dispose clears all pending transfers', () => {
    assembler.addChunk(
      { tid: '500', ci: '0', m: '1' },
      btoa('x'),
    );
    assembler.addChunk(
      { tid: '501', ci: '0', m: '1' },
      btoa('y'),
    );

    assembler.dispose();

    // Advance timers - should not trigger timeout errors since dispose cleared them
    vi.advanceTimersByTime(20_000);
    expect(onError).not.toHaveBeenCalled();
  });
});
