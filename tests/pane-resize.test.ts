// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { log } from '../src/log';

const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));

import { paneResizer, RESIZE_DEBOUNCE_MS } from '../src/pane-resize';
import { forgetExited, markExited } from '../src/process-exit';

describe('a pane resizing', () => {
  let cols = 80;
  const size = () => ({ rows: 24, cols, pixelWidth: 70000, pixelHeight: 400 });
  const resizes = () => invoke.mock.calls.filter(([cmd]) => cmd === 'resize_pty').map(([, a]) => a!);

  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockReset();
    invoke.mockResolvedValue(null);
    cols = 80;
  });
  afterEach(() => vi.useRealTimers());

  it('sends only the last size of a burst, once it has held for a moment', () => {
    const r = paneResizer('s1', size);
    for (let i = 0; i < 20; i++) {
      cols = 80 + i;
      r.request();
      vi.advanceTimersByTime(RESIZE_DEBOUNCE_MS - 10);
    }
    expect(resizes()).toEqual([]);
    vi.advanceTimersByTime(10);
    expect(resizes()).toEqual([{ sessionId: 's1', seq: 1, rows: 24, cols: 99, pixelWidth: 65535, pixelHeight: 400 }]);
  });

  it('sends a change of both width and height as two: the width first, at the old height, then the height', () => {
    let rows = 24;
    const r = paneResizer('s1', () => ({ rows, cols, pixelWidth: 800, pixelHeight: 400 }));
    r.now();
    cols = 45;
    rows = 15;
    r.request();
    vi.advanceTimersByTime(RESIZE_DEBOUNCE_MS);
    expect(resizes().map((a) => [a.seq, a.cols, a.rows])).toEqual([[1, 80, 24], [2, 45, 24], [3, 45, 15]]);
    // One dimension: one resize.
    cols = 50;
    r.request();
    vi.advanceTimersByTime(RESIZE_DEBOUNCE_MS);
    expect(resizes().map((a) => [a.cols, a.rows]).slice(3)).toEqual([[50, 15]]);
  });

  it('sends the first size at once, each with a higher count', () => {
    const r = paneResizer('s1', size);
    r.now();
    cols = 100;
    r.request();
    vi.advanceTimersByTime(RESIZE_DEBOUNCE_MS);
    expect(resizes().map((a) => [a.seq, a.cols])).toEqual([[1, 80], [2, 100]]);
  });

  it('says when the size asked for has reached the pty: after the burst is sent and each resize answered', async () => {
    let rows = 24;
    const answers: (() => void)[] = [];
    invoke.mockImplementation(() => new Promise((done) => answers.push(() => done(null))));
    const r = paneResizer('s1', () => ({ rows, cols, pixelWidth: 800, pixelHeight: 400 }));
    let reached = false;
    await r.settled();
    r.now();
    answers.splice(0).forEach((a) => a());
    cols = 45;
    rows = 15;
    r.request();
    void r.settled().then(() => { reached = true; });
    r.request();
    await vi.advanceTimersByTimeAsync(RESIZE_DEBOUNCE_MS);
    expect(resizes()).toHaveLength(3);
    expect(reached).toBe(false);
    answers.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reached).toBe(false);
    answers.shift()!();
    await vi.advanceTimersByTimeAsync(0);
    expect(reached).toBe(true);
  });

  it('settles a failed resize, an exited pane\'s and a disposed one\'s', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    invoke.mockRejectedValue('Session not found: s1');
    const failing = paneResizer('s1', size);
    failing.request();
    const failed = failing.settled();
    await vi.advanceTimersByTimeAsync(RESIZE_DEBOUNCE_MS);
    await expect(failed).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith('resize', 'resize_pty failed:', 'Session not found: s1');
    markExited('s4');
    const exited = paneResizer('s4', size);
    exited.request();
    const gone = exited.settled();
    await vi.advanceTimersByTimeAsync(RESIZE_DEBOUNCE_MS);
    await expect(gone).resolves.toBeUndefined();
    forgetExited('s4');
    const disposed = paneResizer('s5', size);
    disposed.request();
    const closed = disposed.settled();
    disposed.dispose();
    await expect(closed).resolves.toBeUndefined();
    vi.mocked(log.warn).mockRestore();
  });

  it('logs a failure rather than leaving it unhandled', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    invoke.mockRejectedValue('Session not found: s1');
    const r = paneResizer('s1', size);
    r.now();
    await vi.runAllTimersAsync();
    expect(warn).toHaveBeenCalledWith('resize', 'resize_pty failed:', 'Session not found: s1');
    warn.mockRestore();
  });

  it('sends nothing for an exited pane, or after it is gone', () => {
    markExited('s2');
    paneResizer('s2', size).now();
    forgetExited('s2');
    const r = paneResizer('s3', size);
    r.request();
    r.dispose();
    vi.advanceTimersByTime(1000);
    expect(resizes()).toEqual([]);
  });
});
