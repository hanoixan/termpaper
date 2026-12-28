// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// examples/pages/banner.html's script, run against a canvas whose context notes each letter drawn (fillText,
// strokeText) with the clip it was drawn under and where it lands: every glyph must stay in its own slot of
// the atlas, or its texture shows a piece of its neighbour's.
const html = readFileSync(resolve(__dirname, '../../examples/pages/banner.html'), 'utf8');
const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

type Rect = [number, number, number, number];
type Drawn = { op: 'fill' | 'stroke'; text: string; at: [number, number]; scaleX: number; width: number; clip: Rect | null; fillStyle: string };

function draw(config: { height: number; style: string; cell: [number, number] }, wide = 0.6) {
  const drawn: Drawn[] = [];
  let clip: Rect | null = null;
  let path: Rect | null = null;
  // (a transform of a scale and a translation, enough for the page's translate then scale)
  let t = { sx: 1, sy: 1, tx: 0, ty: 0 };
  const saved: { clip: Rect | null; t: typeof t }[] = [];
  let px = 10;
  const g = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineJoin: '',
    textAlign: '',
    textBaseline: '',
    fontStretch: '',
    set font(f: string) { px = parseFloat(f.split(' ')[1]); },
    get font() { return `700 ${px}px x`; },
    clearRect() {},
    save() { saved.push({ clip, t: { ...t } }); },
    restore() { const s = saved.pop()!; clip = s.clip; t = s.t; },
    beginPath() { path = null; },
    rect(x: number, y: number, w: number, h: number) { path = [x, y, w, h]; },
    clip() { clip = path; },
    translate(x: number, y: number) { t = { ...t, tx: t.tx + x * t.sx, ty: t.ty + y * t.sy }; },
    scale(x: number, y: number) { t = { ...t, sx: t.sx * x, sy: t.sy * y }; },
    // A face whose letters are `wide` of the size wide, rising 0.75 of it above the baseline and 0.2 below.
    measureText: (s: string) => ({ width: s.length * px * wide, actualBoundingBoxAscent: px * 0.75, actualBoundingBoxDescent: px * 0.2 }),
    fillText(text: string, x: number, y: number) { note('fill', text, x, y); },
    strokeText(text: string, x: number, y: number) { note('stroke', text, x, y); },
  };
  function note(op: 'fill' | 'stroke', text: string, x: number, y: number) {
    drawn.push({ op, text, at: [t.tx + x * t.sx, t.ty + y * t.sy], scaleX: t.sx, width: text.length * px * wide * t.sx, clip, fillStyle: g.fillStyle });
  }
  const [U, V] = config.cell;
  const canvas = { width: 64 * U, height: 6 * config.height * V, getContext: () => g };
  let invalidated = 0;
  const termpaper = { canvas: { then: (fn: (c: unknown) => void) => fn(canvas) }, invalidate: () => { invalidated++; } };
  new Function('window', 'termpaper', script)({ CONFIG: config }, termpaper);
  return { drawn, invalidated, balanced: saved.length === 0 && clip === null };
}

const CELL: [number, number] = [11, 21];
const slotOf = (ch: string): Rect => {
  const k = ch.charCodeAt(0) - 32;
  return [(k % 16) * 4 * CELL[0], Math.floor(k / 16) * 3 * CELL[1], 4 * CELL[0], 3 * CELL[1]];
};
const within = (p: [number, number], s: Rect) => p[0] >= s[0] && p[0] <= s[0] + s[2] && p[1] >= s[1] && p[1] <= s[1] + s[3];

describe('the banner page (examples/pages/banner.html)', () => {
  for (const style of ['block', 'outline', 'shadow']) {
    it(`draws every ${style} glyph in its own slot, clipped to it, at once`, () => {
      const { drawn, invalidated, balanced } = draw({ height: 3, style, cell: CELL });
      expect(invalidated).toBe(1);  // drawn with no waiting: the scope ends as soon as the letters are out
      expect(balanced).toBe(true);  // every save has its restore
      const letters = new Set<string>();
      for (const d of drawn) {
        const slot = slotOf(d.text);
        expect(d.clip).toEqual(slot);           // clipped to the letter's own slot of the atlas
        expect(within(d.at, slot)).toBe(true);  // and placed in it
        letters.add(d.text);
      }
      expect(letters.size).toBe(94);  // every glyph but the space
      expect(drawn.every((d) => d.op === (style === 'outline' ? 'stroke' : 'fill'))).toBe(true);
    });
  }

  it('squeezes a letter wider than its slot into it, and leaves one that fits as it is', () => {
    // (a wide face: every letter at its natural width overflows a slot of 4 cells)
    const { drawn } = draw({ height: 3, style: 'block', cell: CELL }, 1.2);
    for (const d of drawn) {
      const slot = slotOf(d.text);
      expect(d.scaleX).toBeLessThan(1);
      expect(d.at[0] - d.width / 2).toBeGreaterThanOrEqual(slot[0] - 1e-9);  // centred in its box, inside the slot
      expect(d.at[0] + d.width / 2).toBeLessThanOrEqual(slot[0] + slot[2] + 1e-9);
    }
    const narrow = draw({ height: 3, style: 'block', cell: CELL }, 0.2).drawn;
    expect(narrow.every((d) => d.scaleX === 1)).toBe(true);
  });

  it('draws a shadow under each letter, offset down and right, under the same clip', () => {
    const { drawn } = draw({ height: 3, style: 'shadow', cell: CELL });
    const both = drawn.filter((d) => d.text === 'A');
    expect(both).toHaveLength(2);
    const [shadow, letter] = both;
    expect(shadow.fillStyle).not.toBe(letter.fillStyle);
    expect(shadow.at[0]).toBeGreaterThan(letter.at[0]);
    expect(shadow.at[1]).toBeGreaterThan(letter.at[1]);
    expect(shadow.clip).toEqual(letter.clip);
  });
});
