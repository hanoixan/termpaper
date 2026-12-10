// Termpaper's page runtime: canvas-blobs (RFC Page Runtime), built into a string by vite/runtime-string.ts.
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
