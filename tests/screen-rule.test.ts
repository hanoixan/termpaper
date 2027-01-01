import { describe, expect, it } from 'vitest';
import { clipped, screenFor } from '../src/screen-rule';

describe('screenFor', () => {
  it('a pane that fits takes what fits its box', () => {
    expect(screenFor({ cols: 50, rows: 10 }, { cols: 80, rows: 24 }, true)).toEqual({ cols: 50, rows: 10 });
  });

  it('an unfocused pane grows along an axis where its box is larger', () => {
    expect(screenFor({ cols: 100, rows: 10 }, { cols: 80, rows: 24 }, false)).toEqual({ cols: 100, rows: 24 });
    expect(screenFor({ cols: 20, rows: 40 }, { cols: 80, rows: 24 }, false)).toEqual({ cols: 80, rows: 40 });
  });

  it('an unfocused pane never shrinks', () => {
    expect(screenFor({ cols: 6, rows: 4 }, { cols: 80, rows: 24 }, false)).toEqual({ cols: 80, rows: 24 });
  });
});

describe('clipped', () => {
  it('when either axis is larger than the box', () => {
    expect(clipped({ cols: 80, rows: 24 }, { cols: 80, rows: 24 })).toBe(false);
    expect(clipped({ cols: 81, rows: 24 }, { cols: 80, rows: 24 })).toBe(true);
    expect(clipped({ cols: 80, rows: 25 }, { cols: 80, rows: 24 })).toBe(true);
    expect(clipped({ cols: 40, rows: 10 }, { cols: 80, rows: 24 })).toBe(false);
  });
});
