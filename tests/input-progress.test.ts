import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown, _opts?: unknown): Promise<unknown> => 5);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown, opts?: unknown) => invoke(cmd, args, opts) }));

import { InputProgress, PROGRESS_AFTER_MS, PROGRESS_POLL_MS, sendInput } from '../src/input-progress';
import type { Progress } from '../src/input-progress';

/** A session whose input drains as the test says. */
function backend() {
  const state: Progress = { accepted: 0, done: 0 };
  const cancel = vi.fn(async () => {
    const dropped = state.accepted - state.done;
    state.done = state.accepted;
    return dropped;
  });
  return { state, cancel, progress: vi.fn(async () => ({ ...state })) };
}

function esc(): KeyboardEvent {
  return new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
}

describe('pane input', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockClear();
  });
  afterEach(() => vi.useRealTimers());

  it('is sent as raw bytes, the session in a header', async () => {
    const data = new TextEncoder().encode('ls\r');
    expect(await sendInput('s1', data)).toBe(5);
    expect(invoke).toHaveBeenCalledWith('write_to_pty', data, { headers: { 'session-id': 's1' } });
    expect(ArrayBuffer.isView(invoke.mock.calls[0][1])).toBe(true);
  });

  it('shows nothing when the input drains within a second', async () => {
    const container = document.createElement('div');
    const b = backend();
    const input = new InputProgress(container, b);
    b.state.accepted = 1000;
    input.wrote(1000, 1000);
    b.state.done = 1000;
    await vi.advanceTimersByTimeAsync(PROGRESS_AFTER_MS + 10);
    expect(input.visible).toBe(false);
    expect(container.querySelector('.input-progress')).toBeNull();
    expect(b.progress).toHaveBeenCalledTimes(1);
    // And reads nothing more until the next write.
    await vi.advanceTimersByTimeAsync(5000);
    expect(b.progress).toHaveBeenCalledTimes(1);
  });

  it('shows how far a paste has got while it drains past a second, then goes', async () => {
    const container = document.createElement('div');
    const b = backend();
    const input = new InputProgress(container, b);
    b.state.accepted = 10;
    input.wrote(10, 10); // typed before
    b.state.done = 10;
    const MB = 1024 * 1024;
    b.state.accepted = 10 + 8 * MB;
    input.wrote(10 + 8 * MB, 8 * MB);
    b.state.done = 10 + 2 * MB;
    await vi.advanceTimersByTimeAsync(PROGRESS_AFTER_MS - 50);
    expect(input.visible).toBe(false);
    await vi.advanceTimersByTimeAsync(60);
    expect(input.visible).toBe(true);
    expect(container.querySelector('.input-progress')!.textContent).toContain('2.0 MB of 8.0 MB');
    b.state.done = 10 + 6 * MB;
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    expect(container.querySelector('.input-progress')!.textContent).toContain('6.0 MB of 8.0 MB');
    b.state.done = b.state.accepted;
    await vi.advanceTimersByTimeAsync(PROGRESS_POLL_MS);
    expect(input.visible).toBe(false);
    expect(container.querySelector('.input-progress')).toBeNull();
  });

  it('Esc while it shows drops the rest, and reaches nothing else', async () => {
    const container = document.createElement('div');
    const b = backend();
    const input = new InputProgress(container, b);
    b.state.accepted = 1 << 20;
    input.wrote(1 << 20, 1 << 20);
    await vi.advanceTimersByTimeAsync(PROGRESS_AFTER_MS + 10);
    expect(input.visible).toBe(true);
    const e = esc();
    expect(input.handleKey(e)).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect(b.cancel).toHaveBeenCalledTimes(1);
    expect(input.visible).toBe(false);
    // Without the strip, Esc is the program's.
    expect(input.handleKey(esc())).toBe(false);
    expect(b.cancel).toHaveBeenCalledTimes(1);
  });

  it('goes when its session has', async () => {
    const container = document.createElement('div');
    const b = backend();
    b.progress.mockRejectedValue('Session not found');
    const input = new InputProgress(container, b);
    input.wrote(100, 100);
    await vi.advanceTimersByTimeAsync(PROGRESS_AFTER_MS + 10);
    expect(input.visible).toBe(false);
  });
});
