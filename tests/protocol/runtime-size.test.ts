import { afterEach, describe, expect, it } from 'vitest';
import { LINE_FEED_RUNTIME } from '../../src/protocol/page-runtime';
import { runtimeFrame, RuntimeFrame } from '../canvas/runtime-frame';

/** A frame of the line feed runtime whose document measures `box` (jsdom lays nothing out). */
function frame(box: { width: number; height: number }): RuntimeFrame {
  return runtimeFrame({
    code: LINE_FEED_RUNTIME,
    before: (win) => {
      win.requestAnimationFrame = (fn: () => void) => { fn(); return 1; };
      win.document.documentElement.getBoundingClientRect = () => ({ ...box, left: 0, top: 0, right: box.width, bottom: box.height });
    },
  });
}

describe('line feed runtime: the page\'s natural size, rect and view (RFC 8.2, appendix B.3)', () => {
  let rf: RuntimeFrame | null = null;
  afterEach(() => { rf?.dispose(); rf = null; });

  it('reports nothing while no side is free or stated', () => {
    rf = frame({ width: 300, height: 40 });
    rf.send('_rect', { rect: { row: 0, col: 0, rows: 3, cols: 80, width: 640, height: 51 }, free: { width: false, height: false } });
    expect(rf.named('_size')).toEqual([]);
  });

  it('measures a free side, the width at fit-content, and says so again only when it changes', () => {
    const box = { width: 120, height: 34 };
    rf = frame(box);
    rf.send('_rect', { rect: null, free: { width: true, height: true } });
    expect(rf.win.document.documentElement.style.width).toBe('fit-content');
    expect(rf.named('_size').map((m) => m.data)).toEqual([{ width: 120, height: 34, statedWidth: false, statedHeight: false }]);
    rf.win.termpaper.setSize(null); // nothing stated: the same size, not sent again
    expect(rf.named('_size')).toHaveLength(1);
    box.height = 50000; // a 100vh page measures as it is given; the terminal caps it
    rf.win.termpaper.setSize({});
    expect(rf.named('_size').map((m) => m.data.height)).toEqual([34, 50000]);
  });

  it('sends a size the page states, either side null to be measured', () => {
    rf = frame({ width: 640, height: 20 });
    rf.win.termpaper.setSize({ width: 200, height: null });
    expect(rf.named('_size').map((m) => m.data)).toEqual([{ width: 200, height: 20, statedWidth: true, statedHeight: false }]);
    rf.win.termpaper.setSize({ width: -5, height: 'x' });
    expect(rf.named('_size')).toHaveLength(1); // nothing stated, nothing free: not sent
  });

  it('gives the page its rect and view, with their events, from the terminal only', () => {
    rf = frame({ width: 640, height: 20 });
    const seen: unknown[] = [];
    rf.win.termpaper.on('rect', (r: unknown) => seen.push(['rect', r]));
    rf.win.termpaper.on('view', (v: unknown) => seen.push(['view', v]));
    const rect = { row: 0, col: 0, rows: 10, cols: 80, width: 640, height: 170 };
    rf.send('_rect', { rect, free: {} });
    rf.send('_view', { x: 0, y: 34, width: 640, height: 136 });
    expect(rf.win.termpaper.rect).toEqual(rect);
    expect(rf.win.termpaper.view).toEqual({ x: 0, y: 34, width: 640, height: 136 });
    rf.send('_view', null); // scrolled off
    expect(rf.win.termpaper.view).toBeNull();
    expect(seen).toEqual([['rect', rect], ['view', { x: 0, y: 34, width: 640, height: 136 }], ['view', null]]);
    // Not from the terminal: ignored.
    rf.win.dispatchEvent(new rf.win.MessageEvent('message', { data: { name: '_view', data: { x: 9 } }, source: rf.win }));
    expect(rf.win.termpaper.view).toBeNull();
  });
});
