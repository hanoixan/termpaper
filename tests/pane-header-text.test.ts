import { describe, expect, it } from 'vitest';
import { capCentreShift } from '../src/text-centre';

describe('the pane bar title centred by its capitals', () => {
  it('moves the text down by what a font\'s tall ascent and descent put it up (WSL\'s fallback, hand check 6)', () => {
    // As measured on WSL: 12 px text, ascent 13, descent 8, capitals 9 high: drawn 2.5 px high.
    expect(capCentreShift(12, 'x', () => ({ ascent: 13, descent: 8, cap: 9 }))).toBe(2);
    expect(capCentreShift(19, 'x', () => ({ ascent: 20, descent: 12, cap: 14 }))).toBe(3);
  });

  it("moves to the nearest whole pixel: the Mac's fallback, 1.8 px off, by 2 (hand check 7)", () => {
    // As measured on the Mac: 12 px text, ascent 13, descent 8, capitals 8.6 high.
    expect(capCentreShift(12, 'x', () => ({ ascent: 13, descent: 8, cap: 8.6 }))).toBe(2);
    // Windows' Segoe UI, 0.75 px off: within a pixel, not moved.
    expect(capCentreShift(12, 'x', () => ({ ascent: 12.9, descent: 3, cap: 8.4 }))).toBe(0);
  });

  it('moves nothing where the capitals sit centred already, and nothing without a measure', () => {
    // Ascent + descent the line's height, capitals centred in it.
    expect(capCentreShift(12, 'x', () => ({ ascent: 10, descent: 2, cap: 8 }))).toBe(0);
    expect(capCentreShift(12, 'x', () => null)).toBe(0);
  });
});
