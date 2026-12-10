// Termpaper's page runtime: audio (RFC Page Runtime), built into a string by vite/runtime-string.ts.
(() => {
  const api = window.termpaper;
  const BLOCKED_EVERY = 500;
  let last = null;
  let lastBlocked = -Infinity;
  function post(state) {
    if (state === 'blocked') {
      const now = Date.now();
      if (now - lastBlocked < BLOCKED_EVERY) return;
      lastBlocked = now;
    } else if (state === last) {
      return;
    }
    last = state;
    window.parent.postMessage({ type: 'termpaper', name: '_audio', data: { state } }, '*');
  }
  const watched = new WeakSet();
  const sounding = new Set<HTMLMediaElement>();
  const blocked = new Set<HTMLMediaElement>();
  const contexts = new Set<AudioContext>();
  let unlocked = false;
  let div = null;
  function playing() {
    if (sounding.size) return true;
    for (const c of contexts) if (c.state === 'running') return true;
    return false;
  }
  function stopped() {
    if (!playing()) post('stopped');
  }
  function watch(m) {
    if (watched.has(m)) return;
    watched.add(m);
    m.addEventListener('playing', () => {
      if (m.muted) return;
      blocked.delete(m);
      sounding.add(m);
      post('playing');
    });
    for (const type of ['pause', 'ended', 'emptied']) {
      m.addEventListener(type, () => {
        sounding.delete(m);
        if (type === 'emptied') blocked.delete(m);
        stopped();
      });
    }
  }
  const Media = window.HTMLMediaElement;
  if (Media && Media.prototype.play) {
    const play = Media.prototype.play;
    Media.prototype.play = function () {
      if (!(this instanceof Media)) return play.apply(this, arguments);
      watch(this);
      const result = play.apply(this, arguments);
      if (result && typeof result.catch === 'function') {
        result.catch((err) => {
          if (!err || err.name !== 'NotAllowedError') return;
          blocked.add(this);
          post('blocked');
        });
      }
      return result;
    };
  }
  // Media that starts with the autoplay attribute never calls play(): look for it once loaded.
  window.addEventListener('load', () => {
    document.querySelectorAll<HTMLMediaElement>('audio[autoplay], video[autoplay]').forEach((m) => {
      watch(m);
      if (!m.paused || m.muted) return;
      blocked.add(m);
      post('blocked');
    });
  });
  // A suspended context is blocked only while the page has had no user
  // activation (what the autoplay policy checks): an allowed context starts
  // suspended and runs once the audio device starts, which can take a while.
  function maybeBlocked(c) {
    setTimeout(() => {
      const active = unlocked || (navigator.userActivation && navigator.userActivation.hasBeenActive);
      if (!active && c.state === 'suspended') post('blocked');
    }, 0);
  }
  for (const name of ['AudioContext', 'webkitAudioContext']) {
    const Base: typeof AudioContext = (window as any)[name];
    if (typeof Base !== 'function') continue;
    (window as any)[name] = class extends Base {
      constructor(...args) {
        super(...args);
        contexts.add(this);
        this.addEventListener('statechange', () => {
          if (this.state === 'closed') contexts.delete(this);
          if (this.state === 'running') post('playing');
          else stopped();
        });
        maybeBlocked(this);
      }
      resume() {
        const result = super.resume();
        maybeBlocked(this);
        return result;
      }
    };
  }
  function unlock() {
    unlocked = true;
    disarm();
    for (const m of [...blocked]) {
      // In the page (no log here): one that still cannot play stays silent, as it was. An old engine's
      // play() gives no promise: Promise.resolve takes either.
      Promise.resolve(m.play()).catch(() => {});
    }
    blocked.clear();
    for (const c of contexts) if (c.state === 'suspended') c.resume().catch(() => {});
    post('unlocked');
  }
  // Installed before the page's own scripts, so a press on the DIV stops here,
  // first, and no listener of the page's sees it.
  const PRESSES = ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'auxclick', 'contextmenu',
    'touchstart', 'touchmove', 'touchend', 'touchcancel'];
  for (const type of PRESSES) {
    window.addEventListener(type, (e) => {
      if (!div || e.target !== div) return;
      e.stopImmediatePropagation();
      // The terminal keeps the keyboard: a press here must not focus the page.
      if (type === 'mousedown') e.preventDefault();
      // Only the user's own click unlocks; Termpaper never clicks it.
      if (type === 'click' && e.isTrusted) unlock();
    }, true);
  }
  function style(props) {
    for (const p in props) div.style.setProperty(p, props[p], 'important');
  }
  function arm(d) {
    if (!div) {
      div = document.createElement('div');
      div.setAttribute('data-termpaper-unlock', '');
    }
    if (!div.isConnected) (document.body || document.documentElement).appendChild(div);
    style({
      position: 'fixed', 'z-index': '2147483647', background: 'transparent', margin: '0', padding: '0',
      border: '0', cursor: 'pointer', 'pointer-events': 'auto', display: 'block',
    });
    if (d && d.fill) style({ left: '0px', top: '0px', width: '100%', height: '100%' });
    else if (d) style({ left: d.left + 'px', top: d.top + 'px', width: d.width + 'px', height: d.height + 'px' });
  }
  function disarm() {
    if (div) div.style.setProperty('display', 'none', 'important');
  }
  // Straight from the terminal, not through termpaper.on: nothing the page does with the api arms it.
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const message = event.data || {};
    if (message.name === '_audio_arm') arm(message.data);
    else if (message.name === '_audio_disarm') disarm();
  });
})();
