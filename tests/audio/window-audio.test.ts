// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { AudioState, WindowAudio } from '../../src/audio/window-audio';

/** A webview whose mute starts as `webviewMuted`, and a session store that outlives reloads. */
function fake(webviewMuted: boolean, stored: Record<string, string> = {}) {
  let muted = webviewMuted;
  const calls: [string, unknown][] = [];
  let emit: ((e: { payload: AudioState }) => void) | null = null;
  const call = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    calls.push([cmd, args]);
    if (cmd === 'set_window_muted') muted = Boolean(args!.muted);
    return { muted, playingAudio: false };
  });
  const on = vi.fn(async (_event: string, handler: (e: { payload: AudioState }) => void, _options?: unknown) => {
    emit = handler;
    return () => {};
  });
  const session = { getItem: (k: string) => stored[k] ?? null, setItem: (k: string, v: string) => { stored[k] = v; } };
  const audio = new WindowAudio(call as never, on as never, session, () => 'termpaper-1');
  return { audio, calls, emit: (s: AudioState) => emit!({ payload: s }), on };
}

describe('WindowAudio (spec 4.4)', () => {
  it('a new window starts muted when the setting is on, and unmuted when it is off', async () => {
    const on = fake(false);
    await on.audio.start(true);
    expect(on.audio.state.muted).toBe(true);
    expect(on.calls).toContainEqual(['set_window_muted', { muted: true }]);
    const off = fake(true);
    await off.audio.start(false);
    expect(off.audio.state.muted).toBe(false);
  });

  it('a reloaded window keeps its webview\'s mute, read back at start', async () => {
    const stored: Record<string, string> = {};
    await fake(false, stored).audio.start(true);
    const reloaded = fake(false, stored);
    await reloaded.audio.start(true);
    expect(reloaded.audio.state.muted).toBe(false);
    expect(reloaded.calls.map((c) => c[0])).toEqual(['watch_window_audio']);
  });

  it('is not ready until start settles, so nothing reads the state it starts with', async () => {
    const f = fake(true);
    expect(f.audio.ready).toBe(false);
    const started = f.audio.start(false);
    expect(f.audio.ready).toBe(false);
    await started;
    expect(f.audio.ready).toBe(true);
  });

  it('mutes and unmutes the window, telling listeners; the window-audio event updates the state', async () => {
    const f = fake(false);
    await f.audio.start(false);
    expect(f.on).toHaveBeenCalledWith('window-audio', expect.any(Function), { target: { kind: 'WebviewWindow', label: 'termpaper-1' } });
    const heard: AudioState[] = [];
    f.audio.onChange((s) => heard.push(s));
    await f.audio.setMuted(true);
    f.emit({ muted: true, playingAudio: true });
    expect(heard).toEqual([{ muted: true, playingAudio: false }, { muted: true, playingAudio: true }]);
    expect(f.audio.state).toEqual({ muted: true, playingAudio: true });
  });
});
