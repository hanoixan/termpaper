/**
 * Copyright (c) 2026 The Termpaper authors. All rights reserved.
 * @license MIT
 *
 * Termpaper (vendor/xterm/PATCHES.md, patch 38): the text weight.
 *
 * Regular (not bold) glyphs are thickened by a stroke in their own colour around their outline, of up to
 * `textWeight` CSS px in all, scaled by how dark the text is: a text's colour alone decides it, never the
 * background behind it, which may be any colour (a translucent pane, a picture, a program's own).
 * `textWeightBlend` (0 to 100) shapes that scaling: s = blend / 50 - 1, and, for x twice the text colour's
 * luma (0 black, 1 mid-grey; text brighter than mid-grey, x > 1, is not thickened: y = 0),
 *   s < 0:  y = 1 - x / (x + (s + 1)(1 - x))
 *   s >= 0: y = (1 - x) / ((1 - x) + (1 - s) x)
 * y in 0..1 the share of `textWeight` applied. Blend 0 thickens nothing, 50 thickens as 1 - x, 100 thickens
 * every colour darker than mid-grey fully.
 */

/** The share (0 to 1) of the text weight given to text of luma `l` (0 to 1), at `blend` (0 to 100). */
export function weightShare(l: number, blend: number): number {
  const s = Math.max(-1, Math.min(1, blend / 50 - 1));
  // The darker half of lumas spans the curve; the brighter half is not thickened.
  const x = Math.max(0, 2 * l);
  if (x >= 1) {
    return 0;
  }
  let d: number;
  let y: number;
  if (s < 0) {
    d = x + (s + 1) * (1 - x);
    y = d === 0 ? 0 : 1 - x / d;
  } else {
    d = (1 - x) + (1 - s) * x;
    y = d === 0 ? 0 : (1 - x) / d;
  }
  return Math.max(0, Math.min(1, y));
}

/** The luma (0 to 1) of an 0xRRGGBBAA colour, as its sRGB values weighted (Rec. 709). */
export function luma(rgba: number): number {
  const r = (rgba >>> 24) & 0xff;
  const g = (rgba >>> 16) & 0xff;
  const b = (rgba >>> 8) & 0xff;
  // Whole weights, so white is exactly 1.
  return (2126 * r + 7152 * g + 722 * b) / (10000 * 255);
}

/** The stroke's width in device px for a regular glyph of colour `rgba`: 0 is none. */
export function strokeWidth(rgba: number, textWeight: number, blend: number, devicePixelRatio: number): number {
  if (!(textWeight > 0)) {
    return 0;
  }
  return textWeight * weightShare(luma(rgba), blend) * devicePixelRatio;
}
