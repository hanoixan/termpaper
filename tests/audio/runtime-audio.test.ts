import { afterEach, describe, expect, it } from 'vitest';
import { canvasDocument } from '../../src/canvas/page';
import { AUDIO_RUNTIME, TERMPAPER_RUNTIME } from '../../src/protocol/page-runtime';
import { flush, runtimeFrame, RuntimeFrame } from '../canvas/runtime-frame';

const refusePlay = (win: any) => {
  win.HTMLMediaElement.prototype.play = function () {
    return Promise.reject(new win.DOMException('no', 'NotAllowedError'));
  };
};
const allowPlay = (win: any) => {
  win.HTMLMediaElement.prototype.play = function () { return Promise.resolve(); };
};
const suspendedAudio = (win: any) => {
  win.AudioContext = class extends win.EventTarget {
    state = 'suspended';
    resume() { return new Promise(() => {}); }
  };
};
const states = (r: RuntimeFrame) => r.named('_audio').map((m) => m.data.state);
const unlockDiv = (r: RuntimeFrame) => r.win.document.querySelector('[data-termpaper-unlock]') as HTMLElement;

describe('sound in page runtimes (spec 4.4)', () => {
  let r: RuntimeFrame;
  afterEach(() => r.dispose());

  it('is in both runtimes', () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME });
    expect(TERMPAPER_RUNTIME).toContain(AUDIO_RUNTIME);
    expect(canvasDocument('')).toContain(AUDIO_RUNTIME);
  });

  it('reports a refused play() as blocked', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: refusePlay });
    r.win.document.createElement('audio').play().catch(() => {});
    await flush();
    expect(states(r)).toEqual(['blocked']);
  });

  it('reports unmuted media playing, and stopped once nothing plays', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: allowPlay });
    const video = r.win.document.createElement('video');
    await video.play();
    video.dispatchEvent(new r.win.Event('playing'));
    video.dispatchEvent(new r.win.Event('pause'));
    expect(states(r)).toEqual(['playing', 'stopped']);
  });

  it('does not count muted media as playing', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: allowPlay });
    const video = r.win.document.createElement('video');
    video.muted = true;
    await video.play();
    video.dispatchEvent(new r.win.Event('playing'));
    expect(states(r)).toEqual([]);
  });

  it('reports a suspended AudioContext as blocked, again after resume() if still suspended, and running as playing', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: suspendedAudio });
    const context = new r.win.AudioContext();
    // Chromium contexts start suspended, then run: a new one counts as blocked only after a tick.
    expect(states(r)).toEqual([]);
    await flush();
    expect(states(r)).toEqual(['blocked']);
    context.resume();
    await flush();
    expect(states(r)).toEqual(['blocked', 'blocked']);
    context.state = 'running';
    context.dispatchEvent(new r.win.Event('statechange'));
    expect(states(r)).toEqual(['blocked', 'blocked', 'playing']);
  });

  it('does not count a new AudioContext that runs within a tick as blocked', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: suspendedAudio });
    const context = new r.win.AudioContext();
    context.state = 'running';
    context.dispatchEvent(new r.win.Event('statechange'));
    await flush();
    expect(states(r)).toEqual(['playing']);
  });

  it('arms the unlock DIV under the icon, where a press keeps the keyboard out of the page, and disarms it', () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME });
    r.send('_audio_arm', { left: 10, top: 20, width: 24, height: 24 });
    const div = unlockDiv(r);
    expect([div.style.display, div.style.left, div.style.top, div.style.width, div.style.height]).toEqual(['block', '10px', '20px', '24px', '24px']);
    const press = new r.win.MouseEvent('mousedown', { bubbles: true, cancelable: true });
    div.dispatchEvent(press);
    expect(press.defaultPrevented).toBe(true);
    r.send('_audio_arm', { fill: true });
    expect([div.style.left, div.style.top, div.style.width, div.style.height]).toEqual(['0px', '0px', '100%', '100%']);
    r.send('_audio_disarm');
    expect(div.style.display).toBe('none');
  });

  it('ignores a click that is not the user\'s own: a script-made click unlocks nothing', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: refusePlay });
    r.win.document.createElement('audio').play().catch(() => {});
    await flush();
    r.send('_audio_arm', { fill: true });
    unlockDiv(r).dispatchEvent(new r.win.MouseEvent('click', { bubbles: true, cancelable: true }));
    await flush();
    expect(states(r)).toEqual(['blocked']);
    expect(unlockDiv(r).style.display).toBe('block');
  });
});
