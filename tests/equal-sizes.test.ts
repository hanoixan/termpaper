import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { equalSizes } from '../src/split-view-types';

describe('equalSizes', () => {
  it('divides a container equally', () => {
    expect(equalSizes(2)).toEqual([0.5, 0.5]);
    expect(equalSizes(4)).toEqual([0.25, 0.25, 0.25, 0.25]);
  });

  it('sums to one', () => {
    expect(equalSizes(3).reduce((a, b) => a + b, 0)).toBeCloseTo(1);
  });
});
