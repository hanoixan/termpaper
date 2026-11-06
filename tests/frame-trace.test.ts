import { afterEach, describe, expect, it, vi } from 'vitest';
import { startFrameTrace, timed } from '../src/frame-trace';

describe('the frame-timing log', () => {
  const original = window.requestAnimationFrame;
  let stop: (() => void) | null = null;
  afterEach(() => {
    stop?.();
    stop = null;
    window.requestAnimationFrame = original;
    vi.useRealTimers();
  });

  it('writes a line for a second with frames, with the gap between them and the time in each part, and none for a quiet one', () => {
    vi.useFakeTimers();
    const queued: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb) => { queued.push(cb); return queued.length; };
    const lines: string[] = [];
    stop = startFrameTrace({ terminals: () => [], renderers: () => ['webgl', 'mini split webgl'], backgroundImage: () => true, miniSplitOff: () => true }, (line) => lines.push(line));
    const frame = (time: number) => {
      const run = queued.splice(0);
      for (const cb of run) cb(time);
    };
    requestAnimationFrame(() => timed('scrollBar', () => {}));
    requestAnimationFrame(() => {});
    frame(100);
    requestAnimationFrame(() => {});
    frame(140);
    vi.advanceTimersByTime(1000);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^2 frames, longest [\d.]+ ms, longest gap 40\.0 ms; rendering after a frame up to [\d.]+ ms; main thread held up to [\d.]+ ms; scroll bar [\d.]+ ms\/1, mini split sync 0\.0 ms\/0, mini split open 0\.0 ms\/0, mini split fill 0\.0 ms\/0, mini split place 0\.0 ms\/0, mini split wheel 0\.0 ms\/0, mini split close 0\.0 ms\/0, xterm render 0\.0 ms\/0, xterm parse 0\.0 ms\/0, xterm wheel 0\.0 ms\/0, WebGL context made 0\.0 ms\/0, atlas made again 0\.0 ms\/0, glyphs drawn 0\.0 ms\/0, capture 0\.0 ms\/0; 0 contexts lost; 0 wheel, 0 scroll events; renderers: webgl, mini split webgl; background image set; window (?:focused|not focused); mini split off \(TERMPAPER_NO_MINI_SPLIT\)$/);
    vi.advanceTimersByTime(1000);
    expect(lines).toHaveLength(1);
  });

  it('times the renders, wheel handling and atlas work of xterm, found on each terminal once a second', () => {
    vi.useFakeTimers();
    const queued: FrameRequestCallback[] = [];
    window.requestAnimationFrame = (cb) => { queued.push(cb); return queued.length; };
    const calls: string[] = [];
    const atlas = { _drawToCache: () => calls.push('glyph') };
    const core = {
      _writeBuffer: { _innerWrite: () => calls.push('parse') },
      _renderService: { _renderRows: () => calls.push('rows'), _renderer: { value: { _refreshCharAtlas: () => calls.push('atlas'), _charAtlas: atlas } } },
      viewport: { handleWheel: () => calls.push('wheel') },
    };
    const lines: string[] = [];
    stop = startFrameTrace({ terminals: () => [{ _core: core } as never], renderers: () => [], backgroundImage: () => false, miniSplitOff: () => false }, (line) => lines.push(line));
    vi.advanceTimersByTime(1000);
    core._renderService._renderRows();
    core._renderService._renderRows();
    core.viewport.handleWheel();
    core._writeBuffer._innerWrite();
    core._renderService._renderer.value._refreshCharAtlas();
    atlas._drawToCache();
    requestAnimationFrame(() => {});
    queued.splice(0).forEach((cb) => cb(10));
    vi.advanceTimersByTime(1000);
    expect(calls).toEqual(['rows', 'rows', 'wheel', 'parse', 'atlas', 'glyph']);
    expect(lines[0]).toMatch(/xterm render [\d.]+ ms\/2, xterm parse [\d.]+ ms\/1, xterm wheel [\d.]+ ms\/1, WebGL context made 0\.0 ms\/0, atlas made again [\d.]+ ms\/1, glyphs drawn [\d.]+ ms\/1/);
  });

  it('writes a hold of a second or more at once, with what ran before it', () => {
    // Timers faked, and the clock moved by hand: the 100 ms probe then runs 1.5 s late.
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    window.requestAnimationFrame = () => 0;
    const lines: string[] = [];
    stop = startFrameTrace({ terminals: () => [], renderers: () => [], backgroundImage: () => false, miniSplitOff: () => false }, (line) => lines.push(line));
    timed('miniOpen', () => {});
    now = 1600;
    vi.advanceTimersByTime(100);
    expect(lines).toEqual([expect.stringMatching(/^main thread held 1500 ms, until 1600; before it: miniOpen\+@0 miniOpen-0@0$/)]);
    vi.restoreAllMocks();
  });

  it('counts no hold while the window is hidden (its timers are throttled)', () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    let now = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    window.requestAnimationFrame = () => 0;
    const lines: string[] = [];
    stop = startFrameTrace({ terminals: () => [], renderers: () => [], backgroundImage: () => false, miniSplitOff: () => false }, (line) => lines.push(line));
    now = 1600;
    vi.advanceTimersByTime(100);
    vi.advanceTimersByTime(1000);
    expect(lines).toEqual([]);
    vi.restoreAllMocks();
  });

  it('counts nothing while off', () => {
    expect(timed('render', () => 7)).toBe(7);
  });
});
