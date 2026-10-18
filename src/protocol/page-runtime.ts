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
    }
  };
  return api;
})();
`;

/**
 * Canvas pages only (RFC 9.10, appendix B.3). termpaper.canvas is a Promise of
 * the page's OffscreenCanvas: transferred by the terminal, or the page's own
 * on the fallback path. Each frame is reported one animation frame after it
 * was drawn, once it has been committed; termpaper.invalidate() reports a
 * frame drawn outside requestAnimationFrame.
 */
export const CANVAS_RUNTIME = `
(() => {
  const api = window.termpaper;
  let resolveCanvas;
  api.canvas = new Promise((resolve) => { resolveCanvas = resolve; });
  let canvas = null;
  let fallback = false;
  let scheduled = false;
  let drawn = false;
  const raf = window.requestAnimationFrame.bind(window);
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
    if (!fallback) {
      window.parent.postMessage({ type: 'termpaper', name: '_frame' }, '*');
      return;
    }
    createImageBitmap(canvas).then((bitmap) => {
      window.parent.postMessage({ type: 'termpaper', name: '_frame', data: bitmap }, '*', [bitmap]);
    }, () => {});
  }
  function frame() {
    drawn = true;
    if (scheduled) return;
    scheduled = true;
    raf(report);
  }
  api.invalidate = frame;
  window.requestAnimationFrame = (callback) => raf((time) => {
    try { callback(time); } finally { frame(); }
  });
  window.addEventListener('message', (event) => {
    const message = event.data || {};
    if (event.source !== window.parent || message.name !== '_canvas' || canvas) return;
    if (typeof OffscreenCanvas !== 'undefined' && message.data instanceof OffscreenCanvas) {
      canvas = message.data;
    } else {
      canvas = new OffscreenCanvas(message.data.width, message.data.height);
      fallback = true;
    }
    resolveCanvas(canvas);
  });
})();
`;
