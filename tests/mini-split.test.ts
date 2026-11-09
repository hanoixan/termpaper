// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { draggedRows, miniSplitRowsFor, miniSplitTopRow, releasedRows, wantsMiniSplit } from '../src/mini-split';

describe('wantsMiniSplit', () => {
  it('shows while the normal buffer is scrolled back', () => {
    expect(wantsMiniSplit(10, 50, 6)).toBe(true);
  });

  it('hides at the bottom', () => {
    expect(wantsMiniSplit(50, 50, 6)).toBe(false);
  });

  it('never shows when off', () => {
    expect(wantsMiniSplit(10, 50, 0)).toBe(false);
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

describe("the mini split's rows", () => {
  it("are the setting's, at least 2, at most the pane's rows less 2; 0 off", () => {
    expect(miniSplitRowsFor(0, 30)).toBe(0);
    expect(miniSplitRowsFor(1, 30)).toBe(2);
    expect(miniSplitRowsFor(6, 30)).toBe(6);
    expect(miniSplitRowsFor(40, 30)).toBe(28);
  });

  it("dragged: whole rows from the strip's bottom, at most the pane's rows less 2; released short of 2, off", () => {
    // The strip ends at 500, rows 20 px, a pane of 24 rows.
    expect(draggedRows(500, 380, 20, 24)).toBe(6);
    expect(draggedRows(500, 389, 20, 24)).toBe(6);
    expect(draggedRows(500, 391, 20, 24)).toBe(5);
    expect(draggedRows(500, 0, 20, 24)).toBe(22);
    expect(draggedRows(500, 520, 20, 24)).toBe(0);
    expect(draggedRows(500, 400, 0, 24)).toBe(0);
    expect([0, 1, 2, 9].map(releasedRows)).toEqual([0, 0, 2, 9]);
  });
});
