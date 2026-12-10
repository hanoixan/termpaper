/**
 * The vendored xterm's glyph contrast (vendor/xterm/PATCHES.md, patch 38): a glyph drawn on a transparent
 * atlas (allowTransparency, as Termpaper's panes draw) has greyscale coverage only, which blended in sRGB
 * makes dark text on a light background thin. Its alpha is raised where the text is darker than its
 * background, the more the further apart they are; light text on a dark background is left as drawn.
 */
import { describe, expect, it } from 'vitest';
import { contrastCurve, correctGlyphAlpha, GLYPH_CONTRAST } from 'browser/renderer/shared/GlyphContrast';

const BLACK = 0x000000ff;
const WHITE = 0xffffffff;
const GREY = 0x808080ff;

/** RGBA pixels of `fg`'s colour at each alpha. */
function pixels(alphas: number[], fg = BLACK): Uint8ClampedArray {
  const data = new Uint8ClampedArray(alphas.length * 4);
  alphas.forEach((a, i) => {
    data[i * 4] = (fg >>> 24) & 0xff;
    data[i * 4 + 1] = (fg >>> 16) & 0xff;
    data[i * 4 + 2] = (fg >>> 8) & 0xff;
    data[i * 4 + 3] = a;
  });
  return data;
}

const alphasOf = (data: Uint8ClampedArray) => Array.from(data.filter((_, i) => i % 4 === 3));

describe('glyph contrast on a transparent atlas', () => {
  it('raises the edges of dark text on a light background, keeping none and full coverage as they are', () => {
    const data = pixels([0, 32, 128, 200, 255]);
    expect(correctGlyphAlpha(data, BLACK, WHITE)).toBe(true);
    const [none, faint, half, most, full] = alphasOf(data);
    expect(none).toBe(0);
    expect(full).toBe(255);
    expect(faint).toBeGreaterThan(32);
    expect(half).toBeGreaterThan(128);
    expect(most).toBeGreaterThan(200);
  });

  it('leaves light text on a dark background as drawn', () => {
    const data = pixels([0, 32, 128, 200, 255], WHITE);
    expect(correctGlyphAlpha(data, WHITE, BLACK)).toBe(false);
    expect(alphasOf(data)).toEqual([0, 32, 128, 200, 255]);
  });

  it('leaves text as light as its background as drawn', () => {
    const data = pixels([128]);
    expect(correctGlyphAlpha(data, GREY, GREY)).toBe(false);
    expect(alphasOf(data)).toEqual([128]);
  });

  it('raises less as text and background come closer', () => {
    const strong = pixels([128]);
    const weak = pixels([128], GREY);
    correctGlyphAlpha(strong, BLACK, WHITE);
    correctGlyphAlpha(weak, GREY, WHITE);
    expect(alphasOf(weak)[0]).toBeGreaterThan(128);
    expect(alphasOf(weak)[0]).toBeLessThan(alphasOf(strong)[0]);
  });

  it('is a curve that never lowers coverage and keeps its order', () => {
    const curve = contrastCurve(GLYPH_CONTRAST);
    expect(curve[0]).toBe(0);
    expect(curve[255]).toBe(255);
    for (let a = 1; a < 256; a++) {
      expect(curve[a]).toBeGreaterThanOrEqual(a);
      expect(curve[a]).toBeGreaterThanOrEqual(curve[a - 1]);
    }
  });

  it('is not bold: a hairline at full coverage stays one pixel wide', () => {
    // A one-pixel stem with faint anti-aliased neighbours: the neighbours darken, nothing new appears.
    const data = pixels([0, 24, 255, 24, 0]);
    correctGlyphAlpha(data, BLACK, WHITE);
    const out = alphasOf(data);
    expect(out[0]).toBe(0);
    expect(out[4]).toBe(0);
    expect(out[1]).toBeLessThan(128);
  });
});
