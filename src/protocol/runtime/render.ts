// Termpaper's page runtime: render (RFC Page Runtime), built into a string by vite/runtime-string.ts.
(() => {
  const WEBGL = ['webgl', 'webgl2', 'experimental-webgl'];
  const getContext = HTMLCanvasElement.prototype.getContext;
  const glContexts = new Set<WebGLRenderingContext | WebGL2RenderingContext>();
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
    const position = (cs.getPropertyValue('object-position') || '50% 50%').trim().split(/\s+/);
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
    const root = document.documentElement.cloneNode(true) as HTMLElement;
    const live = [document.documentElement, ...document.documentElement.querySelectorAll('*')];
    const copy = [root, ...root.querySelectorAll('*')];
    for (let i = 0; i < live.length; i++) {
      const el = live[i] as any;
      const out = copy[i] as any;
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
