import { describe, expect, it } from 'vitest';
import * as zlib from 'node:zlib';
import { decimal, gunzip, inputWire, parseBody } from '../../src/protocol/wire';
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
    const data = bomb(512);
    expect(data.length).toBeLessThan(1 * MiB);
    const started = performance.now();
    await expect(gunzip(data, 10 * MiB)).rejects.toThrow(/too large/);
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
