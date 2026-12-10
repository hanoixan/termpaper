/**
 * The largest file a page sends as a drop: its x (the file Base64 in JSON, 4/3 of it) must fit the 10 MiB an
 * x may carry (RFC 3.5), with 4 KiB to spare for the name, type and size.
 * @internal Exported for its tests.
 */
export const MAX_DROP_BYTES = 7.5 * 1024 * 1024 - 4096;

const BASE_RUNTIME = `
window.termpaper = (() => {
  // The page going (its frame removed): every animation stopped first. WebKit keeps a removed frame's
  // document alive when a running CSS animation's style was read by script (getComputedStyle,
  // getAnimations: the page render does, a page's own script may): its window, render tree and WebGL
  // contexts, a frame. Stopped before the frame goes, nothing is kept (scripts/repro/iframe-churn.html,
  // ?anim=1&render=3 against &stop=hide; reference/designs/webkit-iframe-leaks.md).
  window.addEventListener('pagehide', () => {
    try {
      if (document.getAnimations) for (const a of document.getAnimations()) a.cancel();
      const still = document.createElement('style');
      still.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}';
      (document.head || document.documentElement).appendChild(still);
    } catch (e) {}
  });
  // Messages from the terminal (the program's x, and internal ones), by name.
  const listeners = {};
  // The runtime's own events (blob, send-error): kept apart, so a program's x of the same name never reaches them.
  const RUNTIME_EVENTS = ['blob', 'send-error', 'rect', 'view'];
  const runtime = {};
  const mapFor = (name) => (RUNTIME_EVENTS.includes(name) ? runtime : listeners);
  // Modal focus: Escape gives the keyboard back to the terminal, unless the page turns it off (RFC 7.4).
  let releaseOnEscape = true;

  // ---- input (RFC 7.4): the page's handlers, and the events the terminal offers it ------------------------
  // What the program declared (fo, ac), set once by the terminal before the page's own scripts run.
  let inputConfig = { focusMode: 'first', accepts: { key: true, move: true, button: true, wheel: true } };
  let configured = false;
  const inputHandlers = { key: [], pointer: [], wheel: [] };
  let warnedPromise = false;
  // The terminal offers a kind only to a page with a handler for it: tell it whenever that changes.
  function announceHandlers() {
    window.parent.postMessage({ type: 'termpaper', name: '_handlers', data: {
      key: inputHandlers.key.length > 0, pointer: inputHandlers.pointer.length > 0, wheel: inputHandlers.wheel.length > 0,
    } }, '*');
  }
  function addInputHandler(kind, fn) {
    if (typeof fn !== 'function') throw new TypeError('termpaper.on' + kind[0].toUpperCase() + kind.slice(1) + ' takes a function');
    const list = inputHandlers[kind];
    list.push(fn);
    if (list.length === 1) announceHandlers();
    let removed = false;
    return () => {
      if (removed) return;
      removed = true;
      const at = list.indexOf(fn);
      if (at >= 0) list.splice(at, 1);
      if (list.length === 0) announceHandlers();
    };
  }
  // Every handler of the kind runs, in order; the event is claimed if any returns true. A press may answer
  // 'focus': it takes modal focus with that press. A throw or a Promise counts as leaving it.
  function runHandlers(kind, event) {
    let claimed = false;
    let focus = false;
    for (const fn of inputHandlers[kind].slice()) {
      let result;
      try {
        result = fn(Object.assign({}, event));
      } catch (e) {
        result = false;
      }
      if (result === true) claimed = true;
      else if (result === 'focus' && kind === 'pointer' && event.type === 'down') focus = true;
      else if (result && typeof result.then === 'function' && !warnedPromise) {
        warnedPromise = true;
        console.warn('termpaper: an input handler returned a Promise; handlers answer at once, so it counts as false');
      }
    }
    return { claimed, focus };
  }
  const KIND_HANDLERS = { k: 'key', m: 'pointer', b: 'pointer', w: 'wheel' };
  function offered(data) {
    if (!data || typeof data.n !== 'number' || !KIND_HANDLERS[data.kind]) return;
    const event = data.event || {};
    const verdict = runHandlers(KIND_HANDLERS[data.kind], event);
    window.parent.postMessage({ type: 'termpaper', name: '_answer', data: { n: data.n, claimed: verdict.claimed && !verdict.focus, focus: verdict.focus } }, '*');
    // A claimed pointer event reaches the page's own document too, as it did before (RFC 7.4).
    if (verdict.claimed && !verdict.focus && data.kind !== 'k' && typeof api._domInput === 'function') {
      try { api._domInput(data.kind, event); } catch (e) {}
    }
  }

  // Termpaper's own key bindings a page leaves to it (Settings > Keyboard, keys/bindings.ts): the terminal
  // sends their chords when asked (below) and when they change. Until then, Alt's pane keys and Alt+F11.
  let boundKeys = null;
  const KEY_PLACES = { Comma: 'Comma', Period: 'Period', Slash: 'Slash', Semicolon: 'Semicolon', Quote: 'Quote',
    BracketLeft: 'BracketLeft', BracketRight: 'BracketRight', Backslash: 'Backslash', Minus: 'Minus', Equal: 'Equal',
    Backquote: 'Backquote', Space: 'Space', NumpadAdd: 'NumpadAdd', NumpadSubtract: 'NumpadSubtract' };
  const BARE_KEYS = ['Control', 'Alt', 'Shift', 'Meta', 'AltGraph', 'CapsLock', 'NumLock', 'ScrollLock', 'OS', 'Fn'];
  // As keys/bindings.ts chordOf: letters and digits by their place, then punctuation, then the key's name.
  function chordOf(event) {
    const code = event.code || '';
    const key = event.key || '';
    if (BARE_KEYS.includes(key)) return null;
    let name = null;
    if (code.length === 4 && code.startsWith('Key')) name = code.slice(3);
    else if (code.length === 6 && code.startsWith('Digit')) name = code.slice(5);
    else if (KEY_PLACES[code]) name = KEY_PLACES[code];
    else if (key === ' ') name = 'Space';
    else if ([...key].length === 1) name = key.toUpperCase();
    else if (key && key !== 'Unidentified' && key !== 'Dead') name = key;
    if (name === null) return null;
    const mods = [];
    if (event.ctrlKey) mods.push('Ctrl');
    if (event.altKey) mods.push('Alt');
    if (event.shiftKey) mods.push('Shift');
    if (event.metaKey) mods.push('Cmd');
    mods.push(name);
    return mods.join('+');
  }
  window.parent.postMessage({ type: 'termpaper', name: '_keys_please' }, '*');

  window.addEventListener('message', (event) => {
    // Only the terminal speaks to the page; another page could post here too.
    if (event.source !== window.parent) return;
    const { name, data } = event.data || {};
    if (name === '_keys') {
      boundKeys = Array.isArray(data) ? new Set(data) : null;
      return;
    }
    if (name === '_send_error') {
      // A message this page sent did not reach its program (too large, or the program has ended).
      (runtime['send-error'] || []).slice().forEach((cb) => cb(data));
      return;
    }
    if (name === '_offer') {
      offered(data);
      return;
    }
    if (name && listeners[name]) {
      listeners[name].forEach(cb => cb(data));
    }
  });

  window.addEventListener('keydown', (event) => {
    // Modal focus: the keys are the page's own events. Its key handlers hear them too; their answer changes nothing.
    if (inputHandlers.key.length && !event.isComposing) {
      runHandlers('key', { key: event.key, code: event.code, alt: event.altKey, ctrl: event.ctrlKey,
        shift: event.shiftKey, meta: event.metaKey, repeat: event.repeat });
    }
    if (releaseOnEscape && event.key === 'Escape') {
      window.parent.postMessage({ type: 'termpaper', name: '_focus_release' }, '*');
    }
    if (boundKeys) {
      // A key bound to one of Termpaper's actions: the terminal's, not the page's.
      const chord = chordOf(event);
      if (chord && boundKeys.has(chord)) {
        event.preventDefault();
        window.parent.postMessage({ type: 'termpaper', name: '_bound_key', data: { chord } }, '*');
      }
      return;
    }
    if (event.altKey && ['ArrowUp','ArrowDown','ArrowLeft','ArrowRight'].includes(event.key)) {
      event.preventDefault();
      window.parent.postMessage({
        type: 'termpaper',
        name: '_nav_key',
        data: { key: event.key, shiftKey: event.shiftKey }
      }, '*');
    }
    if (event.altKey && event.key === 'F11') {
      event.preventDefault();
      window.parent.postMessage({ type: 'termpaper', name: '_nav_key', data: { key: event.key } }, '*');
    }
  });

  // No engine menu in a page (no browser surface): a right click shows only a menu the page draws itself.
  // On the window, bubbling: it runs after the page's own listeners.
  window.addEventListener('contextmenu', (event) => {
    if (!event.defaultPrevented) event.preventDefault();
  });

  // Nothing is dragged out of a page by the engine (an image, a link, selected text): only an element the page
  // made draggable itself starts a drag. In capture, before the page's own listeners.
  window.addEventListener('dragstart', (event) => {
    let el = event.target;
    while (el && el.nodeType !== 1) el = el.parentNode;
    if (!el || el.closest('[draggable="true"]') === null) event.preventDefault();
  }, true);

  // A link in a page takes nothing anywhere (no browser surface): followed, it would send the page's frame to
  // another document, which the frame guard refuses (src-tauri/src/engine.rs), and WebView2 then leaves the
  // frame blank, the page lost; a new window's target is refused by the sandbox. So every link's click (or
  // Enter on it, or a middle click) is prevented, a script's .click() too. A link within the page (#part) is
  // followed here, by script: the page scrolls to its part. The engine would not do that itself: a srcdoc
  // page's base is its parent's, so #part means the app's page, another document. A javascript: link runs
  // in the page itself, within its sandbox, and navigates nowhere: it is left to the engine.
  // In capture, before the page's own listeners.
  const linkGoesElsewhere = (event) => {
    let el = event.target;
    while (el && el.nodeType !== 1) el = el.parentNode;
    const link = el && el.closest('a, area');
    if (!link) return;
    const href = link.getAttribute('href') ?? link.getAttribute('xlink:href');
    if (href === null) return;
    const bare = href.replace(/[\\u0000-\\u0020]/g, '');
    if (event.type === 'click' && /^javascript:/i.test(bare)) return;
    event.preventDefault();
    const target = link.getAttribute('target');
    if (event.type !== 'click' || !bare.startsWith('#') || (target && target !== '_self')) return;
    let part = bare.slice(1);
    try { part = decodeURIComponent(part); } catch (e) {}
    const to = part === '' || part.toLowerCase() === 'top'
      ? null : document.getElementById(part) ?? document.getElementsByName(part)[0] ?? null;
    if (to) to.scrollIntoView();
    else if (part === '' || part.toLowerCase() === 'top') window.scrollTo(0, 0);
  };
  window.addEventListener('click', linkGoesElsewhere, true);
  window.addEventListener('auxclick', linkGoesElsewhere, true);

  // Drag-and-drop file support
  // Base64 in JSON in an x, which is Base64 again: 4/3 of the file must fit an x's 10 MiB (RFC 3.5).
  var MAX_DROP_SIZE = ${MAX_DROP_BYTES};

  document.addEventListener('dragover', function(e) {
    e.preventDefault();
  });

  document.addEventListener('drop', function(e) {
    e.preventDefault();
    deliverDropped(e.dataTransfer && e.dataTransfer.files);
  });

  // Line feed content without the keyboard is covered by the terminal's shield, which takes the drop
  // and hands the files on here (RFC 11.3). Only from the terminal: nothing else can post to this.
  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    var message = event.data || {};
    if (message.name === '_drop') deliverDropped(message.data);
  });

  // The terminal's copy and paste keys, in the page (keys/clipboard-keys.ts, page-clipboard.ts): Ctrl+Shift+C and
  // Ctrl+Insert copy what is selected, Ctrl+Shift+V and Shift+Insert paste into the field with the keyboard, as in
  // a pane; Ctrl+C and Ctrl+V are the engine's own, which do the same. Not on the Mac, where Cmd's keys are the
  // Edit menu's, which reaches the page's field itself. Only a key the page's own handlers left (its default not
  // prevented). The page never reads the clipboard: it asks the terminal, which pastes only while the user's own
  // key press is fresh and this frame has the keyboard, the text going into the field that had it.
  var ON_MAC_KEYS = /Mac/.test(navigator.platform);
  // Windows: the Insert keys are left to the engine, which copies and pastes with them in a field itself
  // (WebView2 tells Termpaper of keys with Ctrl or Alt alone, so it could not see Shift+Insert pressed).
  var INSERT_IS_ENGINES = /Windows/.test(navigator.userAgent);
  var pasteInto = null;
  function editableField(el) {
    if (!el) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && ['button', 'checkbox', 'radio', 'range', 'color', 'file', 'submit', 'reset', 'image', 'hidden'].indexOf(el.type) < 0;
  }
  function keyLetter(event) {
    var k = event.key;
    if (k.length === 1 && k.toLowerCase() >= 'a' && k.toLowerCase() <= 'z') return k.toLowerCase();
    if (k.length === 1 && k.charCodeAt(0) > 127 && event.code.indexOf('Key') === 0 && event.code.length === 4) return event.code.charAt(3).toLowerCase();
    return null;
  }
  window.addEventListener('keydown', function(event) {
    if (ON_MAC_KEYS || event.defaultPrevented || event.altKey || event.metaKey || event.isComposing) return;
    var letter = keyLetter(event);
    var insert = event.key === 'Insert' && !INSERT_IS_ENGINES;
    var copy = (event.ctrlKey && event.shiftKey && letter === 'c') || (insert && event.ctrlKey && !event.shiftKey);
    var paste = (event.ctrlKey && event.shiftKey && letter === 'v') || (insert && event.shiftKey && !event.ctrlKey);
    if (!copy && !paste) return;
    event.preventDefault();
    if (event.repeat) return;
    var active = document.activeElement;
    if (copy) {
      var text = active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA') && typeof active.selectionStart === 'number'
        ? active.value.slice(active.selectionStart, active.selectionEnd)
        : String(window.getSelection() || '');
      if (text) window.parent.postMessage({ type: 'termpaper', name: '_copy', data: { text: text } }, '*');
      return;
    }
    if (!editableField(active)) return;
    pasteInto = active;
    window.parent.postMessage({ type: 'termpaper', name: '_paste' }, '*');
  });
  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    var message = event.data || {};
    if (message.name === '_paste_text') {
      // Only into the field the key was pressed in, while it still has the keyboard.
      var field = pasteInto;
      pasteInto = null;
      if (field && field === document.activeElement && message.data && typeof message.data.text === 'string') {
        document.execCommand('insertText', false, message.data.text);
      }
    } else if (message.name === '_select_all') {
      // The Mac's Edit menu's Select All, while this frame has the keyboard.
      document.execCommand('selectAll');
    }
  });

  function deliverDropped(files) {
    if (!files || !files.length) return;
    for (var i = 0; i < files.length; i++) {
      (function(file) {
        if (!(file instanceof Blob)) return;
        if (file.size > MAX_DROP_SIZE) {
          // Too large to reach the program in one x: the page hears it, as it would a refused send.
          (runtime['send-error'] || []).slice().forEach((cb) => cb({ name: '@drop', error: 'too large: a dropped file is sent only up to ' + MAX_DROP_SIZE + ' bytes' }));
          return;
        }
        var reader = new FileReader();
        reader.onload = function() {
          var result = reader.result;
          var base64 = '';
          var commaIdx = result.indexOf(',');
          if (commaIdx !== -1) base64 = result.slice(commaIdx + 1);
          window.parent.postMessage({ type: 'termpaper', name: '@drop', data: {
            name: file.name,
            size: file.size,
            type: file.type || 'application/octet-stream',
            data: base64
          } }, '*');
        };
        reader.readAsDataURL(file);
      })(files[i]);
    }
  }

  var api = {
    send(name, data) {
      window.parent.postMessage({ type: 'termpaper', name, data }, '*');
    },
    on(name, callback) {
      const map = mapFor(name);
      if (!map[name]) map[name] = [];
      map[name].push(callback);
    },
    off(name, callback) {
      const map = mapFor(name);
      if (map[name]) {
        map[name] = map[name].filter(cb => cb !== callback);
      }
    },
    // Modal focus: whether Escape gives the keyboard back (the default) or is the page's own key.
    releaseOnEscape(enabled) {
      releaseOnEscape = enabled !== false;
    },
    // The old name of releaseOnEscape, kept until the public release, with its old meaning: a falsy value
    // (none, 0, null) keeps Escape for the page.
    trapEscape(enabled) {
      releaseOnEscape = !!enabled;
    },
    // Input (RFC 7.4): each returns a function that removes the handler.
    onKey(fn) { return addInputHandler('key', fn); },
    onPointer(fn) { return addInputHandler('pointer', fn); },
    onWheel(fn) { return addInputHandler('wheel', fn); },
    get focusMode() { return inputConfig.focusMode; },
    get accepts() { return Object.assign({}, inputConfig.accepts); },
    // Internal: the terminal's config for this page, once, before the page's own scripts.
    _configureInput(config) {
      if (configured || !config || typeof config !== 'object') return;
      configured = true;
      inputConfig = {
        focusMode: config.focusMode === 'modal' ? 'modal' : 'first',
        accepts: Object.assign({}, inputConfig.accepts, config.accepts || {}),
      };
    },
    // Internal: tell the page's listeners of a runtime event (RUNTIME_EVENTS, such as 'blob').
    _emit(name, data) {
      (runtime[name] || []).slice().forEach((cb) => cb(data));
    },
  };
  return api;
})();
`;

/**
 * Sound (spec 4.4), in every page, canvas or line feed. The browser keeps a
 * frame silent until a trusted input lands in it; this watches the page,
 * cooperatively, and tells the terminal with _audio:
 *   blocked   a media play() was refused, or an AudioContext is suspended
 *             while the page has had no user activation; at most every 500 ms
 *   playing   unmuted media plays, or an AudioContext runs
 *   stopped   nothing plays any more
 *   unlocked  the user clicked the unlock DIV, and blocked sound was retried
 * playing and stopped are posted only when they change. The unlock DIV is
 * inert until the terminal arms it under the page's 🔊 icon (_audio_arm);
 * presses on it never reach the page, and only the user's own click unlocks,
 * never a script's.
 * @internal Exported for its tests.
 */
export const AUDIO_RUNTIME = `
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
  const sounding = new Set();
  const blocked = new Set();
  const contexts = new Set();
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
    document.querySelectorAll('audio[autoplay], video[autoplay]').forEach((m) => {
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
    const Base = window[name];
    if (typeof Base !== 'function') continue;
    window[name] = class extends Base {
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
      const result = m.play();
      // In the page (no log here): one that still cannot play stays silent, as it was.
      if (result && result.catch) result.catch(() => {});
    }
    blocked.clear();
    for (const c of contexts) if (c.state === 'suspended') c.resume();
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
`;

/** The runtime every page has, canvas or line feed (RFC appendix B.3). */
export const TERMPAPER_RUNTIME = BASE_RUNTIME + AUDIO_RUNTIME;

/**
 * Page render (spec 2.3), line feed content only. On `_render` the runtime
 * copies its document as it looks now (canvases and videos as images, form
 * values kept, the properties an animation is moving pinned where they are, no
 * scripts, no animations), lays it out at the size the terminal gives inside
 * an SVG <foreignObject>, rasterizes that at `scale` with alpha, and answers
 * `_render_result` with the ImageBitmap (null when it cannot draw one). It
 * never waits for an animation frame, so a frame Termpaper hides still answers.
 * Every WebGL context keeps its drawing buffer, so an idle WebGL canvas can be
 * copied. Limits: external images and fonts, shadow DOM, nested frames, inner
 * scroll positions, :hover and :focus.
 * @internal Exported for its tests.
 */
export const RENDER_RUNTIME = `
(() => {
  const WEBGL = ['webgl', 'webgl2', 'experimental-webgl'];
  const getContext = HTMLCanvasElement.prototype.getContext;
  const glContexts = new Set();
  HTMLCanvasElement.prototype.getContext = function (type, options) {
    if (WEBGL.includes(type)) options = Object.assign({}, options, { preserveDrawingBuffer: true });
    const context = getContext.call(this, type, options);
    if (context && WEBGL.includes(type)) glContexts.add(context);
    return context;
  };
  // Once its still is made the frame is done: its WebGL contexts lost and its canvases emptied then, not
  // when the engine collects the document. Not at pagehide: done as the frame is removed, WebKit kept the
  // frame's document for good (scripts/repro/iframe-churn.html?tp=hidelose and hidezero: 60 of 60 kept).
  function letGoOfDrawing() {
    for (const gl of glContexts) {
      try {
        const lose = gl.getExtension('WEBGL_lose_context');
        if (lose) lose.loseContext();
      } catch (e) {}
    }
    glContexts.clear();
    for (const canvas of document.querySelectorAll('canvas')) {
      try {
        canvas.width = canvas.height = 0;
      } catch (e) {}
    }
  }
  const MOVING = ['opacity', 'transform', 'translate', 'rotate', 'scale', 'color', 'background-color', 'background-position',
    'border-color', 'box-shadow', 'filter', 'clip-path', 'left', 'top', 'right', 'bottom', 'width', 'height', 'visibility',
    'fill', 'stroke'];
  const moving = (el) => typeof el.getAnimations === 'function' && el.getAnimations().length > 0;
  // The offset of a fitted picture of size inner in a box of size outer, by
  // one object-position token (a percentage, or a length scaled to device pixels).
  function placed(token, outer, inner, scale) {
    if (token && token.endsWith('%')) return (outer - inner) * parseFloat(token) / 100;
    const px = parseFloat(token);
    return isNaN(px) ? (outer - inner) / 2 : px * scale;
  }
  // A video's current frame, drawn as the page shows it: at its content box's
  // device size, fitted by object-fit and object-position, smoothed bilinearly
  // as the compositor scales video. The image then needs no scaling of its own
  // (a small frame upscaled again by the SVG raster would blur differently).
  // Laid out false: the frame at its own size, for a box with no layout size.
  function frameOf(video, scale) {
    const cs = getComputedStyle(video);
    const px = (p) => parseFloat(cs.getPropertyValue(p)) || 0;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const boxW = video.offsetWidth - px('border-left-width') - px('border-right-width') - px('padding-left') - px('padding-right');
    const boxH = video.offsetHeight - px('border-top-width') - px('border-bottom-width') - px('padding-top') - px('padding-bottom');
    const c = document.createElement('canvas');
    if (!(boxW > 0 && boxH > 0)) {
      c.width = vw;
      c.height = vh;
      c.getContext('2d').drawImage(video, 0, 0);
      return { src: c.toDataURL('image/png'), laidOut: false };
    }
    const w = Math.max(1, Math.round(boxW * scale));
    const h = Math.max(1, Math.round(boxH * scale));
    const fit = cs.getPropertyValue('object-fit') || 'fill';
    const contain = Math.min(w / vw, h / vh);
    const k = fit === 'contain' ? contain : fit === 'cover' ? Math.max(w / vw, h / vh) : fit === 'none' ? scale :
      fit === 'scale-down' ? Math.min(scale, contain) : null;
    const dw = k === null ? w : vw * k;
    const dh = k === null ? h : vh * k;
    const position = (cs.getPropertyValue('object-position') || '50% 50%').trim().split(/\\s+/);
    c.width = w;
    c.height = h;
    const g = c.getContext('2d');
    g.imageSmoothingQuality = 'low';
    // The compositor puts the fitted frame at whole device pixels.
    const dx = Math.round(placed(position[0], w, dw, scale));
    const dy = Math.round(placed(position[1] || position[0], h, dh, scale));
    g.drawImage(video, dx, dy, dw, dh);
    return { src: c.toDataURL('image/png'), laidOut: true };
  }
  // The box an element's styles gave it: the page's rules for canvas and video
  // no longer match the <img> that stands in for one, so its computed box is
  // pinned inline (object-fit too: a video letterboxes by default, an image does not).
  const BOX = ['display', 'box-sizing', 'width', 'height', 'vertical-align', 'float', 'position', 'top', 'right', 'bottom', 'left',
    'z-index', 'object-fit', 'object-position', 'opacity', 'transform', 'filter', 'clip-path', 'box-shadow', 'visibility',
    'background-color', 'image-rendering', 'transform-origin', 'mix-blend-mode'];
  for (const side of ['top', 'right', 'bottom', 'left']) {
    BOX.push('margin-' + side, 'padding-' + side, 'border-' + side + '-width', 'border-' + side + '-style', 'border-' + side + '-color');
  }
  BOX.push('border-top-left-radius', 'border-top-right-radius', 'border-bottom-right-radius', 'border-bottom-left-radius');
  function asImage(el, src, laidOut) {
    const img = document.createElement('img');
    for (const name of ['id', 'class', 'style']) if (el.hasAttribute(name)) img.setAttribute(name, el.getAttribute(name));
    img.setAttribute('width', String(el.getAttribute('width') || el.width || el.videoWidth || 300));
    img.setAttribute('height', String(el.getAttribute('height') || el.height || el.videoHeight || 150));
    const cs = getComputedStyle(el);
    for (const p of BOX) {
      const value = cs.getPropertyValue(p);
      if (value) img.style.setProperty(p, value);
    }
    if (laidOut) {
      img.style.setProperty('object-fit', 'fill');
      img.style.removeProperty('object-position');
    }
    img.src = src;
    return img;
  }
  function snapshot(scale) {
    const root = document.documentElement.cloneNode(true);
    const live = [document.documentElement, ...document.documentElement.querySelectorAll('*')];
    const copy = [root, ...root.querySelectorAll('*')];
    for (let i = 0; i < live.length; i++) {
      const el = live[i];
      const out = copy[i];
      if (!out) continue;
      const tag = el.localName;
      if (tag === 'script' || (tag === 'meta' && el.httpEquiv)) {
        out.remove();
        continue;
      }
      if (tag === 'canvas' || tag === 'video') {
        let frame = null;
        try {
          frame = tag === 'canvas' ? { src: el.toDataURL('image/png'), laidOut: false } : (el.videoWidth ? frameOf(el, scale) : null);
        } catch (e) {
          frame = null;
        }
        if (frame) {
          out.replaceWith(asImage(el, frame.src, frame.laidOut));
          continue;
        }
      }
      if (tag === 'input') {
        if (el.type === 'checkbox' || el.type === 'radio') out.toggleAttribute('checked', el.checked);
        else out.setAttribute('value', el.value);
      } else if (tag === 'textarea') {
        out.textContent = el.value;
      } else if (tag === 'select') {
        for (let j = 0; j < el.options.length; j++) out.options[j].toggleAttribute('selected', el.options[j].selected);
      }
      if (moving(el)) {
        const cs = getComputedStyle(el);
        for (const p of MOVING) out.style.setProperty(p, cs.getPropertyValue(p));
      }
    }
    const still = document.createElement('style');
    still.textContent = '*,*::before,*::after{animation:none!important;transition:none!important}';
    (root.querySelector('head') || root).appendChild(still);
    return root;
  }
  // top: a slice of the page from this many CSS px down (RFC 8.5: the still holds only what was on the screen).
  function render(width, height, scale, top) {
    top = Number(top) > 0 ? Number(top) : 0;
    const html = new XMLSerializer().serializeToString(snapshot(scale));
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
      '<foreignObject x="0" y="' + (-top) + '" width="100%" height="' + (top + height) + '">' + html + '</foreignObject></svg>';
    const image = new Image();
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
    // Let go of the image once drawn, or failed: held, WebKit keeps the SVG's document and its layout
    // (each render's data: URL differs, so nothing reuses them), a document a render (letGo).
    return image.decode().then(() => {
      const w = Math.max(1, Math.round(width * scale));
      const h = Math.max(1, Math.round(height * scale));
      const canvas = new OffscreenCanvas(w, h);
      canvas.getContext('2d').drawImage(image, 0, 0, w, h);
      letGo(image);
      const bitmap = canvas.transferToImageBitmap();
      // Emptied once its bitmap is out: WebKit kept an OffscreenCanvas a render alive (the Mac's census).
      canvas.width = canvas.height = 0;
      return bitmap;
    }, (e) => {
      letGo(image);
      throw e;
    });
  }
  function letGo(image) {
    image.removeAttribute?.('src');
  }
  // Renders answered with a bitmap, until the terminal says it kept it (_render_done) or not.
  const answered = new Set();
  window.addEventListener('message', (event) => {
    if (event.source !== window.parent) return;
    const m = event.data || {};
    // The terminal kept the still: it replaces the frame, whose drawing goes now. Not kept (too late, or
    // refused), the terminal captures the screen instead, which needs the drawing: no word comes.
    if (m.name === '_render_done' && m.data && answered.delete(m.data.id)) {
      setTimeout(letGoOfDrawing, 0);
      return;
    }
    if (m.name !== '_render' || !m.data) return;
    const id = m.data.id;
    const answer = (bitmap) => {
      try {
        window.parent.postMessage({ type: 'termpaper', name: '_render_result', data: { id, bitmap } }, '*', bitmap ? [bitmap] : []);
      } catch (e) {
        window.parent.postMessage({ type: 'termpaper', name: '_render_result', data: { id, bitmap: null } }, '*');
      }
    };
    let pending;
    try {
      pending = render(m.data.width, m.data.height, m.data.scale || 1, m.data.top);
    } catch (e) {
      answer(null);
      return;
    }
    pending.then((bitmap) => {
      if (bitmap) answered.add(id);
      answer(bitmap);
    }, () => answer(null));
  });
})();
`;

/**
 * Line feed content sees no pointer until a press on it gives it the keyboard
 * (RFC 11.3): the terminal then sends that press as _click, at the frame's own
 * pixel, so the first click acts (an input under it takes the focus, a button
 * is clicked). The events are the page's own, so isTrusted is false: they
 * unlock no sound. Only from the terminal (the parent window).
 * @internal Exported for its tests.
 */
export const LINE_FEED_CLICK = `
(function() {
  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    var message = event.data || {};
    if (message.name !== '_click' || !message.data) return;
    var x = Number(message.data.x), y = Number(message.data.y);
    var target = document.elementFromPoint(x, y);
    if (!target) return;
    var init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: 0, view: window };
    var Pointer = window.PointerEvent || window.MouseEvent;
    target.dispatchEvent(new Pointer('pointerdown', init));
    var pressed = target.dispatchEvent(new MouseEvent('mousedown', init));
    if (pressed && typeof target.focus === 'function') target.focus();
    target.dispatchEvent(new Pointer('pointerup', init));
    target.dispatchEvent(new MouseEvent('mouseup', init));
    target.dispatchEvent(new MouseEvent('click', init));
  });
  // A pointer event the page claimed under first focus (RFC 7.4) reaches its document as the page's own
  // events, at the element under it, as the first click does above (not trusted).
  var PAIRS = {
    down: ['pointerdown', 'mousedown'], up: ['pointerup', 'mouseup', 'click'], cancel: ['pointercancel'],
    move: ['pointermove', 'mousemove'], enter: ['pointerover', 'mouseover'], leave: ['pointerout', 'mouseout'],
  };
  var last = null;
  window.termpaper._domInput = function(kind, ev) {
    var x = Number(ev.x), y = Number(ev.y);
    var target = ev.type === 'leave' ? last : document.elementFromPoint(x, y);
    if (!target) return;
    if (ev.type !== 'leave') last = target;
    var init = { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, button: ev.button || 0,
      buttons: ev.buttons || 0, ctrlKey: !!ev.ctrl, altKey: !!ev.alt, shiftKey: !!ev.shift, metaKey: !!ev.meta, view: window };
    if (kind === 'w') {
      target.dispatchEvent(new WheelEvent('wheel', Object.assign(init, { deltaX: ev.dx || 0, deltaY: ev.dy || 0, deltaMode: ev.mode || 0 })));
      return;
    }
    var Pointer = window.PointerEvent || window.MouseEvent;
    (PAIRS[ev.type] || []).forEach(function(type) {
      target.dispatchEvent(type.indexOf('pointer') === 0 ? new Pointer(type, init) : new MouseEvent(type, init));
    });
  };
})();
`;

/**
 * Line feed content's size and place (RFC 8.2, appendix B.3). The page's natural size: what it states
 * (termpaper.setSize({width, height}), either null to be measured) or what its document measures, laid out at
 * CSS fit-content on a free width; posted as _size, at most once an animation frame and only when it changed,
 * and only while a side is free or stated. termpaper.rect (its rectangle: row, col, rows, cols from its anchor
 * row; width, height in CSS px) and termpaper.view (the visible slice of the page, in its own CSS px; null off
 * screen), each with its event ('rect', 'view'), come from the terminal as _rect and _view.
 * @internal Exported for its tests.
 */
export const LINE_FEED_SIZE = `
(function() {
  var api = window.termpaper;
  var stated = { width: null, height: null };
  var free = { width: false, height: false };
  var rect = null, view = null, queued = false, last = '';
  var later = window.requestAnimationFrame ? window.requestAnimationFrame.bind(window) : function(fn) { return setTimeout(fn, 16); };
  function measure() {
    queued = false;
    if (!free.width && !free.height && stated.width === null && stated.height === null) return;
    var root = document.documentElement;
    root.style.width = free.width && stated.width === null ? 'fit-content' : '';
    var box = root.getBoundingClientRect();
    var size = {
      width: stated.width !== null ? stated.width : Math.ceil(box.width),
      height: stated.height !== null ? stated.height : Math.ceil(box.height),
      statedWidth: stated.width !== null,
      statedHeight: stated.height !== null,
    };
    var key = JSON.stringify(size);
    if (key === last) return;
    last = key;
    window.parent.postMessage({ type: 'termpaper', name: '_size', data: size }, '*');
  }
  function schedule() {
    if (queued) return;
    queued = true;
    later(measure);
  }
  var side = function(v) { return typeof v === 'number' && isFinite(v) && v > 0 ? v : null; };
  api.setSize = function(size) {
    stated.width = side(size && size.width);
    stated.height = side(size && size.height);
    schedule();
  };
  Object.defineProperty(api, 'rect', { get: function() { return rect && Object.assign({}, rect); } });
  Object.defineProperty(api, 'view', { get: function() { return view && Object.assign({}, view); } });
  if (window.ResizeObserver) {
    var watch = new ResizeObserver(schedule);
    watch.observe(document.documentElement);
    document.addEventListener('DOMContentLoaded', function() { if (document.body) watch.observe(document.body); });
  }
  window.addEventListener('load', schedule);
  // A tinted page (tn, RFC 8.4) is shown only by snapshots: once asked (_tint_watch), it says when its document
  // changed (_dirty), at most every 100 ms, so the terminal takes another.
  var watching = false, dirtyQueued = false;
  function dirty() {
    if (dirtyQueued) return;
    dirtyQueued = true;
    setTimeout(function() {
      dirtyQueued = false;
      window.parent.postMessage({ type: 'termpaper', name: '_dirty' }, '*');
    }, 100);
  }
  window.addEventListener('message', function(event) {
    if (event.source !== window.parent) return;
    var m = event.data || {};
    if (m.name === '_tint_watch' && !watching) {
      watching = true;
      if (window.MutationObserver) {
        new MutationObserver(dirty).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
      }
      window.addEventListener('resize', dirty);
      dirty();
      return;
    }
    if (m.name === '_rect' && m.data) {
      var f = m.data.free || {};
      if (!!f.width !== free.width || !!f.height !== free.height) {
        free = { width: !!f.width, height: !!f.height };
        last = '';
        schedule();
      }
      rect = m.data.rect || null;
      api._emit('rect', api.rect);
    } else if (m.name === '_view') {
      view = m.data || null;
      api._emit('view', api.view);
    }
  });
})();
`;

/** The runtime of line feed content: every page's, plus page render, the forwarded first click, and its size and place. */
export const LINE_FEED_RUNTIME = TERMPAPER_RUNTIME + RENDER_RUNTIME + LINE_FEED_CLICK + LINE_FEED_SIZE;

/**
 * Canvas pages only (RFC 9.10, appendix B.3). termpaper.canvas is a Promise of
 * the page's own OffscreenCanvas, made at the size the terminal sends. Each
 * frame is posted as an ImageBitmap one animation frame after it was drawn,
 * once it has been committed; termpaper.invalidate() reports a frame drawn
 * outside requestAnimationFrame. A frame that cannot be sent (a tainted
 * canvas) is reported once per distinct error as _frame_error (spec 4.3), for
 * at most 16 distinct errors.
 */
const CANVAS_FRAMES = `
(() => {
  const api = window.termpaper;
  let resolveCanvas;
  api.canvas = new Promise((resolve) => { resolveCanvas = resolve; });
  let canvas = null;
  let scheduled = false;
  let drawn = false;
  const afterFrame = [];
  const reported = new Set();
  const raf = window.requestAnimationFrame.bind(window);
  function frameError(err) {
    const name = (err && err.name) || 'Error';
    const message = String((err && err.message) || err);
    const key = name + ': ' + message;
    if (reported.has(key) || reported.size >= 16) return; // at most 16 distinct errors
    reported.add(key);
    window.parent.postMessage({ type: 'termpaper', name: '_frame_error', data: { name, message } }, '*');
  }
  function sent() {
    for (const cb of afterFrame.splice(0)) {
      try { cb(); } catch (e) {}
    }
  }
  // A report runs after the page's own callbacks in its animation frame, so it
  // covers a frame drawn in that same animation frame too: while the page keeps
  // drawing, the report stays scheduled and every animation frame reports one.
  function report() {
    if (!drawn || !canvas) {
      scheduled = false;
      return;
    }
    drawn = false;
    raf(report);
    createImageBitmap(canvas).then((bitmap) => {
      try {
        window.parent.postMessage({ type: 'termpaper', name: '_frame', data: bitmap }, '*', [bitmap]);
      } catch (err) {
        frameError(err);
      }
      sent();
    }, (err) => {
      frameError(err);
      sent();
    });
  }
  function frame() {
    drawn = true;
    if (scheduled) return;
    scheduled = true;
    raf(report);
  }
  api.invalidate = frame;
  // Internal: run cb once the next frame has been posted (or has failed).
  api._afterFrame = (cb) => { afterFrame.push(cb); };
  window.requestAnimationFrame = (callback) => raf((time) => {
    try { callback(time); } finally { frame(); }
  });
  window.addEventListener('message', (event) => {
    const message = event.data || {};
    if (event.source !== window.parent || message.name !== '_canvas' || canvas) return;
    canvas = new OffscreenCanvas(message.data.width, message.data.height);
    resolveCanvas(canvas);
  });
})();
`;

/**
 * Blobs (spec 4.1): termpaper.blob(name) resolves with the current Blob for
 * name, or waits for its first delivery, and rejects once the canvas froze;
 * termpaper.on('blob', ({name, blob}) => …) hears every delivery.
 */
const CANVAS_BLOBS = `
(() => {
  const api = window.termpaper;
  const blobs = new Map();
  const waiting = new Map();
  let frozen = false;
  api.on('_blob', (data) => {
    if (!data || typeof data.name !== 'string') return;
    blobs.set(data.name, data.blob);
    const waiters = waiting.get(data.name) || [];
    waiting.delete(data.name);
    waiters.forEach((w) => w.resolve(data.blob));
    api._emit('blob', { name: data.name, blob: data.blob });
  });
  api.on('_frozen', () => {
    frozen = true;
    const waiters = [].concat(...waiting.values());
    waiting.clear();
    waiters.forEach((w) => w.reject(new Error('termpaper: the canvas froze before the blob arrived')));
  });
  api.blob = (name) => {
    if (blobs.has(name)) return Promise.resolve(blobs.get(name));
    if (frozen) return Promise.reject(new Error('termpaper: the canvas is frozen'));
    return new Promise((resolve, reject) => {
      const list = waiting.get(name) || [];
      list.push({ resolve, reject });
      waiting.set(name, list);
    });
  };
})();
`;

/**
 * Input (spec 3.2): each `_input` from the terminal, and each pointer event the
 * page claimed under first focus (RFC 7.4), becomes a real PointerEvent or
 * WheelEvent dispatched on the page's window, with clientX, clientY, offsetX
 * and offsetY all set to the canvas pixel. Pages listen on window.
 */
const CANVAS_INPUT = `
(() => {
  const api = window.termpaper;
  const TYPES = new Set(['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerenter', 'pointerleave', 'wheel']);
  // A pointer event the page claimed under first focus (RFC 7.4) is dispatched as an _input would be.
  const POINTER = { down: 'pointerdown', up: 'pointerup', cancel: 'pointercancel', move: 'pointermove', enter: 'pointerenter', leave: 'pointerleave' };
  api._domInput = (kind, ev) => dispatch({
    type: kind === 'w' ? 'wheel' : POINTER[ev.type], x: ev.x, y: ev.y, button: ev.button || 0, buttons: ev.buttons || 0,
    ctrlKey: !!ev.ctrl, altKey: !!ev.alt, shiftKey: !!ev.shift, metaKey: !!ev.meta,
    deltaX: ev.dx || 0, deltaY: ev.dy || 0, deltaMode: ev.mode || 0, pointerId: 1, pointerType: ev.pointerType || 'mouse',
  });
  api.on('_input', (d) => dispatch(d));
  function dispatch(d) {
    if (!d || !TYPES.has(d.type)) return;
    const init = {
      bubbles: d.type !== 'pointerenter' && d.type !== 'pointerleave',
      cancelable: true,
      clientX: d.x, clientY: d.y, screenX: d.x, screenY: d.y,
      button: d.button, buttons: d.buttons,
      ctrlKey: d.ctrlKey, altKey: d.altKey, shiftKey: !!d.shiftKey, metaKey: d.metaKey,
    };
    const event = d.type === 'wheel'
      ? new WheelEvent('wheel', Object.assign(init, { deltaX: d.deltaX, deltaY: d.deltaY, deltaMode: d.deltaMode }))
      : new PointerEvent(d.type, Object.assign(init, { pointerId: d.pointerId, pointerType: d.pointerType, isPrimary: true }));
    Object.defineProperty(event, 'offsetX', { value: d.x });
    Object.defineProperty(event, 'offsetY', { value: d.y });
    window.dispatchEvent(event);
  }
})();
`;

/**
 * drawHTML (spec 4.2): the HTML (and optional CSS), made well-formed XHTML
 * without its scripts, inside an SVG <foreignObject> of the given size, loaded
 * as an Image from a data: URL and drawn onto the page's canvas. A static
 * snapshot: no script runs, and fonts, images and stylesheets must be inline
 * data: URLs. A data: URL keeps the canvas origin-clean; an SVG drawn from a
 * blob: URL would taint it.
 */
const CANVAS_DRAW_HTML = `
(() => {
  const api = window.termpaper;
  function svgUrl(html, css, width, height) {
    const doc = document.implementation.createHTMLDocument('');
    doc.body.innerHTML = html;
    doc.body.querySelectorAll('script').forEach((s) => s.remove());
    const style = doc.createElement('style');
    style.textContent = 'body { margin: 0; }' + (css ? ' ' + css : '');
    doc.body.prepend(style);
    const body = new XMLSerializer().serializeToString(doc.body);
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height + '">' +
      '<foreignObject x="0" y="0" width="' + width + '" height="' + height + '">' + body + '</foreignObject></svg>';
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  api.drawHTML = (html, options) => api.canvas.then((canvas) => new Promise((resolve, reject) => {
    const o = options || {};
    const given = (v, fallback) => (v === undefined || v === null ? fallback : v);
    const x = given(o.x, 0);
    const y = given(o.y, 0);
    const width = given(o.width, canvas.width);
    const height = given(o.height, canvas.height);
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
      reject(new Error('termpaper.drawHTML: x, y, width and height must be finite numbers, the size above 0'));
      return;
    }
    const g = canvas.getContext('2d');
    if (!g) {
      reject(new Error('termpaper.drawHTML needs a 2D canvas'));
      return;
    }
    const image = new Image();
    // Let go of the image once drawn, or failed: held, WebKit keeps the SVG's document and its layout.
    image.onload = () => {
      g.drawImage(image, x, y, width, height);
      image.removeAttribute?.('src');
      api._afterFrame(resolve);
      api.invalidate();
    };
    image.onerror = () => {
      image.removeAttribute?.('src');
      reject(new Error('termpaper.drawHTML: the HTML could not be drawn'));
    };
    image.src = svgUrl(String(html), o.css, width, height);
  }));
})();
`;

export const CANVAS_RUNTIME = CANVAS_FRAMES + CANVAS_BLOBS + CANVAS_INPUT + CANVAS_DRAW_HTML;
