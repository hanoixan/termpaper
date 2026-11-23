/**
 * Ctrl+wheel zoom by the distance turned (src/wheel-zoom.ts): a point a notch, however many events the notch
 * comes as; lines and pages; a turn the other way starts over; momentum cannot run on.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { WheelLog, WheelZoom } from '../src/wheel-zoom';

const PANE = 600;

/** The points of `turns`, each [deltaY, ms], deltaMode `mode`. */
function points(turns: [number, number][], mode = 0, zoom = new WheelZoom()): number[] {
  return turns.map(([deltaY, timeStamp]) => zoom.turn({ deltaY, deltaMode: mode, timeStamp }, PANE));
}
const sum = (ps: number[]) => ps.reduce((a, b) => a + b, 0);

describe('WheelZoom', () => {
  it('one notch, one point: Chromium\'s 100 px, or an engine\'s smaller notch', () => {
    expect(points([[-100, 1000]])).toEqual([1]);
    expect(points([[100, 1000]])).toEqual([-1]);
    expect(points([[-53, 1000]])).toEqual([1]);
    // Notches apart are a point each.
    expect(sum(points([[-100, 1000], [-100, 1120], [-100, 1240]]))).toBe(3);
  });

  it('a notch in 20 small turns (smooth scrolling, a high-resolution wheel) is one point', () => {
    const burst = Array.from({ length: 20 }, (_, i) => [-5, 1000 + i * 15] as [number, number]);
    expect(sum(points(burst))).toBe(1);
    // A notch's pieces summing short of a notch keep the rest for the next.
    const zoom = new WheelZoom();
    expect(sum(points(burst.slice(0, 10), 0, zoom))).toBe(0);
    expect(sum(points(burst.slice(10).map(([d, t]) => [d, t]), 0, zoom))).toBe(1);
  });

  it('lines (deltaMode 1) are 40 px: a turn of 1 or 3 lines is one point', () => {
    expect(points([[-1, 1000]], 1)).toEqual([1]);
    expect(points([[3, 1000]], 1)).toEqual([-1]);
  });

  it('a page (deltaMode 2) is one point', () => {
    expect(points([[-1, 1000]], 2)).toEqual([1]);
    expect(points([[1, 1000]], 2)).toEqual([-1]);
  });

  it('a turn the other way starts over: half a notch up, then half down, is nothing', () => {
    const up = Array.from({ length: 10 }, (_, i) => [-6, 1000 + i * 10] as [number, number]);
    const down = Array.from({ length: 10 }, (_, i) => [6, 1100 + i * 10] as [number, number]);
    expect(sum(points([...up, ...down]))).toBe(0);
    // And a pause starts over too: no remainder from an earlier gesture.
    const zoom = new WheelZoom();
    points(up.slice(0, 9), 0, zoom); // 54 px
    expect(sum(points([[-50, 2000]].map(([d, t]) => [d, t]) as [number, number][], 0, zoom))).toBe(1); // a notch by itself
    expect(sum(points([[-30, 3000], [-30, 3010]], 0, zoom))).toBe(0); // 60 px after a pause: not a notch
  });

  it('a momentum\'s tail cannot run on: at most a point every 50 ms, no more than a notch kept waiting', () => {
    // A free-spinning wheel's notches, every 8 ms for a second: 125 notches, at most 21 points (one per 50 ms).
    const spin = Array.from({ length: 125 }, (_, i) => [-100, 1000 + i * 8] as [number, number]);
    const ps = points(spin);
    expect(sum(ps)).toBeLessThanOrEqual(21);
    expect(sum(ps)).toBeGreaterThan(0);
    // A touchpad's swipe and its dying momentum: the points follow the distance, never more.
    const swipe: [number, number][] = [];
    let t = 1000;
    for (let d = 30; d >= 1; d *= 0.92) swipe.push([-d, (t += 16)]);
    const distance = swipe.reduce((a, [d]) => a - d, 0);
    expect(sum(points(swipe))).toBeLessThanOrEqual(Math.floor(distance / 100));
    // Turns held back by the rate leave at most a notch waiting: one more point after the spin stops, not a run.
    const zoom = new WheelZoom();
    const fast = points(Array.from({ length: 10 }, (_, i) => [-100, 1000 + i] as [number, number]), 0, zoom);
    expect(sum(fast)).toBe(1);
    expect(sum(points([[-5, 1060], [-5, 1070]], 0, zoom))).toBe(1);
    expect(sum(points([[-5, 1120], [-5, 1180]], 0, zoom))).toBe(0);
  });
});

describe('WheelZoom: a notch the rate held back', () => {
  it('is taken once its time has come (waiting, flush), and only while its gesture is on', () => {
    const zoom = new WheelZoom();
    expect(zoom.turn({ deltaY: -100, deltaMode: 0, timeStamp: 1000 }, PANE)).toBe(1);
    expect(zoom.waiting(1000)).toBeNull();
    // A notch 45 ms later: held back, not lost.
    expect(zoom.turn({ deltaY: -100, deltaMode: 0, timeStamp: 1045 }, PANE)).toBe(0);
    expect(zoom.waiting(1045)).toBe(5);
    expect(zoom.flush(1049)).toBe(0);
    expect(zoom.flush(1050)).toBe(1);
    expect(zoom.waiting(1050)).toBeNull();
    // Held, then the gesture ends before the flush: dropped.
    zoom.turn({ deltaY: -100, deltaMode: 0, timeStamp: 1060 }, PANE);
    expect(zoom.flush(1400)).toBe(0);
    expect(zoom.waiting(1400)).toBeNull();
  });
});

describe('WheelLog', () => {
  afterEach(() => vi.useRealTimers());

  it('writes a gesture as one line once it has ended: its turns, deltaY with their times, and its points', () => {
    vi.useFakeTimers();
    const lines: string[] = [];
    const turns = new WheelLog((l) => lines.push(l));
    turns.note({ deltaY: -4.5, deltaMode: 0, timeStamp: 1000 }, 0);
    turns.note({ deltaY: -95.5, deltaMode: 0, timeStamp: 1016 }, 1);
    expect(lines).toEqual([]);
    vi.advanceTimersByTime(300);
    expect(lines).toEqual(['Ctrl+wheel gesture: 2 turn(s), deltaMode 0, deltaY sum -100, 1 point(s); deltaY@ms: -4.5@0 -95.5@16']);
  });
});
