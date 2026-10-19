import { beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import { AudioPage, AudioPages } from '../../src/audio/pages';

function setup() {
  const frames: (() => void)[] = [];
  let now = 0;
  const pages = new AudioPages({ now: () => now, raf: (fn) => frames.push(fn), caf: () => {} });
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const source = frame.contentWindow!;
  let area = { left: 100, top: 50, right: 300, bottom: 150 };
  let viewport = { left: 0, top: 0, right: 800, bottom: 600 };
  const page: AudioPage = {
    area: vi.fn(() => area),
    viewport: vi.fn(() => viewport),
    arm: vi.fn(),
    disarm: vi.fn(),
  };
  let alive = true;
  pages.addResolver((s) => (alive && s === source ? page : undefined));
  const audio = (state: string, from: Window = source) =>
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_audio', data: { state } }, source: from }));
  /** One animation frame, `ms` after the last (by default the 100 ms between recomputes). */
  const step = (ms = 100) => {
    now += ms;
    frames.splice(0).forEach((f) => f());
  };
  return {
    pages, page, source, audio, step,
    setArea: (a: typeof area) => { area = a; },
    setViewport: (v: typeof viewport) => { viewport = v; },
    setNow: (t: number) => { now = t; },
    kill: () => { alive = false; },
  };
}

describe('AudioPages (spec 4.4)', () => {
  beforeEach(() => { document.body.innerHTML = ''; });

  it('shows an icon at the right edge of the page\'s visible area, at its middle, and arms the page under it', () => {
    const t = setup();
    t.audio('blocked');
    t.step();
    const icon = t.pages.iconOf(t.source)!;
    expect([icon.style.display, icon.style.left, icon.style.top]).toEqual(['block', '274px', '88px']);
    expect(t.page.arm).toHaveBeenCalledWith({ left: 274, top: 88, right: 298, bottom: 112 });
  });

  it('follows the area as it scrolls, and hides and disarms when none of it is visible', () => {
    const t = setup();
    t.audio('blocked');
    t.step();
    t.setArea({ left: 100, top: -50, right: 300, bottom: 50 });
    t.step();
    expect(t.pages.iconOf(t.source)!.style.top).toBe('13px');
    expect(t.page.arm).toHaveBeenLastCalledWith({ left: 274, top: 13, right: 298, bottom: 37 });
    t.setArea({ left: 100, top: -150, right: 300, bottom: -50 });
    t.step();
    expect(t.pages.iconOf(t.source)!.style.display).toBe('none');
    expect(t.page.disarm).toHaveBeenCalled();
  });

  it('fades to half after 5 seconds, and is opaque again on each blocked attempt', () => {
    const t = setup();
    t.audio('blocked');
    t.step();
    expect(t.pages.iconOf(t.source)!.style.opacity).toBe('1');
    t.setNow(5000);
    t.step();
    expect(t.pages.iconOf(t.source)!.style.opacity).toBe('0.5');
    t.audio('blocked');
    t.step();
    expect(t.pages.iconOf(t.source)!.style.opacity).toBe('1');
  });

  it.each(['unlocked', 'playing'])('hides and disarms when the page reports %s', (state) => {
    const t = setup();
    t.audio('blocked');
    t.step();
    t.audio(state);
    expect(t.pages.iconOf(t.source)).toBeNull();
    expect(t.page.disarm).toHaveBeenCalled();
    expect(document.querySelector('.termpaper-speaker')).toBeNull();
  });

  it('shows no icon while the window is muted, and shows it again when unmuted', () => {
    const t = setup();
    t.audio('blocked');
    t.step();
    t.pages.setMuted(true);
    expect(t.pages.iconOf(t.source)!.style.display).toBe('none');
    expect(t.page.disarm).toHaveBeenCalled();
    t.pages.setMuted(false);
    expect(t.pages.iconOf(t.source)!.style.display).toBe('block');
  });

  it('drops the icon of a page that has gone (its canvas froze)', () => {
    const t = setup();
    t.audio('blocked');
    t.step();
    t.kill();
    t.step();
    expect(t.pages.iconOf(t.source)).toBeNull();
  });

  it('recomputes icons at most every 100 ms, and at once on a new blocked attempt', () => {
    const t = setup();
    const measured = () => (t.page.area as Mock).mock.calls.length;
    t.audio('blocked');
    t.step(16);
    expect(measured()).toBe(1);
    for (let i = 0; i < 6; i++) t.step(16);
    expect(measured()).toBe(1);
    t.step(16);
    expect(measured()).toBe(2);
    t.audio('blocked');
    t.step(16);
    expect(measured()).toBe(3);
  });

  it('does not measure a page whose pane shows nothing (a hidden tab or pane)', () => {
    const t = setup();
    t.setViewport({ left: 0, top: 0, right: 0, bottom: 0 });
    t.audio('blocked');
    t.step();
    t.step();
    expect(t.page.area).not.toHaveBeenCalled();
    expect(t.pages.iconOf(t.source)!.style.display).toBe('none');
    expect(t.page.arm).not.toHaveBeenCalled();
  });

  it('ignores pages no pane knows', () => {
    const t = setup();
    const stranger = document.createElement('iframe');
    document.body.appendChild(stranger);
    t.audio('blocked', stranger.contentWindow!);
    t.step();
    expect(t.pages.iconOf(stranger.contentWindow!)).toBeNull();
  });
});
