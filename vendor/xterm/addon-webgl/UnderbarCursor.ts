/**
 * Termpaper (patch 36): where the underline cursors draw. Upstream draws them at the cell's foot, which a font with
 * a deep descent (WSL's fallback monospace) puts well below the text: a horizontal line under the next row's top
 * more than under the letter. They draw just under the ink of `_` instead, where the font itself draws an underbar.
 */
import { TEXT_BASELINE } from 'browser/renderer/shared/Constants';

/**
 * The cursor line's top within its cell, in device px: `inkBelowCharBottom` px below the foot of the glyph box (the
 * `_` ink's foot, measured from the baseline the atlas draws glyphs on, negative when above it), a whole pixel,
 * kept in the cell with room for the line.
 * @internal Exported for its tests.
 */
export function underbarTop(cellHeight: number, charTop: number, charHeight: number, inkBelowCharBottom: number, lineHeight: number): number {
  const top = Math.round(charTop + charHeight + inkBelowCharBottom);
  return Math.max(0, Math.min(cellHeight - lineHeight, top));
}

const measured = new Map<string, number | null>();

/**
 * How far below the glyph box's foot the ink of `_` ends, in device px, for the font the atlas draws with (the
 * baseline it uses, at the glyph box's foot). null where it cannot be measured (no canvas): the cell's foot then.
 */
export function underbarInk(fontFamily: string, deviceFontSize: number): number | null {
  const key = `${deviceFontSize}px ${fontFamily}`;
  const known = measured.get(key);
  if (known !== undefined) return known;
  let ink: number | null = null;
  try {
    const g = typeof document !== 'undefined' ? document.createElement('canvas').getContext('2d') : null;
    if (g) {
      g.font = key;
      g.textBaseline = TEXT_BASELINE;
      const m = g.measureText('_');
      ink = Number.isFinite(m.actualBoundingBoxDescent) && m.width > 0 ? m.actualBoundingBoxDescent : null;
    }
  } catch {
    ink = null;
  }
  measured.set(key, ink);
  return ink;
}
