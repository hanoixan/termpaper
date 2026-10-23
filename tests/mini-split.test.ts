// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { miniSplitTopRow, wantsMiniSplit } from '../src/mini-split';

describe('wantsMiniSplit', () => {
  it('shows while the normal buffer is scrolled back', () => {
    expect(wantsMiniSplit('normal', 10, 50, 6)).toBe(true);
  });

  it('hides at the bottom', () => {
    expect(wantsMiniSplit('normal', 50, 50, 6)).toBe(false);
  });

  it('never shows on the alternate screen or when off', () => {
    expect(wantsMiniSplit('alternate', 0, 50, 6)).toBe(false);
    expect(wantsMiniSplit('normal', 10, 50, 0)).toBe(false);
  });
});

describe('miniSplitTopRow', () => {
  it('ends the shown rows at the cursor row', () => {
    expect(miniSplitTopRow(29, 6, 30)).toBe(24);
    expect(miniSplitTopRow(10, 6, 30)).toBe(5);
  });

  it('starts at the top when the cursor is near it', () => {
    expect(miniSplitTopRow(2, 6, 30)).toBe(0);
  });

  it('stays within the screen', () => {
    expect(miniSplitTopRow(40, 6, 30)).toBe(24);
  });
});
