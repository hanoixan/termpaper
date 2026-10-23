// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { enlargeChain, focusSizes, resizeAround } from '../src/focus-size';

const product = (xs: number[]) => xs.reduce((p, x) => p * x, 1);

describe('enlargeChain', () => {
  it('leaves a chain that already reaches the minimum alone', () => {
    expect(enlargeChain([0.8, 0.9], 0.5)).toEqual([0.8, 0.9]);
  });

  it('is off at 0', () => {
    expect(enlargeChain([0.1, 0.2], 0)).toEqual([0.1, 0.2]);
  });

  it('raises a single share to the minimum', () => {
    expect(enlargeChain([0.25], 0.6)[0]).toBeCloseTo(0.6);
  });

  it('raises nested shares so their product reaches the minimum, each growing', () => {
    const out = enlargeChain([0.5, 0.25], 0.5);
    expect(product(out)).toBeCloseTo(0.5);
    expect(out[0]).toBeGreaterThan(0.5);
    expect(out[1]).toBeGreaterThan(0.25);
  });

  it('caps the minimum below the whole area', () => {
    expect(enlargeChain([0.5], 1)[0]).toBeCloseTo(0.95);
  });
});

describe('resizeAround', () => {
  it('gives the child its share and scales the others in proportion', () => {
    const out = resizeAround([0.2, 0.2, 0.6], 0, 0.6);
    expect(out[0]).toBeCloseTo(0.6);
    expect(out[1]).toBeCloseTo(0.1);
    expect(out[2]).toBeCloseTo(0.3);
  });

  it('never shrinks the child', () => {
    expect(resizeAround([0.7, 0.3], 0, 0.5)).toEqual([0.7, 0.3]);
  });
});

describe('focusSizes', () => {
  it('enlarges only along the axis of each split', () => {
    // Left/right split, focused pane on the right inside a top/bottom split.
    const shown = focusSizes([
      { direction: 'vertical', sizes: [0.7, 0.3], index: 1 },
      { direction: 'horizontal', sizes: [0.5, 0.5], index: 0 },
    ], 0.5, 0);
    expect(shown[0][1]).toBeCloseTo(0.5);
    expect(shown[0][0]).toBeCloseTo(0.5);
    expect(shown[1]).toEqual([0.5, 0.5]);
  });

  it('shares the height between nested horizontal splits', () => {
    const shown = focusSizes([
      { direction: 'horizontal', sizes: [0.5, 0.5], index: 1 },
      { direction: 'vertical', sizes: [0.5, 0.5], index: 0 },
      { direction: 'horizontal', sizes: [0.5, 0.5], index: 0 },
    ], 0, 0.6);
    expect(shown[0][1] * shown[2][0]).toBeCloseTo(0.6);
    expect(shown[1]).toEqual([0.5, 0.5]);
    for (const sizes of shown) expect(sizes.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });

  it('works on sizes that do not add up to 1', () => {
    const shown = focusSizes([{ direction: 'vertical', sizes: [1, 3], index: 0 }], 0.5, 0);
    expect(shown[0][0]).toBeCloseTo(0.5);
    expect(shown[0][1]).toBeCloseTo(0.5);
  });
});
