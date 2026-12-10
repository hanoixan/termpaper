// Termpaper's page runtime: canvas-frames (RFC Page Runtime), built into a string by vite/runtime-string.ts.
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
