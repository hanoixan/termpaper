import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { differingPixels, FIDELITY_CHANNEL, FIDELITY_FRACTION } from '../../src/canvas/self-test/freeze';

describe('the stills\' fidelity measure (spec 6.3)', () => {
  it('counts a pixel as differing when any channel, alpha included, is more than 24 apart', () => {
    const a = new Uint8ClampedArray([10, 10, 10, 255, 0, 0, 0, 0, 100, 100, 100, 100, 5, 5, 5, 5]);
    const b = new Uint8ClampedArray([34, 10, 10, 255, 0, 0, 0, 25, 100, 100, 100, 100, 5, 5, 5, 5]);
    expect(differingPixels(a, b)).toBe(1 / 4);
    expect([FIDELITY_CHANNEL, FIDELITY_FRACTION]).toEqual([24, 0.007]);
  });
});
