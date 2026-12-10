/**
 * Copyright (c) 2026 The Termpaper authors. All rights reserved.
 * @license MIT
 *
 * Termpaper (vendor/xterm/PATCHES.md, patch 38): glyph contrast on a transparent atlas.
 *
 * With allowTransparency (Termpaper's panes) the texture atlas draws each glyph on a transparent canvas:
 * the browser gives it greyscale coverage only, and its edges are blended with the cell's background in
 * sRGB, with no gamma or contrast correction. Dark text on a light background then looks thin, almost
 * eroded, where an opaque canvas (or a system text renderer: DirectWrite's enhanced contrast, Core Text's
 * font smoothing) would not. So, as Windows Terminal's enhanced contrast and kitty's text composition do,
 * a glyph's coverage is raised where its text is darker than its background, the more the further apart
 * their luminances are: a' = 1 - (1 - a)^k, k = 1 + GLYPH_CONTRAST * (L(bg) - L(fg)). The curve keeps no
 * coverage and full coverage as they are and never lowers one: the stems' cores stay, their edges
 * darken; it is not a bolder weight. Light text on a dark background is left as drawn.
 */

import { rgb } from 'common/Color';

/** How much the coverage is raised for black text on white (k = 1 + this); a tuned value, no setting. */
export const GLYPH_CONTRAST = 0.8;

const curves = new Map<number, Uint8Array>();

/** The coverage curve for exponent `k` (a lookup table of 256), made once per `k`. */
export function contrastCurve(k: number): Uint8Array {
  let curve = curves.get(k);
  if (!curve) {
    curve = new Uint8Array(256);
    for (let a = 0; a < 256; a++) {
      curve[a] = Math.max(a, Math.round(255 * (1 - Math.pow(1 - a / 255, k))));
    }
    curves.set(k, curve);
  }
  return curve;
}

/**
 * Raises the coverage (alpha) of a glyph's pixels `data` (RGBA, as getImageData gives) drawn in `fg` on
 * a cell of `bg` (each 0xRRGGBBAA), when the text is darker than its background. False when nothing was
 * changed (light text, or as light as its background).
 */
export function correctGlyphAlpha(data: Uint8ClampedArray, fg: number, bg: number): boolean {
  const lfg = rgb.relativeLuminance(fg >>> 8);
  const lbg = rgb.relativeLuminance(bg >>> 8);
  if (lfg >= lbg) {
    return false;
  }
  // Rounded so a handful of tables serve every pair of colours.
  const k = Math.round((1 + GLYPH_CONTRAST * (lbg - lfg)) * 20) / 20;
  if (k <= 1) {
    return false;
  }
  const curve = contrastCurve(k);
  for (let i = 3; i < data.length; i += 4) {
    data[i] = curve[data[i]];
  }
  return true;
}
