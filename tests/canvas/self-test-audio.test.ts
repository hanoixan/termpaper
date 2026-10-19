import { describe, expect, it, vi } from 'vitest';

/** The webview's mute, as set_window_muted keeps it. */
let muted = false;
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string, args?: { muted?: boolean }) => {
    if (cmd === 'set_window_muted') muted = !!args?.muted;
    return { muted, playingAudio: false };
  }),
}));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ getCurrentWebviewWindow: () => ({ label: 'main' }) }));

const rect = { left: 0, top: 0, right: 200, bottom: 100 };
const page = { area: () => rect, viewport: () => rect, arm: () => {}, disarm: () => {} };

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
});
