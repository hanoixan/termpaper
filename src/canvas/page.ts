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
 * invisible but on screen, so the webview does not throttle it. The page draws
 * into its own OffscreenCanvas and posts each frame as an ImageBitmap; the
 * latest one is what the compositor samples. The terminal never transfers a
 * canvas to the page: WebView2 runs sandboxed iframes out of process
 * (IsolateSandboxedIframes) and kills a page's renderer when handed one.
 */
export function createIframePage(html: string, width: number, height: number, layer: HTMLElement): PageHandle {
  const iframe = document.createElement('iframe');
  iframe.setAttribute('sandbox', 'allow-scripts');
  // Enforced on every document the frame ever loads: the page cannot navigate
  // itself to one without the policy and reach the network (RFC 11).
  iframe.setAttribute('csp', CANVAS_POLICY);
  Object.assign(iframe.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', border: '0' });
  iframe.srcdoc = canvasDocument(html);
  layer.appendChild(iframe);

  // The latest frame, sampled by the compositor; `bitmap` is it while this page
  // still owns it, and null once a snapshot has taken it.
  let source: ImageBitmap | null = null;
  let bitmap: ImageBitmap | null = null;

  iframe.addEventListener('load', () => {
    iframe.contentWindow?.postMessage({ name: '_canvas', data: { width, height } }, '*');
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
      const still = bitmap;
      bitmap = null;
      return still;
    },
    destroy: () => {
      iframe.remove();
      bitmap?.close();
      bitmap = null;
    },
  };
}
