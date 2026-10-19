/**
 * Page render (spec 2.3): the host asks the frame's runtime to render itself
 * (RENDER_RUNTIME) and takes the ImageBitmap it posts. A runtime that does not
 * answer within 2 s (a wedged script) fails, and the policy falls back to a
 * screen capture; a bitmap it sends later is closed.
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
  const answered = new Promise<Still | null>((resolve) => {
    // Kept after a timeout, so a late answer is heard and its bitmap closed;
    // dropped once answered, or once the frame no longer has this window.
    const onMessage = (event: MessageEvent) => {
      if (frame.contentWindow !== target) {
        window.removeEventListener('message', onMessage);
        resolve(null);
        return;
      }
      const d = event.data as { type?: unknown; name?: unknown; data?: { id?: unknown; bitmap?: unknown } } | null;
      if (event.source !== target || d?.type !== 'termpaper' || d.name !== '_render_result' || d.data?.id !== id) return;
      window.removeEventListener('message', onMessage);
      const bitmap = d.data.bitmap;
      resolve(isBitmap(bitmap) ? { bitmap, width: bitmap.width, height: bitmap.height } : null);
    };
    window.addEventListener('message', onMessage);
  });
  target.postMessage({ name: '_render', data: { id, width: size.width, height: size.height, scale: window.devicePixelRatio || 1 } }, '*');
  return withTimeout(answered, timeoutMs, (late) => late?.bitmap.close());
}
