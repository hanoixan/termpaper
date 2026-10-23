// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { nth } from '../src/bounds';

describe('nth', () => {
  it('gives the item at an index inside the list', () => {
    expect(nth([10, 20, 30], 0)).toBe(10);
    expect(nth([10, 20, 30], 2)).toBe(30);
    expect(nth(new Uint8Array([7, 8]), 1)).toBe(8);
  });

  it('throws for an index outside it, so an off-by-one fails where it happens', () => {
    for (const index of [-1, 3, 1.5, NaN]) expect(() => nth([10, 20, 30], index)).toThrow(RangeError);
    expect(() => nth([], 0)).toThrow('index 0 is outside a list of 0');
  });

  it('gives an item that is itself undefined, where the list holds one', () => {
    expect(nth([undefined, 1], 0)).toBeUndefined();
  });
});
