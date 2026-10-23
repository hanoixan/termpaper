import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logLine } from '../fixtures/console';

/** The webview's mute, as set_window_muted keeps it. */
let muted = false;
/** The webview fails these calls from now on. */
const failing = new Set<string>();
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: { muted?: boolean }) => {
    if (failing.has(cmd)) throw new Error(`${cmd} failed`);
    if (cmd === 'set_window_muted') muted = !!args?.muted;
    return { muted, playingAudio: false };
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: () => ({ label: 'main' }) }));

/** A test pane in which the sound page never appears; muting fails once the scene has opened it. */
const pane = {
  send: vi.fn(async () => { failing.add('set_window_muted'); }),
  feed: vi.fn(async () => {}),
  settle: vi.fn(async () => {}),
  canvas: { handler: { host: { liveRecords: () => [] } } },
  terminal: { element: Object.assign(document.createElement('div'), { innerHTML: '<div class="xterm-screen"></div>' }) },
  dispose: vi.fn(),
};
vi.mock('../../src/canvas/self-test/pane', () => ({ KEY: 'AbCdEf', makeTestPane: vi.fn(async () => pane) }));

const rect = { left: 0, top: 0, right: 200, bottom: 100 };
const page = { area: () => rect, viewport: () => rect, arm: () => {}, disarm: () => {} };

beforeEach(() => {
  vi.resetModules(); // a fresh window audio, started or not, per test
  // The scenes' trusted clicks go only to a page that reports focus (src/harness/input.ts).
  vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  failing.clear();
  muted = false;
});

describe('the sound scenes\' audio', () => {
  it('is the app\'s wiring: no icon while the window is muted, one once it is unmuted', async () => {
    const { sceneAudio } = await import('../../src/canvas/self-test/audio');
    const scene = await sceneAudio();
    try {
      expect(scene.audio.ready).toBe(true);
      expect(scene.audio.state.muted).toBe(true); // the scenes start muted
      const frame = document.createElement('iframe');
      document.body.appendChild(frame);
      const source = frame.contentWindow!;
      scene.pages.addResolver((s) => (s === source ? page : undefined));
      window.dispatchEvent(new MessageEvent('message', {
        data: { type: 'termpaper', name: '_audio', data: { state: 'blocked' } }, source,
      }));
      scene.pages.update();
      expect(scene.pages.iconOf(source)?.style.display).not.toBe('block');
      await scene.audio.setMuted(false);
      expect(scene.pages.iconOf(source)?.style.display).toBe('block');
      frame.remove();
    } finally {
      scene.dispose();
    }
  });

  it('starts the window\'s audio again after a start that failed', async () => {
    const { sceneAudio } = await import('../../src/canvas/self-test/audio');
    failing.add('watch_window_audio');
    await expect(sceneAudio()).rejects.toThrow(/watch_window_audio failed/);
    failing.clear();
    const scene = await sceneAudio();
    expect(scene.audio.ready).toBe(true);
    scene.dispose();
  });

  it('reports a scene\'s own error, not a failure to mute again after it', async () => {
    const { audioBlocked } = await import('../../src/canvas/self-test/audio');
    const { log } = await import('../../src/log');
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    try {
      await expect(audioBlocked()).rejects.toThrow(/no live canvas/);
      expect(warn.mock.calls.map((c) => logLine(...c))).toContainEqual(expect.stringContaining('set_window_muted failed'));
    } finally {
      warn.mockRestore();
    }
  });
});
