import { nextFrames, readCanvasPixels } from './pixels';
import type { SceneResult } from './index';

const PAGE = `<!DOCTYPE html><html><body><script>
let canvas = null, fallback = false, n = 0;
window.addEventListener('message', (e) => {
  const m = e.data || {};
  if (m.name !== '_canvas' || canvas) return;
  if (typeof OffscreenCanvas !== 'undefined' && m.data instanceof OffscreenCanvas) canvas = m.data;
  else { canvas = new OffscreenCanvas(m.data.width, m.data.height); fallback = true; }
  const g = canvas.getContext('2d');
  const draw = () => {
    n++;
    g.fillStyle = 'rgb(' + (64 + n % 128) + ',200,40)';
    g.fillRect(0, 0, canvas.width, canvas.height);
    requestAnimationFrame(() => {
      if (!fallback) { parent.postMessage({ type: 'termpaper', name: '_frame' }, '*'); draw(); return; }
      createImageBitmap(canvas).then((b) => {
        parent.postMessage({ type: 'termpaper', name: '_frame', data: b }, '*', [b]);
        draw();
      });
    });
  };
  draw();
});
</script></body></html>`;

interface Measure { fps: number; pixel: number[] }

async function measure(mode: 'transfer' | 'bitmap'): Promise<Measure> {
  // Same placement as the canvas host (spec 4.1): full size, in the viewport, invisible.
  const layer = document.createElement('div');
  Object.assign(layer.style, { position: 'fixed', inset: '0', opacity: '0', pointerEvents: 'none' });
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  Object.assign(frame.style, { width: '100%', height: '100%', border: '0' });
  frame.srcdoc = PAGE;
  layer.appendChild(frame);
  document.body.appendChild(layer);

  const placeholder = document.createElement('canvas');
  placeholder.width = 64;
  placeholder.height = 64;
  let frames = 0;
  let bitmap: ImageBitmap | null = null;
  const onMessage = (e: MessageEvent) => {
    if (e.source !== frame.contentWindow || e.data?.name !== '_frame') return;
    frames++;
    if (e.data.data instanceof ImageBitmap) {
      bitmap?.close();
      bitmap = e.data.data;
    }
  };
  window.addEventListener('message', onMessage);
  await new Promise((r) => frame.addEventListener('load', r, { once: true }));
  if (mode === 'transfer') {
    const offscreen = placeholder.transferControlToOffscreen();
    frame.contentWindow!.postMessage({ name: '_canvas', data: offscreen }, '*', [offscreen]);
  } else {
    frame.contentWindow!.postMessage({ name: '_canvas', data: { width: 64, height: 64 } }, '*');
  }
  await new Promise((r) => setTimeout(r, 300));
  frames = 0;
  await new Promise((r) => setTimeout(r, 1000));
  const fps = frames;
  await nextFrames(2);
  let pixel: number[];
  if (mode === 'transfer') {
    pixel = [...readCanvasPixels(placeholder, 32, 32, 1, 1)];
  } else {
    const copy = document.createElement('canvas');
    copy.width = 64;
    copy.height = 64;
    if (bitmap) copy.getContext('2d')!.drawImage(bitmap, 0, 0);
    pixel = [...readCanvasPixels(copy, 32, 32, 1, 1)];
  }
  window.removeEventListener('message', onMessage);
  layer.remove();
  return { fps, pixel };
}

/** Can a hidden sandboxed page hand over frames at display rate (spec 6.2, D4, D5)? */
export async function probeFrameTransport(): Promise<SceneResult> {
  const transfer = await measure('transfer').catch((e) => ({ fps: 0, pixel: [0, 0, 0, 0], error: String(e) }));
  const bitmap = await measure('bitmap').catch((e) => ({ fps: 0, pixel: [0, 0, 0, 0], error: String(e) }));
  const works = (m: Measure) => m.fps >= 50 && m.pixel[1] === 200;
  return {
    name: 'probeFrameTransport',
    passed: works(transfer) || works(bitmap),
    detail: `transfer: ${transfer.fps} fps, pixel ${transfer.pixel} (${works(transfer) ? 'ok' : 'FAIL'}); ` +
      `bitmap: ${bitmap.fps} fps, pixel ${bitmap.pixel} (${works(bitmap) ? 'ok' : 'FAIL'})`,
  };
}
