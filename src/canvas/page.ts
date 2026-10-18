import { CANVAS_RUNTIME, TERMPAPER_RUNTIME } from '../protocol/page-runtime';
import type { PageHandle } from './host';

/** The content policy of line feed content, plus media and workers from data: and blob: (RFC 9.10, 11). */
export const CANVAS_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; connect-src 'none'";

export function canvasDocument(html: string): string {
  return `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${CANVAS_POLICY}">` +
    `<script>${TERMPAPER_RUNTIME}${CANVAS_RUNTIME}</script></head><body>${html}</body></html>`;
}

const isBitmap = (data: unknown): data is ImageBitmap => typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap;

/**
 * A canvas page (spec 4.1, 4.2): a sandboxed iframe in `layer`, full size and
 * invisible but on screen, so the webview does not throttle it. With `transfer`,
 * it hands the page an OffscreenCanvas whose frames appear in a placeholder
 * canvas here; otherwise the page makes its own and posts ImageBitmap frames.
 */
export function createIframePage(html: string, width: number, height: number, layer: HTMLElement, transfer = true): PageHandle {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  // Enforced on every document the frame ever loads: the page cannot navigate
  // itself to one without the policy and reach the network (RFC 11).
  iframe.setAttribute('csp', CANVAS_POLICY);
  Object.assign(iframe.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', border: '0' });
  iframe.srcdoc = canvasDocument(html);
  layer.appendChild(iframe);

  const placeholder = document.createElement('canvas');
  placeholder.width = width;
  placeholder.height = height;
  let source: TexImageSource | null = null;
  let bitmap: ImageBitmap | null = null;

  iframe.addEventListener('load', () => {
    let offscreen: OffscreenCanvas | null = null;
    if (transfer) {
      try {
        offscreen = placeholder.transferControlToOffscreen();
      } catch {
        offscreen = null;
      }
    }
    if (offscreen) {
      source = placeholder;
      iframe.contentWindow?.postMessage({ name: '_canvas', data: offscreen }, '*', [offscreen]);
    } else {
      iframe.contentWindow?.postMessage({ name: '_canvas', data: { width, height } }, '*');
    }
  }, { once: true });

  return {
    get window() {
      return iframe.contentWindow;
    },
    get source() {
      return source;
    },
    post: (message) => iframe.contentWindow?.postMessage(message, '*'),
    frame: (data) => {
      if (!isBitmap(data)) return;
      bitmap?.close();
      bitmap = data;
      source = data;
    },
    snapshot: async () => {
      if (bitmap) {
        const still = bitmap;
        bitmap = null;
        return still;
      }
      try {
        return source ? await createImageBitmap(source as ImageBitmapSource) : null;
      } catch {
        return null;
      }
    },
    destroy: () => {
      iframe.remove();
      bitmap?.close();
      bitmap = null;
    },
  };
}
