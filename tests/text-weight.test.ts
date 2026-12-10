/**
 * The vendored xterm's text weight (vendor/xterm/PATCHES.md, patch 38): regular text thickened by up to
 * `textWeight` px, by the text colour's luma alone, shaped by `textWeightBlend`.
 */
import { describe, expect, it } from 'vitest';
import { luma, strokeWidth, weightShare } from 'browser/renderer/shared/TextWeight';

describe('text weight', () => {
  it('blend 50 is linear: 1 - luma', () => {
    for (const x of [0, 0.25, 0.5, 0.9, 1]) expect(weightShare(x, 50)).toBeCloseTo(1 - x);
  });

  it('blend 0 thickens nothing, 100 every colour fully but white', () => {
    for (const x of [0, 0.3, 0.7, 1]) expect(weightShare(x, 0)).toBe(0);
    for (const x of [0, 0.3, 0.7, 0.99]) expect(weightShare(x, 100)).toBeCloseTo(1);
    expect(weightShare(1, 100)).toBe(0);
  });

  it('follows the piecewise curve on both sides of 50', () => {
    // s = -0.5: 1 - x / (x + 0.5 (1 - x)); s = 0.5: (1 - x) / ((1 - x) + 0.5 x).
    expect(weightShare(0.5, 25)).toBeCloseTo(1 - 0.5 / 0.75);
    expect(weightShare(0.5, 75)).toBeCloseTo(0.5 / 0.75);
  });

  it('is continuous at 50, and rises with blend and with darkness', () => {
    expect(weightShare(0.4, 49.999)).toBeCloseTo(weightShare(0.4, 50), 3);
    expect(weightShare(0.4, 30)).toBeLessThan(weightShare(0.4, 70));
    expect(weightShare(0.2, 60)).toBeGreaterThan(weightShare(0.8, 60));
  });

  it('black text gets the whole weight, white none, at the default blend; the background never counts', () => {
    expect(luma(0x000000ff)).toBe(0);
    expect(luma(0xffffffff)).toBe(1);
    expect(strokeWidth(0x000000ff, 0.3, 50, 2)).toBeCloseTo(0.6);
    expect(strokeWidth(0xffffffff, 0.3, 50, 2)).toBe(0);
    expect(strokeWidth(0x000000ff, 0, 50, 2)).toBe(0);
  });
});
