/**
 * Page render (spec 2.3): the host asks the frame's runtime to render itself
 * (RENDER_RUNTIME) and takes the ImageBitmap it posts. A runtime that does not
 * answer within 2 s (a wedged script) fails, and the policy falls back to a
 * screen capture; a bitmap it sends later, or one larger than asked for, is
 * closed.
 */
import { RENDER_TIMEOUT_MS, withTimeout } from './policy';
import type { Size, Still } from './still';

let nextRender = 1;

const isBitmap = (b: unknown): b is ImageBitmap =>
  !!b && typeof (b as ImageBitmap).width === 'number' && typeof (b as ImageBitmap).close === 'function';

export function pageRender(frame: HTMLIFrameElement, size: Size, timeoutMs = RENDER_TIMEOUT_MS): Promise<Still | null> {
  const target = frame.contentWindow;
  if (!target || !(size.width > 0) || !(size.height > 0)) return Promise.resolve(null);
  const id = nextRender++;
  const scale = window.devicePixelRatio || 1;
  // The page picks the bitmap's size: one larger than asked for (beyond a
  // pixel of rounding) is refused, so a page cannot make the renderer every
  // pane shares allocate, encode and decode a picture of any size.
  const fitsSize = (w: number, h: number) => w > 0 && h > 0 && w <= Math.ceil(size.width * scale) + 1 && h <= Math.ceil(size.height * scale) + 1;
  const fits = (b: ImageBitmap) => fitsSize(b.width, b.height);
  const answered = new Promise<Still | null>((resolve) => {
    // Kept after a timeout, so a late answer is heard and its bitmap closed;
    // dropped once answered, or once the frame no longer has this window.
    const onMessage = (event: MessageEvent) => {
      if (frame.contentWindow !== target) {
        window.removeEventListener('message', onMessage);
        resolve(null);
        return;
      }
      const d = event.data as { type?: unknown; name?: unknown; data?: { id?: unknown; bitmap?: unknown; png?: unknown; width?: unknown; height?: unknown } } | null;
      if (event.source !== target || d?.type !== 'termpaper' || d.name !== '_render_result' || d.data?.id !== id) return;
      window.removeEventListener('message', onMessage);
      // The page's PNG (the runtime's answer where it can encode one): no bitmap of the frame's is kept.
      const { png, width, height } = d.data;
      if (png instanceof Blob && typeof width === 'number' && typeof height === 'number') {
        return resolve(fitsSize(width, height) ? { png, width, height } : null);
      }
      const bitmap = d.data.bitmap;
      if (!isBitmap(bitmap)) return resolve(null);
      if (!fits(bitmap)) {
        bitmap.close();
        return resolve(null);
      }
      resolve({ bitmap, width: bitmap.width, height: bitmap.height });
    };
    window.addEventListener('message', onMessage);
  });
  target.postMessage({ name: '_render', data: { id, width: size.width, height: size.height, scale } }, '*');
  return withTimeout(answered, timeoutMs, (late) => late?.bitmap?.close());
}
