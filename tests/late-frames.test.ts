import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { followDrawing, noteWritten, onEveryDrawing, setLateFrames } from '../src/late-frames';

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

  it('follows a follow-up merged with another redraw (the focus\'s): its drawing covered more than row 0', () => {
    const t = { rows: 24, refresh: vi.fn() };
    followDrawing(t, { start: 3, end: 3 });
    nextFrame(); // the follow-up is asked for (row 0)
    // The click's focus asks for the whole viewport before the follow-up draws: xterm draws both at once.
    followDrawing(t, { start: 0, end: 23 });
    nextFrame();
    expect(t.refresh).toHaveBeenCalledTimes(2);
    // The follow-up of row 0 alone is still followed by nothing.
    followDrawing(t, { start: 0, end: 0 });
    nextFrame();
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

describe('every drawing followed: the focus\'s too (one click shows the focused cursor under WSLg)', () => {
  let frames: FrameRequestCallback[] = [];
  const nextFrame = () => { const run = frames; frames = []; for (const f of run) f(performance.now()); };
  beforeEach(() => {
    frames = [];
    vi.stubGlobal('requestAnimationFrame', (f: FrameRequestCallback) => { frames.push(f); return frames.length; });
    vi.stubGlobal('cancelAnimationFrame', () => {});
    if (!window.matchMedia) {
      Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
    }
    setLateFrames(true);
  });
  afterEach(() => {
    setLateFrames(false);
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it('listens to the render service, which tells the drawings its renderer asks for itself', () => {
    const service = vi.fn(() => ({ dispose() {} }));
    const pub = vi.fn(() => ({ dispose() {} }));
    onEveryDrawing({ onRender: pub, _core: { _renderService: { onRender: service } } } as never, () => {});
    expect(service).toHaveBeenCalledTimes(1);
    expect(pub).not.toHaveBeenCalled();
    // A terminal not yet opened, or not xterm's: the public event.
    onEveryDrawing({ onRender: pub }, () => {});
    expect(pub).toHaveBeenCalledTimes(1);
  });

  it('follows a drawing of the focus (redraw only), which xterm\'s public onRender does not tell', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const term = new Terminal({ rows: 5, cols: 20 });
    term.open(host);
    nextFrame();
    nextFrame();
    const refresh = vi.spyOn(term, 'refresh');
    const pub = vi.fn();
    term.onRender(pub);
    onEveryDrawing(term, () => followDrawing(term));
    // As the WebGL renderer's handleFocus asks: the viewport drawn again, redraw only.
    const service = (term as unknown as { _core: { _renderService: { refreshRows(start: number, end: number, redrawOnly: boolean): void } } })._core._renderService;
    service.refreshRows(0, term.rows - 1, true);
    nextFrame(); // the focus drawn
    expect(pub).not.toHaveBeenCalled(); // upstream's onRender: no follow-up was asked for
    nextFrame(); // the follow-up asked for
    expect(refresh).toHaveBeenCalledWith(0, 0);
    term.dispose();
  });
});
