// Termpaper's page runtime: canvas-draw-html (RFC Page Runtime), built into a string by vite/runtime-string.ts.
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
