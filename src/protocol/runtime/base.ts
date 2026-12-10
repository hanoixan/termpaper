// Termpaper's page runtime: base (RFC Page Runtime), built into a string by vite/runtime-string.ts.
window.termpaper = (() => {
  // The page going (its frame removed): every animation stopped first. WebKit keeps a removed frame's
  // document alive when a running CSS animation's style was read by script (getComputedStyle,
  // getAnimations: the page render does, a page's own script may): its window, render tree and WebGL
  // contexts, a frame. Stopped before the frame goes, nothing is kept (measured by churning frames with
  // running animations, with and without the stop at pagehide; reference/designs/webkit-iframe-leaks.md).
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
    let el = event.target as Node | null;
    while (el && el.nodeType !== 1) el = el.parentNode;
    if (!el || (el as Element).closest('[draggable="true"]') === null) event.preventDefault();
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
    let el = event.target as Node | null;
    while (el && el.nodeType !== 1) el = el.parentNode;
    const link = el && (el as Element).closest('a, area');
    if (!link) return;
    const href = link.getAttribute('href') ?? link.getAttribute('xlink:href');
    if (href === null) return;
    const bare = href.replace(/[\u0000-\u0020]/g, '');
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
  var MAX_DROP_SIZE = __MAX_DROP_BYTES__;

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
    var active = document.activeElement as HTMLInputElement | HTMLTextAreaElement | null;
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
          var result = reader.result as string;
          var base64 = '';
          var commaIdx = result.indexOf(',');
          if (commaIdx !== -1) base64 = result.slice(commaIdx + 1);
          window.parent.postMessage({ type: 'termpaper', name: '@drop', data: {
            name: (file as File).name,
            size: file.size,
            type: file.type || 'application/octet-stream',
            data: base64
          } }, '*');
        };
        reader.readAsDataURL(file);
      })(files[i]);
    }
  }

  var api: any = {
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
