/**
 * The vendored xterm's text weight (vendor/xterm/PATCHES.md, patch 38): regular text thickened by up to
 * `textWeight` px, by the text colour's luma alone, shaped by `textWeightBlend`. The darker half of lumas
 * (0 to 0.5) spans the curve as x = 2 × luma; text lighter than mid-grey is not thickened.
 */
import { describe, expect, it } from 'vitest';
import { luma, strokeWidth, weightShare } from 'browser/renderer/shared/TextWeight';

describe('text weight', () => {
  it('blend 50 is linear over the darker half: 1 - 2 luma', () => {
    for (const l of [0, 0.1, 0.25, 0.4]) expect(weightShare(l, 50)).toBeCloseTo(1 - 2 * l);
  });

  it('text lighter than mid-grey is never thickened', () => {
    for (const blend of [0, 50, 100]) for (const l of [0.5, 0.6, 0.9, 1]) expect(weightShare(l, blend)).toBe(0);
  });

  it('blend 0 thickens nothing, 100 every colour darker than mid-grey fully', () => {
    for (const l of [0, 0.2, 0.4]) expect(weightShare(l, 0)).toBe(0);
    for (const l of [0, 0.2, 0.49]) expect(weightShare(l, 100)).toBeCloseTo(1);
  });

  it('follows the piecewise curve on both sides of 50', () => {
    // l 0.25, x 0.5. s = -0.5: 1 - x / (x + 0.5 (1 - x)); s = 0.5: (1 - x) / ((1 - x) + 0.5 x).
    expect(weightShare(0.25, 25)).toBeCloseTo(1 - 0.5 / 0.75);
    expect(weightShare(0.25, 75)).toBeCloseTo(0.5 / 0.75);
  });

  it('is continuous at 50, and rises with blend and with darkness', () => {
    expect(weightShare(0.2, 49.999)).toBeCloseTo(weightShare(0.2, 50), 3);
    expect(weightShare(0.2, 30)).toBeLessThan(weightShare(0.2, 70));
    expect(weightShare(0.1, 60)).toBeGreaterThan(weightShare(0.4, 60));
  });

  it('black text gets the whole weight, white none, at the default blend; the background never counts', () => {
    expect(luma(0x000000ff)).toBe(0);
    expect(luma(0xffffffff)).toBe(1);
    expect(strokeWidth(0x000000ff, 0.3, 50, 2)).toBeCloseTo(0.6);
    expect(strokeWidth(0xffffffff, 0.3, 50, 2)).toBe(0);
    expect(strokeWidth(0x000000ff, 0, 50, 2)).toBe(0);
  });
});
