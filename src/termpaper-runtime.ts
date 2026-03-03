export const TERMPAPER_RUNTIME = `
window.termpaper = (() => {
  const listeners = {};
  let escapeTrapped = true;

  window.addEventListener('message', (event) => {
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
  });

  return {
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
})();
`;
