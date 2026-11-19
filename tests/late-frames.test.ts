import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followDrawing, noteWritten, setLateFrames } from '../src/late-frames';

describe('late frames (WSLg without DMA-BUF: a drawing shows once the canvas draws again)', () => {
  let frames: (() => void)[] = [];
  const nextFrame = () => { const run = frames; frames = []; for (const f of run) f(); };
  const term = () => {
    const t = { rows: 24, refresh: vi.fn(() => followDrawing(t)) }; // xterm draws, and tells onRender
    return t;
  };
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => { frames.push(f); return frames.length; });
    setLateFrames(true);
  });
  afterEach(() => {
    setLateFrames(false);
    vi.unstubAllGlobals();
  });

  it('follows each drawing with one more, of one row, and that one with nothing: no loop', () => {
    const t = term();
    followDrawing(t);
    nextFrame();
    expect(t.refresh).toHaveBeenCalledTimes(1);
    expect(t.refresh).toHaveBeenCalledWith(0, 0);
    nextFrame();
    nextFrame();
    expect(t.refresh).toHaveBeenCalledTimes(1);
    expect(frames).toEqual([]); // nothing drawn while nothing changes
  });

  it('follows a follow-up that drew new output with it (the last key typed is not left behind)', () => {
    const t = { rows: 24, refresh: vi.fn() };
    followDrawing(t);
    nextFrame(); // the follow-up is asked for
    noteWritten(t); // output came meanwhile, drawn in the same frame
    followDrawing(t);
    nextFrame();
    expect(t.refresh).toHaveBeenCalledTimes(2);
  });

  it('asks for one follow-up however many drawings come in a frame, and none when off', () => {
    const t = term();
    followDrawing(t);
    followDrawing(t);
    followDrawing(t);
    expect(frames).toHaveLength(1);
    nextFrame();
    nextFrame();
    setLateFrames(false);
    const u = term();
    followDrawing(u);
    expect(frames).toEqual([]);
  });

  it('forgets a follow-up that drew nothing (a hidden tab), so the drawing when it is shown again is followed (F5)', () => {
    const t = { rows: 24, refresh: vi.fn() }; // paused: refresh draws nothing, no onRender
    followDrawing(t);
    nextFrame(); // the follow-up asked for, and not drawn
    nextFrame(); // forgotten
    followDrawing(t); // shown again: xterm draws it all
    nextFrame();
    expect(t.refresh).toHaveBeenCalledTimes(2);
  });
});
