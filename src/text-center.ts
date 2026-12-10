/**
 * Chrome text centered by its capitals' ink, not by its font's ascent and descent. A line of text sits
 * in its line box by the font's ascent and descent, so a font whose ascent is tall for its capitals
 * draws them high: WSL's fallback for Segoe UI (13 and 8 px at 12 px) drew the pane bar's title and the
 * tabs' text 2 to 3.5 px high (hand check 6). The shift is the font's own, as the page lays it out: where a
 * line of it puts its baseline, and its capitals' height, whatever the line's height.
 */

/**
 * A font's ascent, descent and capital height at a size. From the page's layout, the ascent is the line's
 * top to its baseline and the descent the baseline to the line's bottom (the line's half-leading on each);
 * the difference, all the shift needs, is the font's own as the page uses it.
 */
interface CapMetrics {
  ascent: number;
  descent: number;
  cap: number;
}

/**
 * How far down to move a line of text so its capitals' ink is centered in its line: the line's height
 * cancels out, (descent - ascent + capital) / 2, to the nearest whole pixel (a half pixel's move drew
 * the text's edges differently from one shot to the next); none where it is off by less than a pixel
 * already. Toward 0 instead left the Mac's 1.8 px a pixel short, 1.3 px off (hand check 7). 0 where the
 * font cannot be measured.
 * @internal Exported for its tests.
 */
export function capCenterShift(fontSize: number, family: string, measure: (size: number, family: string) => CapMetrics | null = measureCap): number {
  const m = measure(fontSize, family);
  if (!m) return 0;
  const shift = (m.descent - m.ascent + m.cap) / 2;
  return Math.abs(shift) < 1 ? 0 : Math.round(shift);
}

/** A font's capital height at `fontSize`, from a canvas, and its context; null without one. */
function canvasCap(fontSize: number, family: string): { g: CanvasRenderingContext2D; m: TextMetrics } | null {
  const g = typeof document !== 'undefined' ? document.createElement('canvas').getContext?.('2d') : null;
  if (!g) return null;
  g.font = `${fontSize}px ${family}`;
  const m = g.measureText('H');
  if (!Number.isFinite(m.fontBoundingBoxAscent) || !Number.isFinite(m.actualBoundingBoxAscent)) return null;
  return { g, m };
}

/**
 * A font's ascent, descent and capital height at `fontSize`: from a line of it laid out in the page,
 * `lineHeight` px high (the line's real height and its baseline, measured), else from a canvas's font
 * metrics; null without either. The canvas's alone were not the layout's: on the Mac, at 8 px, it gave a
 * whole-pixel ascent 9 and descent 5 for a 0.85 px shift where the line drew the capitals 1.4 px high.
 */
function measureCap(fontSize: number, family: string, lineHeight?: number): CapMetrics | null {
  const c = canvasCap(fontSize, family);
  if (!c) return null;
  const cap = c.m.actualBoundingBoxAscent;
  const laid = layoutLine(fontSize, family, lineHeight ?? fontSize * 1.2);
  if (laid) return { ascent: laid.baseline, descent: laid.height - laid.baseline, cap };
  return { ascent: c.m.fontBoundingBoxAscent, descent: c.m.fontBoundingBoxDescent, cap };
}

/**
 * A line of capitals in `family` laid out in the page, out of sight: its height and its baseline below its
 * top, in px; null where nothing is laid out (no page body, or no layout, as in tests).
 */
function layoutLine(fontSize: number, family: string, lineHeight: number): { height: number; baseline: number } | null {
  if (typeof document === 'undefined' || !document.body) return null;
  const line = document.createElement('div');
  line.style.cssText = 'position:absolute;left:-10000px;top:0;visibility:hidden;pointer-events:none;'
    + 'margin:0;padding:0;border:0;white-space:nowrap;font-style:normal;font-weight:normal;';
  line.style.fontSize = `${fontSize}px`;
  line.style.fontFamily = family;
  line.style.lineHeight = `${lineHeight}px`;
  line.textContent = 'H';
  const mark = document.createElement('span');
  mark.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
  line.appendChild(mark);
  document.body.appendChild(line);
  try {
    const box = line.getBoundingClientRect();
    const baseline = mark.getBoundingClientRect().bottom - box.top;
    return box.height > 0 && baseline > 0 ? { height: box.height, baseline } : null;
  } finally {
    line.remove();
  }
}

/** The shifts worked out, by size, font and line height. */
const shifts = new Map<string, number>();

/**
 * The shift for text `fontSize` px high in `family`, in lines `lineHeight` px high (1.2 times the size by
 * default), worked out once.
 */
export function shiftFor(fontSize: number, family: string, lineHeight?: number): number {
  const key = `${fontSize} ${family} ${lineHeight ?? ''}`;
  let shift = shifts.get(key);
  if (shift === undefined) {
    shift = family ? capCenterShift(fontSize, family, (size, fam) => measureCap(size, fam, lineHeight)) : 0;
    shifts.set(key, shift);
  }
  return shift;
}

/**
 * Moves `el`'s text (an element in the page, its font as styled) so its capitals are centered in its line
 * (`position: relative`, so an inline element moves too, and nothing around it does).
 */
export function centerCaps(el: HTMLElement): void {
  const cs = getComputedStyle(el);
  const size = parseFloat(cs.fontSize);
  if (!Number.isFinite(size) || !cs.fontFamily) return;
  const lineHeight = parseFloat(cs.lineHeight);
  const shift = shiftFor(size, cs.fontFamily, Number.isFinite(lineHeight) && lineHeight > 0 ? lineHeight : undefined);
  el.style.position = shift ? 'relative' : '';
  el.style.top = shift ? `${shift}px` : '';
}
