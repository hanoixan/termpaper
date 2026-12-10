// Termpaper's page runtime: line-feed-size (RFC Page Runtime), built into a string by vite/runtime-string.ts.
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
