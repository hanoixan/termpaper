import { describe, it, expect } from 'vitest';
import {
  parseApcParams,
  parseApc,
  encodeApc,
  encodePayload,
} from '../src/apc-protocol';

describe('parseApcParams', () => {
  it('parses comma-separated key=value pairs', () => {
    const result = parseApcParams('a=set,h=1,tid=100');
    expect(result).toEqual({ a: 'set', h: '1', tid: '100' });
  });

  it('handles single param', () => {
    const result = parseApcParams('a=close');
    expect(result).toEqual({ a: 'close' });
  });

  it('handles empty string', () => {
    const result = parseApcParams('');
    expect(result).toEqual({});
  });

  it('handles value with equals sign', () => {
    const result = parseApcParams('a=set,data=x=y');
    expect(result).toEqual({ a: 'set', data: 'x=y' });
  });
});

describe('parseApc', () => {
  it('parses APC with T prefix and payload', () => {
    // btoa('Hello') = 'SGVsbG8='
    const result = parseApc('Ta=set,h=1;SGVsbG8=');
    expect(result.params).toEqual({ a: 'set', h: '1' });
    expect(result.payload).toBe('Hello');
  });

  it('parses APC without payload', () => {
    const result = parseApc('Ta=close');
    expect(result.params).toEqual({ a: 'close' });
    expect(result.payload).toBeNull();
  });

  it('parses APC without T prefix', () => {
    const result = parseApc('a=close');
    expect(result.params).toEqual({ a: 'close' });
    expect(result.payload).toBeNull();
  });

  it('handles chunked message params', () => {
    // btoa('chunk') = 'Y2h1bms='
    const result = parseApc('Ta=set,h=1,tid=42,ci=0,m=1;Y2h1bms=');
    expect(result.params).toEqual({
      a: 'set',
      h: '1',
      tid: '42',
      ci: '0',
      m: '1',
    });
    expect(result.payload).toBe('chunk');
  });
});

describe('encodeApc', () => {
  it('encodes params without payload', () => {
    const result = encodeApc({ a: 'close' });
    expect(result).toBe('\x1b]7770;Ta=close\x07');
  });

  it('encodes params with payload', () => {
    const result = encodeApc({ a: 'set', h: '1' }, 'Hello');
    expect(result).toBe('\x1b]7770;Ta=set,h=1;SGVsbG8=\x07');
  });

  it('round-trips with parseApc', () => {
    const original = { a: 'event', n: 'click' };
    const payload = '{"x":10}';
    const encoded = encodeApc(original, payload);

    // Strip OSC 7770 envelope, then parse
    const body = encoded.slice(7, -1); // remove \x1b]7770; and \x07
    const { params, payload: decoded } = parseApc(body);

    expect(params.a).toBe('event');
    expect(params.n).toBe('click');
    expect(decoded).toBe('{"x":10}');
  });
});

describe('encodePayload', () => {
  it('base64-encodes a string', () => {
    const result = encodePayload('Hello');
    expect(result).toBe('SGVsbG8=');
  });

  it('handles empty string', () => {
    const result = encodePayload('');
    expect(result).toBe('');
  });
});
