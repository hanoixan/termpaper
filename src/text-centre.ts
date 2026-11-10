/**
 * Chrome text centred by its capitals' ink, not by its font's ascent and descent. A line of text sits
 * in its line box by the font's ascent and descent, so a font whose ascent is tall for its capitals
 * draws them high: WSL's fallback for Segoe UI (13 and 8 px at 12 px) drew the pane bar's title and the
 * tabs' text 2 to 3.5 px high (hand check 6). The shift is the font's own: its ascent, descent and capital
 * height, measured on a canvas, whatever the line's height.
 */

/** A font's ascent, descent and capital height at a size, as a canvas measures them. */
interface CapMetrics {
  ascent: number;
  descent: number;
  cap: number;
}

/**
 * How far down to move a line of text so its capitals' ink is centred in its line: the line's height
 * cancels out, (descent - ascent + capital) / 2, to the nearest whole pixel (a half pixel's move drew
 * the text's edges differently from one shot to the next); none where it is off by less than a pixel
 * already. Toward 0 instead left the Mac's 1.8 px a pixel short, 1.3 px off (hand check 7). 0 where the
 * font cannot be measured.
 * @internal Exported for its tests.
 */
export function capCentreShift(fontSize: number, family: string, measure: (size: number, family: string) => CapMetrics | null = measureCap): number {
  const m = measure(fontSize, family);
  if (!m) return 0;
  const shift = (m.descent - m.ascent + m.cap) / 2;
  return Math.abs(shift) < 1 ? 0 : Math.round(shift);
}

/** A font's ascent, descent and capital height at `fontSize`, from a canvas; null without one. */
function measureCap(fontSize: number, family: string, weight = ''): CapMetrics | null {
  const g = typeof document !== 'undefined' ? document.createElement('canvas').getContext?.('2d') : null;
  if (!g) return null;
  g.font = `${weight} ${fontSize}px ${family}`.trim();
  const m = g.measureText('H');
  if (!Number.isFinite(m.fontBoundingBoxAscent) || !Number.isFinite(m.actualBoundingBoxAscent)) return null;
  return { ascent: m.fontBoundingBoxAscent, descent: m.fontBoundingBoxDescent, cap: m.actualBoundingBoxAscent };
}

/** The shifts worked out, by size and font. */
const shifts = new Map<string, number>();

/** The shift for text `fontSize` px high in `family`, worked out once. */
export function shiftFor(fontSize: number, family: string): number {
  const key = `${fontSize} ${family}`;
  let shift = shifts.get(key);
  if (shift === undefined) {
    shift = family ? capCentreShift(fontSize, family) : 0;
    shifts.set(key, shift);
  }
  return shift;
}

/**
 * Moves `el`'s text (an element in the page, its font as styled) so its capitals are centred in its line
 * (`position: relative`, so an inline element moves too, and nothing around it does).
 */
export function centreCaps(el: HTMLElement): void {
  const cs = getComputedStyle(el);
  const size = parseFloat(cs.fontSize);
  if (!Number.isFinite(size) || !cs.fontFamily) return;
  const shift = shiftFor(size, cs.fontFamily);
  el.style.position = shift ? 'relative' : '';
  el.style.top = shift ? `${shift}px` : '';
}
