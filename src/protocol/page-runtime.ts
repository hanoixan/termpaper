export const TERMPAPER_RUNTIME = `
window.termpaper = (() => {
  const listeners = {};
  let escapeTrapped = true;

  window.addEventListener('message', (event) => {
    // Only the terminal speaks to the page; another page could post here too.
    if (event.source !== window.parent) return;
    const { name, data } = event.data || {};
    if (name === '_capture') {
      requestAnimationFrame(function() {
        var canvas = document.querySelector('canvas');
        var url = null;
        if (canvas) {
          try { url = canvas.toDataURL('image/png'); } catch(e) {}
        }
        window.parent.postMessage({ type: 'termpaper', name: '_capture_result', data: url }, '*');
      });
      return;
    }
    if (name && listeners[name]) {
      listeners[name].forEach(cb => cb(data));
    }
  });

  window.addEventListener('keydown', (event) => {
    if (escapeTrapped && event.key === 'Escape') {
      window.parent.postMessage({ type: 'termpaper', name: '_focus_release' }, '*');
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

  // Drag-and-drop file support
  var MAX_DROP_SIZE = 10 * 1024 * 1024; // 10 MB

  document.addEventListener('dragover', function(e) {
    e.preventDefault();
  });

  document.addEventListener('drop', function(e) {
    e.preventDefault();
    var files = e.dataTransfer && e.dataTransfer.files;
    if (!files || files.length === 0) return;

    for (var i = 0; i < files.length; i++) {
      (function(file) {
        if (file.size > MAX_DROP_SIZE) return;
        var reader = new FileReader();
        reader.onload = function() {
          var result = reader.result;
          var base64 = '';
          var commaIdx = result.indexOf(',');
          if (commaIdx !== -1) base64 = result.slice(commaIdx + 1);
          api.send('drop', {
            name: file.name,
            size: file.size,
            type: file.type || 'application/octet-stream',
            data: base64
          });
        };
        reader.readAsDataURL(file);
      })(files[i]);
    }
  });

  var api = {
    send(name, data) {
      window.parent.postMessage({ type: 'termpaper', name, data }, '*');
    },
    on(name, callback) {
      if (!listeners[name]) listeners[name] = [];
      listeners[name].push(callback);
    },
    off(name, callback) {
      if (listeners[name]) {
        listeners[name] = listeners[name].filter(cb => cb !== callback);
      }
    },
    trapEscape(enabled) {
      escapeTrapped = enabled;
    },
    // Internal: tell the page's own listeners (canvas runtime events such as 'blob').
    _emit(name, data) {
      (listeners[name] || []).slice().forEach((cb) => cb(data));
    },
  };
  return api;
})();
`;

/**
 * Canvas pages only (RFC 9.10, appendix B.3). termpaper.canvas is a Promise of
 * the page's own OffscreenCanvas, made at the size the terminal sends. Each
 * frame is posted as an ImageBitmap one animation frame after it was drawn,
 * once it has been committed; termpaper.invalidate() reports a frame drawn
 * outside requestAnimationFrame. A frame that cannot be sent (a tainted
 * canvas) is reported once per distinct error as _frame_error (spec 4.3).
 */
export const CANVAS_FRAMES = `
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
    if (reported.has(key)) return;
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
export const CANVAS_BLOBS = `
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
 * Input (spec 3.2): each `_input` from the terminal becomes a real PointerEvent
 * or WheelEvent dispatched on the page's window, with clientX, clientY,
 * offsetX and offsetY all set to the canvas pixel. Pages listen on window.
 */
export const CANVAS_INPUT = `
(() => {
  const api = window.termpaper;
  const TYPES = new Set(['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'pointerenter', 'pointerleave', 'wheel']);
  api.on('_input', (d) => {
    if (!d || !TYPES.has(d.type)) return;
    const init = {
      bubbles: d.type !== 'pointerenter' && d.type !== 'pointerleave',
      cancelable: true,
      clientX: d.x, clientY: d.y, screenX: d.x, screenY: d.y,
      button: d.button, buttons: d.buttons,
      ctrlKey: d.ctrlKey, altKey: d.altKey, metaKey: d.metaKey,
    };
    const event = d.type === 'wheel'
      ? new WheelEvent('wheel', Object.assign(init, { deltaX: d.deltaX, deltaY: d.deltaY, deltaMode: d.deltaMode }))
      : new PointerEvent(d.type, Object.assign(init, { pointerId: d.pointerId, pointerType: d.pointerType, isPrimary: true }));
    Object.defineProperty(event, 'offsetX', { value: d.x });
    Object.defineProperty(event, 'offsetY', { value: d.y });
    window.dispatchEvent(event);
  });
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
export const CANVAS_DRAW_HTML = `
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
    const x = o.x || 0;
    const y = o.y || 0;
    const width = o.width || canvas.width;
    const height = o.height || canvas.height;
    const g = canvas.getContext('2d');
    if (!g) {
      reject(new Error('termpaper.drawHTML needs a 2D canvas'));
      return;
    }
    const image = new Image();
    image.onload = () => {
      g.drawImage(image, x, y, width, height);
      api._afterFrame(resolve);
      api.invalidate();
    };
    image.onerror = () => reject(new Error('termpaper.drawHTML: the HTML could not be drawn'));
    image.src = svgUrl(String(html), o.css, width, height);
  }));
})();
`;

export const CANVAS_RUNTIME = CANVAS_FRAMES + CANVAS_BLOBS + CANVAS_INPUT + CANVAS_DRAW_HTML;
