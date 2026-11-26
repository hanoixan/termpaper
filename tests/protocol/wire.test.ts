import { describe, expect, it } from 'vitest';
import * as zlib from 'node:zlib';
import { decimal, gunzip, inputWire, parseBody } from '../../src/protocol/wire';
import { gzipBomb } from '../../src/canvas/self-test/gzip-bomb';
import { loadVectors } from './vectors';

interface WireVectors {
  parse: { name: string; body: string; cmd: string; keys: Record<string, string | true>; payload: string | null }[];
  malformed: { name: string; body: string }[];
  numbers: { value: string; ok: boolean }[];
  encodeInput: { cmd: string; keys: [string, string | true][]; payload: string | null; wire: string }[];
}

const v = loadVectors<WireVectors>('wire');

describe('parseBody', () => {
  it.each(v.parse)('parses $name', ({ body, cmd, keys, payload }) => {
    const msg = parseBody(body)!;
    expect(msg).not.toBeNull();
    expect(msg.cmd).toBe(cmd);
    expect(Object.fromEntries(msg.keys)).toEqual(keys);
    expect(msg.payload).toBe(payload);
    expect(msg.body).toBe(body);
  });

  it.each(v.malformed)('rejects $name', ({ body }) => {
    expect(parseBody(body)).toBeNull();
  });
});

describe('decimal', () => {
  it.each(v.numbers)('"$value" valid: $ok', ({ value, ok }) => {
    expect(decimal(value, 0, 4294967295) !== undefined).toBe(ok);
  });

  it('rejects flags and values out of range', () => {
    expect(decimal(true, 0, 10)).toBeUndefined();
    expect(decimal('11', 0, 10)).toBeUndefined();
    expect(decimal('0', 1, 10)).toBeUndefined();
  });
});

describe('inputWire', () => {
  it.each(v.encodeInput)('encodes $cmd', ({ cmd, keys, payload, wire }) => {
    expect(inputWire(cmd, keys, payload)).toBe(wire);
  });
});

describe('gunzip: decompressed size limit (RFC 3.5)', () => {
  const MiB = 1024 * 1024;

  /** A gzip bomb that inflates to `mib` MiB of zeros, built without ever holding them: one full-flushed
   * deflate block of 1 MiB of zeros, repeated, then an empty final block, in a gzip member (RFC 1952). */
  function bomb(mib: number): Uint8Array {
    const zeros = Buffer.alloc(MiB);
    const block = zlib.deflateRawSync(zeros, { finishFlush: zlib.constants.Z_FULL_FLUSH });
    let crc = 0;
    for (let i = 0; i < mib; i++) crc = zlib.crc32(zeros, crc);
    const trailer = Buffer.alloc(8);
    trailer.writeUInt32LE(crc >>> 0, 0);
    trailer.writeUInt32LE((mib * MiB) >>> 0, 4);
    const header = Buffer.from([0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff]);
    return new Uint8Array(Buffer.concat([header, ...Array(mib).fill(block), Buffer.from([0x03, 0x00]), trailer]));
  }

  it('builds a valid bomb', () => {
    expect(zlib.gunzipSync(bomb(3)).length).toBe(3 * MiB);
  });

  it('returns a payload that inflates to exactly the limit', async () => {
    const data = new Uint8Array(zlib.gzipSync(Buffer.alloc(10 * MiB)));
    expect((await gunzip(data, 10 * MiB)).length).toBe(10 * MiB);
  });

  it('rejects a payload that inflates one byte past the limit', async () => {
    const data = new Uint8Array(zlib.gzipSync(Buffer.alloc(10 * MiB + 1)));
    await expect(gunzip(data, 10 * MiB)).rejects.toThrow(/too large/);
  });

  it('aborts a gzip bomb at the limit instead of inflating it all', async () => {
    // Counted, not timed: how much the inflater gave before gunzip stopped it (a time limit failed on a
    // loaded machine, the whole suite running).
    const Real = globalThis.DecompressionStream;
    let inflated = 0;
    class Counting {
      readonly readable: ReadableStream<Uint8Array>;
      readonly writable: WritableStream<Uint8Array>;
      constructor(format: CompressionFormat) {
        const real = new Real(format);
        this.writable = real.writable as WritableStream<Uint8Array>;
        const reader = (real.readable as ReadableStream<Uint8Array>).getReader();
        this.readable = new ReadableStream<Uint8Array>({
          pull: async (controller) => {
            const { done, value } = await reader.read();
            if (done) return controller.close();
            inflated += value.length;
            controller.enqueue(value);
          },
          cancel: (why) => reader.cancel(why),
        }, { highWaterMark: 0 });
      }
    }
    globalThis.DecompressionStream = Counting as unknown as typeof DecompressionStream;
    try {
      const data = bomb(512);
      expect(data.length).toBeLessThan(1 * MiB);
      await expect(gunzip(data, 10 * MiB)).rejects.toThrow(/too large/);
      // Past the limit by at most a few of the inflater's chunks, nowhere near the bomb's 512 MiB.
      expect(inflated).toBeGreaterThan(10 * MiB);
      expect(inflated).toBeLessThan(12 * MiB);
    } finally {
      globalThis.DecompressionStream = Real;
    }
  });

  it('feeds the inflater in small slices and stops feeding it at the limit', async () => {
    // A transform may inflate a whole input chunk before the reader sees any output, so the cap only
    // bounds what is inflated if the input goes in small pieces, each only when the inflater asks.
    const Real = globalThis.DecompressionStream;
    const written: number[] = [];
    class Recording {
      readonly readable: ReadableStream<Uint8Array>;
      readonly writable: WritableStream<Uint8Array>;
      constructor(format: CompressionFormat) {
        const real = new Real(format);
        const writer = real.writable.getWriter();
        this.readable = real.readable as ReadableStream<Uint8Array>;
        this.writable = new WritableStream<Uint8Array>({
          write: async (chunk) => { written.push(chunk.length); await writer.ready; return writer.write(chunk as BufferSource); },
          close: () => writer.close(),
          abort: (r) => writer.abort(r),
        }, { highWaterMark: 1 });
      }
    }
    globalThis.DecompressionStream = Recording as unknown as typeof DecompressionStream;
    try {
      const data = bomb(512);
      await expect(gunzip(data, 10 * MiB)).rejects.toThrow(/too large/);
      expect(Math.max(...written)).toBeLessThanOrEqual(64 * 1024);
      // 10 MiB of output is about 10 KB of this input: what went in stays near that, not the 0.5 MB.
      expect(written.reduce((a, b) => a + b, 0)).toBeLessThan(200 * 1024);
    } finally {
      globalThis.DecompressionStream = Real;
    }
  });

  it('returns exactly the inflated bytes, across many slices', async () => {
    const text = Buffer.from(Array.from({ length: 200_000 }, (_, i) => String.fromCharCode(32 + (i * 7919) % 95)).join(''));
    const out = await gunzip(new Uint8Array(zlib.gzipSync(text, { level: 1 })), 10 * MiB);
    expect(Buffer.from(out).equals(text)).toBe(true);
  });
});

describe('gzipBomb, the bomb of the GPU self-test', () => {
  it('is a gzip member whose deflate data inflates to the asked size', () => {
    const b = gzipBomb(3);
    expect([b[0], b[1], b[2]]).toEqual([0x1f, 0x8b, 8]);
    expect(zlib.inflateRawSync(b.subarray(10, b.length - 8)).length).toBe(3 * 1024 * 1024);
  });
});
