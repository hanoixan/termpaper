/**
 * The vendored xterm's text weight (vendor/xterm/PATCHES.md, patch 38): regular text thickened by up to
 * `textWeight` px, by the text colour's luma alone (brighter more), shaped by `textWeightBlend`.
 */
import { describe, expect, it } from 'vitest';
import { luma, strokeWidth, weightShare } from 'browser/renderer/shared/TextWeight';

describe('text weight', () => {
  it('blend 50 is linear: the luma', () => {
    for (const x of [0, 0.25, 0.5, 0.9, 1]) expect(weightShare(x, 50)).toBeCloseTo(x);
  });

  it('blend 0 thickens nothing, 100 every colour fully but black', () => {
    for (const x of [0, 0.3, 0.7, 1]) expect(weightShare(x, 0)).toBe(0);
    for (const x of [0.01, 0.3, 0.7, 1]) expect(weightShare(x, 100)).toBeCloseTo(1);
    expect(weightShare(0, 100)).toBe(0);
  });

  it('follows the piecewise curve on both sides of 50', () => {
    // s = -0.5: 1 - (1 - x) / ((1 - x) + 0.5 x); s = 0.5: x / (x + 0.5 (1 - x)).
    expect(weightShare(0.2, 25)).toBeCloseTo(1 - 0.8 / 0.9);
    expect(weightShare(0.2, 75)).toBeCloseTo(0.2 / 0.6);
  });

  it('is continuous at 50, and rises with blend and with brightness', () => {
    expect(weightShare(0.4, 49.999)).toBeCloseTo(weightShare(0.4, 50), 3);
    expect(weightShare(0.4, 30)).toBeLessThan(weightShare(0.4, 70));
    expect(weightShare(0.8, 60)).toBeGreaterThan(weightShare(0.2, 60));
  });

  it('white text gets the whole weight, black none, at the default blend; the background never counts', () => {
    expect(luma(0x000000ff)).toBe(0);
    expect(luma(0xffffffff)).toBe(1);
    expect(strokeWidth(0xffffffff, 0.3, 50, 2)).toBeCloseTo(0.6);
    expect(strokeWidth(0x000000ff, 0.3, 50, 2)).toBe(0);
    expect(strokeWidth(0xffffffff, 0, 50, 2)).toBe(0);
  });
});
