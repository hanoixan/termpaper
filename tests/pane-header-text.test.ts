import { afterEach, describe, expect, it } from 'vitest';
import { capCentreShift, shiftFor } from '../src/text-centre';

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

describe('the shift from a line laid out in the page', () => {
  const realRect = Element.prototype.getBoundingClientRect;
  const realContext = HTMLCanvasElement.prototype.getContext;
  afterEach(() => {
    Element.prototype.getBoundingClientRect = realRect;
    HTMLCanvasElement.prototype.getContext = realContext;
  });

  /** A canvas measuring a capital `cap` high, its font `ascent` and `descent`; lines laid out `height` high, their baseline `baseline` down. */
  function page(canvas: { ascent: number; descent: number; cap: number }, line: { height: number; baseline: number } | null) {
    HTMLCanvasElement.prototype.getContext = (() => ({
      font: '',
      measureText: () => ({ fontBoundingBoxAscent: canvas.ascent, fontBoundingBoxDescent: canvas.descent, actualBoundingBoxAscent: canvas.cap }),
    })) as unknown as typeof HTMLCanvasElement.prototype.getContext;
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const span = this.tagName === 'SPAN';
      const top = line ? 100 : 0;
      const bottom = !line ? 0 : span ? top + line.baseline : top + line.height;
      return { top: span ? bottom : top, bottom, height: span ? 0 : bottom - top, left: 0, right: 0, width: 0, x: 0, y: top, toJSON: () => ({}) } as DOMRect;
    };
  }

  it("moves the Mac's 8 px tab shell line by the layout's 1.4 px, where the canvas's whole-pixel metrics gave 0.85 (no move)", () => {
    // As measured on the Mac: 8 px text, its line 9 px high (line-height 9.6 px), the baseline 6 px down,
    // capitals 5.7 high; the canvas's font ascent 9 and descent 5.
    page({ ascent: 9, descent: 5, cap: 5.7 }, { height: 9, baseline: 6 });
    expect(shiftFor(8, 'mac-8px-layout', 9.6)).toBe(1);
    expect(capCentreShift(8, 'x', () => ({ ascent: 9, descent: 5, cap: 5.7 }))).toBe(0);
  });

  it('measures the line every element of that size, font and line height shares, once', () => {
    page({ ascent: 9, descent: 5, cap: 5.7 }, { height: 9, baseline: 6 });
    expect(shiftFor(8, 'cached-font', 9.6)).toBe(1);
    page({ ascent: 9, descent: 5, cap: 5.7 }, { height: 9, baseline: 7.3 });
    expect(shiftFor(8, 'cached-font', 9.6)).toBe(1);
    // Another line height is laid out again: capitals centred already there.
    expect(shiftFor(8, 'cached-font', 9)).toBe(0);
  });

  it("falls back on the canvas's font metrics where nothing is laid out", () => {
    page({ ascent: 13, descent: 8, cap: 8.6 }, null);
    expect(shiftFor(12, 'no-layout-font', 12)).toBe(2);
  });
});
