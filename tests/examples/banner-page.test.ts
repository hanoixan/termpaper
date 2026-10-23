// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// examples/pages/banner.html's script, run against a canvas whose context notes each fillRect with the clip
// it was drawn under: every glyph must stay in its own slot of the atlas, or its texture shows a piece of
// the glyph above or below.
const html = readFileSync(resolve(__dirname, '../../examples/pages/banner.html'), 'utf8');
const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

type Rect = [number, number, number, number];

function draw(config: { height: number; style: string; cell: [number, number] }) {
  const fills: { rect: Rect; clip: Rect | null }[] = [];
  let clip: Rect | null = null;
  let path: Rect | null = null;
  const saved: (Rect | null)[] = [];
  const [U, V] = config.cell;
  const g = {
    fillStyle: '',
    clearRect() {},
    save() { saved.push(clip); },
    restore() { clip = saved.pop() ?? null; },
    beginPath() { path = null; },
    rect(x: number, y: number, w: number, h: number) { path = [x, y, w, h]; },
    clip() { clip = path; },
    fillRect(x: number, y: number, w: number, h: number) { fills.push({ rect: [x, y, w, h], clip }); },
  };
  const canvas = { width: 64 * U, height: 6 * config.height * V, getContext: () => g };
  let invalidated = 0;
  const termpaper = { canvas: { then: (fn: (c: unknown) => void) => fn(canvas) }, invalidate: () => { invalidated++; } };
  new Function('window', 'termpaper', script)({ CONFIG: config }, termpaper);
  return { fills, invalidated, clipped: saved.length === 0 && clip === null };
}

const inside = (r: Rect, s: Rect) => r[0] >= s[0] && r[1] >= s[1] && r[0] + r[2] <= s[0] + s[2] && r[1] + r[3] <= s[1] + s[3];

describe('the banner page (examples/pages/banner.html)', () => {
  for (const style of ['block', 'outline', 'shadow']) {
    it(`draws every ${style} glyph only inside its own slot, at once`, () => {
      const config = { height: 3, style, cell: [11, 21] as [number, number] };
      const { fills, invalidated, clipped } = draw(config);
      expect(invalidated).toBe(1);  // drawn with no waiting: the scope ends as soon as the letters are out
      expect(clipped).toBe(true);   // every save has its restore
      expect(fills.length).toBeGreaterThan(0);
      const slots = new Set<string>();
      for (const { clip } of fills) {
        expect(clip).not.toBeNull();
        const [x, y, w, h] = clip!;
        expect([x % (4 * 11), y % (3 * 21), w, h]).toEqual([0, 0, 4 * 11, 3 * 21]);  // a slot of the atlas
        slots.add(`${x},${y}`);
      }
      expect(slots.size).toBe(94);  // every glyph but the space
    });
  }

  it('the shadow of a glyph on its bottom row reaches past its slot, so the clip is what keeps it in', () => {
    const { fills } = draw({ height: 3, style: 'shadow', cell: [11, 21] });
    const k = ','.charCodeAt(0) - 32;
    const slot: Rect = [(k % 16) * 44, Math.floor(k / 16) * 63, 44, 63];
    const own = fills.filter((f) => f.clip && f.clip[0] === slot[0] && f.clip[1] === slot[1]);
    expect(own.some((f) => !inside(f.rect, slot))).toBe(true);
  });
});
