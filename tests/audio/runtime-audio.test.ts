import { createRequire } from 'module';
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
// jsdom cannot make a trusted event through dispatchEvent; its internals can, as the user's own click.
const jsdomUtils = createRequire(import.meta.url)('jsdom/lib/jsdom/living/generated/utils.js');
const userClick = (r: RuntimeFrame, target: Element) => {
  const event = jsdomUtils.implForWrapper(new r.win.MouseEvent('click', { bubbles: true, cancelable: true }));
  event.isTrusted = true;
  jsdomUtils.implForWrapper(target)._dispatch(event);
};
const activated = (win: any) => {
  Object.defineProperty(win.navigator, 'userActivation', { value: { hasBeenActive: true }, configurable: true });
};
/** The frame's clock, which the runtime throttles blocked reports by. */
const clock = (r: RuntimeFrame) => {
  let now = 1_000_000;
  r.win.Date.now = () => now;
  return (ms: number) => { now += ms; };
};
const sounding = (el: HTMLMediaElement) => Object.defineProperty(el, 'paused', { value: false, configurable: true });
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
    const later = clock(r);
    const context = new r.win.AudioContext();
    // Chromium contexts start suspended, then run: a new one counts as blocked only after a tick.
    expect(states(r)).toEqual([]);
    await flush();
    expect(states(r)).toEqual(['blocked']);
    later(500);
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

  it('does not count a suspended AudioContext as blocked once the page has had a user activation', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: (win) => { suspendedAudio(win); activated(win); } });
    const context = new r.win.AudioContext();
    await flush();
    context.resume();
    await flush();
    expect(states(r)).toEqual([]);
  });

  it("unlocks on the user's own click: retries, reports unlocked, and reports no blocked for its own resumes", async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: suspendedAudio });
    const later = clock(r);
    new r.win.AudioContext();
    await flush();
    r.send('_audio_arm', { fill: true });
    later(1000);
    userClick(r, unlockDiv(r));
    await flush();
    later(1000);
    await flush();
    expect(states(r)).toEqual(['blocked', 'unlocked']);
    expect(unlockDiv(r).style.display).toBe('none');
  });

  it('forgets media that ended, paused or emptied: only sounding media keeps the page playing', () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: allowPlay });
    for (const end of ['ended', 'pause', 'emptied']) {
      const video = sounding(r.win.document.createElement('video'));
      void video.play();
      video.dispatchEvent(new r.win.Event('playing'));
      video.dispatchEvent(new r.win.Event(end));
    }
    expect(states(r)).toEqual(['playing', 'stopped', 'playing', 'stopped', 'playing', 'stopped']);
  });

  it('reports playing and stopped once each while several media play, and stops when the last one does', () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: allowPlay });
    const [a, b] = [0, 1].map(() => sounding(r.win.document.createElement('audio')));
    for (const m of [a, b]) { void m.play(); m.dispatchEvent(new r.win.Event('playing')); }
    a.dispatchEvent(new r.win.Event('pause'));
    expect(states(r)).toEqual(['playing']);
    b.dispatchEvent(new r.win.Event('pause'));
    a.dispatchEvent(new r.win.Event('ended'));
    expect(states(r)).toEqual(['playing', 'stopped']);
  });

  it('reports blocked at most every 500 ms, and again for a new attempt after that', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: refusePlay });
    const later = clock(r);
    const audio = r.win.document.createElement('audio');
    audio.play().catch(() => {});
    audio.play().catch(() => {});
    await flush();
    expect(states(r)).toEqual(['blocked']);
    later(499);
    audio.play().catch(() => {});
    await flush();
    expect(states(r)).toEqual(['blocked']);
    later(1);
    audio.play().catch(() => {});
    await flush();
    expect(states(r)).toEqual(['blocked', 'blocked']);
  });

  it('watches only real media elements: play() called on anything else does not poison reporting', async () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: allowPlay });
    try { await r.win.HTMLMediaElement.prototype.play.call({}); } catch (e) { /* the page's own error */ }
    const video = r.win.document.createElement('video');
    await video.play();
    video.dispatchEvent(new r.win.Event('playing'));
    video.dispatchEvent(new r.win.Event('pause'));
    expect(states(r)).toEqual(['playing', 'stopped']);
  });

  it("swallows every press on the DIV before the page's own listeners see it", () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME });
    const seen: string[] = [];
    const types = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu',
      'touchstart', 'touchmove', 'touchend', 'touchcancel'];
    for (const type of types) {
      for (const capture of [true, false]) {
        r.win.addEventListener(type, () => seen.push('window ' + type), capture);
        r.win.document.addEventListener(type, () => seen.push('document ' + type), capture);
      }
    }
    r.send('_audio_arm', { fill: true });
    for (const type of types) unlockDiv(r).dispatchEvent(new r.win.MouseEvent(type, { bubbles: true, cancelable: true }));
    expect(seen).toEqual([]);
    r.win.document.body.dispatchEvent(new r.win.MouseEvent('click', { bubbles: true }));
    expect(seen).toEqual(['window click', 'document click', 'document click', 'window click']);
  });

  it("keeps its styles against the page's CSS, takes the pointer, and comes back if the page removes it", () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME });
    r.send('_audio_arm', { left: 1, top: 2, width: 3, height: 4 });
    const div = unlockDiv(r);
    for (const property of ['display', 'left', 'top', 'width', 'height', 'position', 'pointer-events', 'z-index']) {
      expect(div.style.getPropertyPriority(property)).toBe('important');
    }
    expect(div.style.pointerEvents).toBe('auto');
    div.remove();
    r.send('_audio_arm', { fill: true });
    expect(unlockDiv(r)).toBe(div);
    expect(div.isConnected).toBe(true);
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

  it('takes _audio_arm only from the terminal: the page cannot arm its own DIV through the api', () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME });
    r.api._emit('_audio_arm', { fill: true });
    r.api.on('_audio_arm', () => {});
    r.win.dispatchEvent(new r.win.MessageEvent('message', { data: { name: '_audio_arm', data: { fill: true } }, source: r.win }));
    expect(unlockDiv(r) === null).toBe(true); // not printed: a frame element
    r.send('_audio_arm', { fill: true });
    expect(unlockDiv(r).style.display).toBe('block');
    r.api._emit('_audio_disarm');
    expect(unlockDiv(r).style.display).toBe('block');
  });

  it('reports stopped when a running AudioContext closes, and forgets it: an unlock does not resume it', async () => {
    const resumed: unknown[] = [];
    r = runtimeFrame({ code: TERMPAPER_RUNTIME, before: (win) => {
      win.AudioContext = class extends win.EventTarget {
        state = 'running';
        resume() { resumed.push(this); return Promise.resolve(); }
      };
    } });
    const context = new r.win.AudioContext();
    context.dispatchEvent(new r.win.Event('statechange'));
    context.state = 'closed';
    context.dispatchEvent(new r.win.Event('statechange'));
    expect(states(r)).toEqual(['playing', 'stopped']);
    context.state = 'suspended'; // were it still counted, the unlock would resume it
    r.send('_audio_arm', { fill: true });
    userClick(r, unlockDiv(r));
    await flush();
    expect(resumed).toEqual([]);
  });

  it('finds media that starts with the autoplay attribute once the page has loaded', () => {
    r = runtimeFrame({ code: TERMPAPER_RUNTIME });
    const doc = r.win.document;
    const make = (tag: string, muted: boolean, paused: boolean) => {
      const m = doc.createElement(tag);
      m.setAttribute('autoplay', '');
      m.muted = muted;
      Object.defineProperty(m, 'paused', { value: paused, configurable: true });
      doc.body.appendChild(m);
      return m;
    };
    make('video', true, true); // muted: allowed to play
    make('audio', false, false); // already playing
    r.win.dispatchEvent(new r.win.Event('load'));
    expect(states(r)).toEqual([]);
    const refused = make('audio', false, true);
    r.win.dispatchEvent(new r.win.Event('load'));
    expect(states(r)).toEqual(['blocked']);
    refused.dispatchEvent(new r.win.Event('playing'));
    refused.dispatchEvent(new r.win.Event('ended'));
    expect(states(r)).toEqual(['blocked', 'playing', 'stopped']);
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
