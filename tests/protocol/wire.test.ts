import { describe, expect, it } from 'vitest';
import { decimal, inputWire, parseBody } from '../../src/protocol/wire';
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
