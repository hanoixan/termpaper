// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { FNV_BASIS, fnvHex, fnvUpdate } from '../../src/protocol/fnv';
import { BASE62_DIGITS, base62Pattern, encodeBase62, isBase62 } from '../../src/protocol/base62';
import { loadVectors } from './vectors';

interface FnvVectors {
  basis: string;
  single: { text: string; hash: string }[];
  chains: { name: string; messages: string[]; hashes: string[] }[];
}
interface KeyVectors { base62: { n: number; width: number; text: string }[] }

const fnv = loadVectors<FnvVectors>('fnv');
const keys = loadVectors<KeyVectors>('keys');

describe('fnv', () => {
  it('starts from the offset basis', () => {
    expect(fnvHex(FNV_BASIS)).toBe(fnv.basis);
  });

  it.each(fnv.single)('hashes "$text"', ({ text, hash }) => {
    expect(fnvHex(fnvUpdate(FNV_BASIS, text))).toBe(hash);
  });

  it.each(fnv.chains)('chains $name', ({ messages, hashes }) => {
    let h = FNV_BASIS;
    messages.forEach((m, i) => {
      h = fnvUpdate(h, m);
      expect(fnvHex(h)).toBe(hashes[i]);
    });
  });
});

describe('base62', () => {
  it.each(keys.base62)('encodes $n', ({ n, width, text }) => {
    expect(encodeBase62(n, width)).toBe(text);
  });

  it('recognises Base62 text', () => {
    expect(isBase62('4fT0bQ')).toBe(true);
    expect(isBase62('4f-0bQ')).toBe(false);
    expect(isBase62('')).toBe(false);
  });

  it('matches Base62 text of a given length, as handles, keys and short ids are', () => {
    const short = base62Pattern(1, 5);
    expect(['A', 'zZ09y'].map((t) => short.test(t))).toEqual([true, true]);
    expect(['', 'abcdef', 'a-b', 'é'].map((t) => short.test(t))).toEqual([false, false, false, false]);
    expect(base62Pattern(6).test('Xk2Q9a')).toBe(true);
    expect(base62Pattern(6).test('Xk2Q9')).toBe(false);
    expect(BASE62_DIGITS).toHaveLength(62);
    expect(new Set(BASE62_DIGITS).size).toBe(62);
  });
});
