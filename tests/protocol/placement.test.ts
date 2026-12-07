import { describe, expect, it } from 'vitest';
import vectors from '../../fixtures/1338/content.json';
import { coverage, DEFAULT_BLEND, endOnly, endTied, type Natural, parseBlend, parsePlacement, type Placement, placementOfRows, reserved, resolve } from '../../src/protocol/placement';
import { edge, parseBody } from '../../src/protocol/wire';

const keysOf = (body: string) => parseBody(body)!.keys;
const wire = (e: Placement['ct']) => (e === null ? '' : e.from === 'end' ? `-${e.n}` : String(e.n));
const cell = { width: 8, height: 17 };
const screen = { width: 80 * 8, height: 24 * 17 };
const place = (body: string) => parsePlacement(keysOf(`c;k=1;i=0;${body}`))!;
const at = (body: string, anchor: number, end: number, natural: Natural | null = null, blend = DEFAULT_BLEND) =>
  resolve(place(body), { anchor, end, cols: 80, cell, screen, natural, blend });

describe('line feed content placement (RFC 8.2 to 8.4, fixtures/1338/content.json)', () => {
  it.each(vectors.valid)('parses $name', (v) => {
    const keys = keysOf(v.body);
    const p = parsePlacement(keys)!;
    expect({ ct: wire(p.ct), cb: wire(p.cb), cl: wire(p.cl), cr: wire(p.cr), nr: p.noReserve, ov: p.over }).toEqual(v.placement);
    const b = parseBlend(keys)!;
    expect({ m: b.mask, nf: b.noFg, tn: b.tint, a: b.scale, j: b.justify }).toEqual(v.blend);
    expect(reserved(p)).toBe(v.reserved);
  });

  it.each(vectors.malformed)('refuses $name', (v) => {
    const msg = parseBody(v.body);
    expect(msg === null || parsePlacement(msg.keys) === null || parseBlend(msg.keys) === null).toBe(true);
  });

  it('keeps -0 apart from 0, and an empty value free', () => {
    expect(edge('-0')).toEqual({ from: 'end', n: 0 });
    expect(edge('0')).toEqual({ from: 'start', n: 0 });
    expect(edge('')).toBeNull();
    expect(edge(true)).toBeUndefined();
    expect(edge('65536')).toBeUndefined();
  });

  it('tells end-tied and end-only content apart', () => {
    expect([endTied(place('cb=9')), endTied(place('cb=-0')), endTied(place('ct=-2;cb=-0'))]).toEqual([false, true, true]);
    expect([endOnly(place('cb=-0')), endOnly(place('ct=-2;cb=-0'))]).toEqual([false, true]);
  });

  it('reserves cb + 1 rows only when both row edges count from the anchor and nr is not set (RFC 8.3)', () => {
    const table: [string, number][] = [
      ['cb=9', 10], ['cb=0', 1], ['ct=3;cb=4', 5], ['cb=9;nr', 0], ['cb=-0', 0], ['ct=-3;cb=-0', 0], ['ct=2;cb=-0', 0],
      ['cb=', 0], ['ct=;cb=4', 0], ['cb=4;cl=;cr=', 5],
    ];
    for (const [body, n] of table) expect([body, reserved(place(body))]).toEqual([body, n]);
  });

  it('places cb=9 exactly where h=10 was: ten rows from the anchor, the pane\'s width', () => {
    const r = at('cb=9', 30, 30);
    expect(r).toMatchObject({ top: 30 * 17, left: 0, width: 640, height: 170, lines: [30, 39], columns: [0, 79], ok: true });
    expect(r.page).toEqual({ width: 640, height: 170, x: 0, y: 0, sx: 1, sy: 1 });
    expect(resolve(placementOfRows(10), { anchor: 30, end: 30, cols: 80, cell, screen })).toEqual(r);
  });

  it('resolves every example of 8.2', () => {
    // The whole span, growing as the program prints.
    expect(at('cb=-0;nr', 10, 25).lines).toEqual([10, 25]);
    // The span's last 10 rows, clamped to the anchor on a short span.
    expect(at('ct=-9;cb=-0;nr', 10, 25).lines).toEqual([16, 25]);
    expect(at('ct=-9;cb=-0;nr', 10, 13).lines).toEqual([10, 13]);
    // A 3-row footer.
    expect(at('ct=-2;cb=-0;nr;ov', 10, 40).lines).toEqual([38, 40]);
    // A badge at the anchor row's right end, as wide and tall as its page.
    const badge = at('cb=;cl=;cr=-0;nr;ov', 5, 5, { width: 50, height: 20, statedWidth: false, statedHeight: false });
    expect(badge).toMatchObject({ top: 5 * 17, left: 640 - 50, width: 50, height: 20, lines: [5, 6], columns: [73, 79] });
    // A page of a stated size fitted into 6 reserved rows and aligned left.
    const fitted = at('cb=5;a=fit;j=lc', 0, 0, { width: 200, height: 51, statedWidth: true, statedHeight: true }, { ...DEFAULT_BLEND, justify: 'lc' });
    expect(fitted.page).toEqual({ width: 200, height: 51, x: 0, y: 0, sx: 2, sy: 2 });
    expect([fitted.width, fitted.height]).toEqual([640, 102]);
  });

  it('shows a resolved error once the span is long enough', () => {
    expect(at('ct=5;cb=-0', 10, 12).ok).toBe(false);
    expect(at('ct=5;cb=-0', 10, 15).ok).toBe(true);
    expect(at('ct=5;cb=-0', 10, 15).lines).toEqual([15, 15]);
    // Columns cross on a narrow pane.
    expect(resolve(place('cb=1;cl=10;cr=-0'), { anchor: 0, end: 0, cols: 8, cell, screen }).ok).toBe(false);
    expect(coverage(at('ct=5;cb=-0', 10, 12), 0, 24, 80)).toEqual([]);
  });

  it('caps a free side at 8192 CSS px or the pane\'s extent, at least 1 px', () => {
    const tall = at('cb=', 0, 0, { width: 640, height: 50000, statedWidth: false, statedHeight: false });
    expect(tall.height).toBe(8192);
    const huge = { width: 10000, height: 10000 };
    expect(resolve(place('cb='), { anchor: 0, end: 0, cols: 80, cell, screen: huge, natural: { width: 1, height: 50000, statedWidth: false, statedHeight: false } }).height).toBe(10000);
    const wide = at('cb=0;cl=;cr=', 0, 0, { width: 20000, height: 10, statedWidth: false, statedHeight: false });
    expect([wide.left, wide.width]).toEqual([0, 8192]);
    // Before the page reports, a free height is one row and a free width the pane's.
    expect(at('cb=', 0, 0).height).toBe(17);
    expect(at('cb=0;cl=;cr=', 0, 0).width).toBe(640);
  });

  it('scales and places a stated page by a and j (9.7.2\'s geometry)', () => {
    const natural = { width: 100, height: 100, statedWidth: true, statedHeight: true };
    const box = 'cb=9;cl=0;cr=19'; // 160 × 170
    const page = (scale: 'fit' | 'fill' | 'stretch', justify: string) => at(box, 0, 0, natural, { ...DEFAULT_BLEND, scale, justify }).page;
    expect(page('fit', 'cc')).toEqual({ width: 100, height: 100, x: 0, y: 5, sx: 1.6, sy: 1.6 });
    expect(page('fit', 'lb')).toEqual({ width: 100, height: 100, x: 0, y: 10, sx: 1.6, sy: 1.6 });
    expect(page('fill', 'cc')).toEqual({ width: 100, height: 100, x: -5, y: 0, sx: 1.7, sy: 1.7 });
    expect(page('fill', 'rt')).toEqual({ width: 100, height: 100, x: -10, y: 0, sx: 1.7, sy: 1.7 });
    expect(page('stretch', 'cc')).toEqual({ width: 100, height: 100, x: 0, y: 0, sx: 1.6, sy: 1.7 });
    // A free height takes the constrained width's scale (fit, fill), or 1 (stretch).
    const free = (scale: 'fit' | 'stretch') => at('cb=;cl=0;cr=19', 0, 0, natural, { ...DEFAULT_BLEND, scale });
    expect([free('fit').height, free('fit').page.sy]).toEqual([160, 1.6]);
    expect([free('stretch').height, free('stretch').page.sy]).toEqual([100, 1]);
    // A page with no stated size is laid out at the rectangle's size: a and j change nothing.
    expect(at(box, 0, 0, null, { ...DEFAULT_BLEND, scale: 'fill', justify: 'rb' }).page).toEqual({ width: 160, height: 170, x: 0, y: 0, sx: 1, sy: 1 });
  });

  it('covers the viewport cells any part of the rectangle covers', () => {
    expect(coverage(at('cb=2;cl=3;cr=5', 10, 10), 9, 24, 80)).toEqual([[1, 3, 5], [2, 3, 5], [3, 3, 5]]);
    expect(coverage(at('cb=2', 10, 10), 11, 2, 80)).toEqual([[0, 0, 79], [1, 0, 79]]);
    // A free edge off the cell grid: the partly covered cell counts.
    const badge = at('cb=;cl=;cr=-0', 0, 0, { width: 12, height: 20, statedWidth: false, statedHeight: false });
    expect(coverage(badge, 0, 24, 80)).toEqual([[0, 78, 79], [1, 78, 79]]);
    expect(coverage(at('cb=5;cl=78;cr=100', 0, 0), 0, 24, 80)[0]).toEqual([0, 78, 79]);
  });
});
