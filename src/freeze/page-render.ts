/**
 * Page render (spec 2.3): the host asks the frame's runtime to render itself
 * (RENDER_RUNTIME) and takes the ImageBitmap it posts. A runtime that does not
 * answer within 2 s (a wedged script) fails, and the policy falls back to a
 * screen capture; a bitmap it sends later, or one larger than asked for, is
 * closed. A still kept is acknowledged (_render_done), and only then does the
 * page let go of its drawing, which a screen capture would need.
 */
import { RENDER_TIMEOUT_MS, withTimeout } from './policy';
import type { Size, Still } from './still';

let nextRender = 1;

const isBitmap = (b: unknown): b is ImageBitmap =>
  !!b && typeof (b as ImageBitmap).width === 'number' && typeof (b as ImageBitmap).close === 'function';

/** `live`: a snapshot of a page that goes on running (a `tn` item's tint, RFC 8.4): it keeps its drawing. */
export function pageRender(frame: HTMLIFrameElement, size: Size, timeoutMs = RENDER_TIMEOUT_MS, live = false): Promise<Still | null> {
  const target = frame.contentWindow;
  if (!target || !(size.width > 0) || !(size.height > 0)) return Promise.resolve(null);
  const id = nextRender++;
  const scale = window.devicePixelRatio || 1;
  // The page picks the bitmap's size: one larger than asked for (beyond a
  // pixel of rounding) is refused, so a page cannot make the renderer every
  // pane shares allocate, encode and decode a picture of any size.
  const fits = (b: ImageBitmap) => b.width <= Math.ceil(size.width * scale) + 1 && b.height <= Math.ceil(size.height * scale) + 1;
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
      if (!isBitmap(bitmap)) return resolve(null);
      if (!fits(bitmap)) {
        bitmap.close();
        return resolve(null);
      }
      resolve({ bitmap, width: bitmap.width, height: bitmap.height });
    };
    window.addEventListener('message', onMessage);
  });
  // A slice (RFC 8.5) is rendered from `top` CSS px down the page.
  target.postMessage({ name: '_render', data: { id, width: size.width, height: size.height, scale, ...(size.top ? { top: size.top } : {}) } }, '*');
  return withTimeout(answered, timeoutMs, (late) => late?.bitmap.close()).then((still) => {
    // Kept: the page may let go of its drawing now (RENDER_RUNTIME). A late or refused answer gets no word,
    // and the page keeps its drawing for the screen capture the policy falls back to.
    if (still && !live) {
      try {
        target.postMessage({ name: '_render_done', data: { id } }, '*');
      } catch { /* the frame is gone */ }
    }
    return still;
  });
}
