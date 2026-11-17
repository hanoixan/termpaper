// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// examples/pages/player.html's script, run against stubs: the termpaper api (it records what the page
// sends; the blob comes when the test gives it), a video element whose state the test sets, a canvas
// that notes each frame drawn, and fake timers for the page's four reports a second.
const html = readFileSync(resolve(__dirname, '../../examples/pages/player.html'), 'utf8');
const script = html.slice(html.indexOf('<script>') + '<script>'.length, html.lastIndexOf('</script>'));

class FakeVideo extends EventTarget {
  playsInline = false;
  loop = false;
  preload = '';
  src = '';
  muted = false;
  volume = 1;
  paused = true;
  duration = NaN;
  readyState = 0;
  seeking = false;
  videoWidth = 0;
  videoHeight = 0;
  error: { code: number } | null = null;
  plays = 0;
  allowSound = false;  // until a user activation, play() with sound is refused (the autoplay policy)
  private time = 0;
  get currentTime() { return this.time; }
  set currentTime(t: number) { this.time = t; this.seeking = true; }  // until the test says seeked
  play() {
    this.plays++;
    if (!this.muted && !this.allowSound) {
      return Promise.reject(Object.assign(new Error('refused'), { name: 'NotAllowedError' }));
    }
    this.paused = false;
    return Promise.resolve();
  }
  pause() { this.paused = true; }
}

function load(config: { probe: boolean; loop: boolean }) {
  const video = new FakeVideo();
  const sent: [string, any][] = [];
  const handlers: Record<string, (data?: any) => void> = {};
  const draws: { t: number; seeking: boolean }[] = [];
  const frames: ((t: number) => void)[] = [];
  const activation = { hasBeenActive: false };
  let giveBlob: (blob: Blob) => void = () => {};
  const canvas = {
    width: 609, height: 340,
    getContext: () => ({
      fillStyle: '', fillRect() {},
      drawImage: (v: FakeVideo) => draws.push({ t: v.currentTime, seeking: v.seeking }),
    }),
  };
  const termpaper = {
    on: (name: string, fn: (data?: any) => void) => { handlers[name] = fn; },
    send: (name: string, data: any) => sent.push([name, JSON.parse(JSON.stringify(data))]),
    blob: () => new Promise<Blob>((resolve) => { giveBlob = resolve; }),
    onPointer: () => () => {},  // first focus (RFC 7.4): the page claims presses, which its listener hears
    canvas: Promise.resolve(canvas),
  };
  const win = Object.assign(new EventTarget(), { CONFIG: config });
  const run = new Function('window', 'document', 'termpaper', 'navigator', 'requestAnimationFrame', 'URL', script);
  run(win, { createElement: () => video }, termpaper, { userActivation: activation },
    (cb: (t: number) => void) => frames.push(cb), { createObjectURL: () => 'blob:video' });
  return {
    video, sent, handlers, draws, activation,
    times: () => sent.filter(([name]) => name === 'time').map(([, data]) => data),
    last: () => sent.filter(([name]) => name === 'time').map(([, data]) => data).pop(),
    blob: async () => { giveBlob(new Blob(['x'])); await vi.advanceTimersByTimeAsync(0); },
    frame: () => frames.splice(0).forEach((cb) => cb(0)),
    loaded: (duration: number) => {
      Object.assign(video, { readyState: 2, duration, videoWidth: 640, videoHeight: 360 });
      video.dispatchEvent(new Event('loadedmetadata'));
    },
    seeked: () => { video.seeking = false; video.dispatchEvent(new Event('seeked')); },
  };
}

describe('the player page (examples/pages/player.html)', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('holds a restore that comes before the video, reports nothing meanwhile, and applies it once loaded', async () => {
    const p = load({ probe: false, loop: false });
    p.handlers.restore({ t: 42.5, paused: true, volume: 0.8, muted: true });
    await p.blob();
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.times()).toEqual([]);  // a 0:00 now would be taken for where it was
    p.loaded(100);
    await vi.advanceTimersByTimeAsync(0);
    expect([p.video.currentTime, p.video.volume, p.video.muted, p.video.paused]).toEqual([42.5, 0.8, true, true]);
    expect(p.times()).toEqual([{ t: 42.5, d: 100, paused: true, volume: 0.8, muted: true, blocked: false }]);
    expect(p.video.plays).toBe(0);  // a paused restore never plays
    await vi.advanceTimersByTimeAsync(250);
    expect(p.times()).toHaveLength(2);  // and the reports go on
  });

  it('a restore after the video has loaded applies at once', async () => {
    const p = load({ probe: false, loop: false });
    p.video.allowSound = true;
    await p.blob();
    p.loaded(100);
    p.handlers.restore({ t: 7, paused: true, volume: 2, muted: false });
    expect([p.video.currentTime, p.video.volume, p.video.paused]).toEqual([7, 1, true]);
  });

  it('clamps a seek to 0 before the duration is known, and to the end after', async () => {
    const p = load({ probe: false, loop: false });
    p.video.allowSound = true;
    await p.blob();
    p.handlers.seek({ by: 5 });
    expect(p.video.currentTime).toBe(0);
    p.loaded(12.5);
    p.video.currentTime = 10;
    p.handlers.seek({ by: 5 });
    expect(p.video.currentTime).toBe(12.5);
    p.handlers.seek({ by: -20 });
    expect(p.video.currentTime).toBe(0);
    p.handlers.seek({ by: 'x' });
    expect(p.video.currentTime).toBe(0);
  });

  it('draws a paused seek at the frame it seeked to, never the old frame', async () => {
    const p = load({ probe: false, loop: false });
    p.video.allowSound = true;
    await p.blob();
    p.loaded(12.5);
    p.video.currentTime = 5;
    p.seeked();
    p.frame();
    p.video.pause();
    p.handlers.seek({ by: 5 });
    p.frame();  // still seeking: the decoded frame is the old one
    p.frame();
    p.seeked();
    p.frame();
    p.frame();  // paused: not drawn again
    expect(p.draws).toEqual([{ t: 5, seeking: false }, { t: 10, seeking: false }]);
  });

  it('plays muted while sound is blocked, and with sound once the page has had a user activation', async () => {
    const p = load({ probe: false, loop: false });
    await p.blob();
    expect([p.video.muted, p.video.paused]).toEqual([true, false]);
    expect(p.last()).toMatchObject({ muted: false, blocked: true });
    await vi.advanceTimersByTimeAsync(250);
    expect(p.last()).toMatchObject({ blocked: true });
    p.activation.hasBeenActive = true;  // the user clicked the speaker icon
    await vi.advanceTimersByTimeAsync(250);
    expect(p.video.muted).toBe(false);
    expect(p.last()).toMatchObject({ muted: false, blocked: false });
  });

  it('keeps the m key mute once sound is unblocked', async () => {
    const p = load({ probe: false, loop: false });
    await p.blob();
    p.handlers.mute();
    p.activation.hasBeenActive = true;
    await vi.advanceTimersByTimeAsync(250);
    expect(p.video.muted).toBe(true);
    expect(p.last()).toMatchObject({ muted: true, blocked: false });
  });

  it('as a probe reports only the size and length, and never plays', async () => {
    const p = load({ probe: true, loop: false });
    await p.blob();
    p.loaded(Infinity);
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.sent).toEqual([['size', { width: 640, height: 360, duration: 0 }]]);
    expect(p.video.plays).toBe(0);
  });
});
