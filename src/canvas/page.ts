import { FRAME_ALLOW } from '../audio/policy';
import { notePageMade } from '../renderer-health';
import { CANVAS_RUNTIME, TERMPAPER_RUNTIME } from '../protocol/page-runtime';
import type { PageHandle } from './host';
import { expectFrameFocus } from '../frame-focus';
import { FRAME_COLOR_SCHEME_META, frameColorScheme } from '../theme';

/**
 * The content policy of line feed content, plus media and workers from data: and blob: (RFC 9.10, 11).
 * @internal Exported for its tests.
 */
export const CANVAS_POLICY =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; connect-src 'none'";

/** @internal Exported for its tests. */
export function canvasDocument(html: string): string {
  return `<!DOCTYPE html><html><head><meta http-equiv="Content-Security-Policy" content="${CANVAS_POLICY}">${FRAME_COLOR_SCHEME_META}` +
    `<script>${TERMPAPER_RUNTIME}${CANVAS_RUNTIME}</script></head><body>${html}</body></html>`;
}

/**
 * The pages' layer is opacity 0. WebView2 (Chromium) decides again whether a
 * cross-origin frame is hidden, and so throttled, when its geometry changes:
 * under the layer's opacity 0 a restyled frame then counts as hidden and gets
 * 0-1 animation frames a second (measured on the GPU self-test after disarm).
 * A frame inserted at full size is counted visible and keeps its rate; showing
 * the layer at this opacity, which draws nothing visible, for two animation
 * frames after a restyle leaves the frame counted visible again.
 */
const WAKE_OPACITY = '0.004';

const isBitmap = (data: unknown): data is ImageBitmap => typeof ImageBitmap !== 'undefined' && data instanceof ImageBitmap;

/**
 * A canvas page (spec 4.1, 4.2): a sandboxed iframe in `layer`, full size and
 * invisible but on screen, so the webview does not throttle it. The page draws
 * into its own OffscreenCanvas and posts each frame as an ImageBitmap. The
 * terminal never transfers a canvas to the page: WebView2 runs sandboxed
 * iframes out of process (IsolateSandboxedIframes) and kills a page's renderer
 * when handed one.
 *
 * Each frame is copied into `surface`, which the compositor samples: WebGL
 * ignores UNPACK_PREMULTIPLY_ALPHA_WEBGL for an ImageBitmap, and Chromium's
 * are premultiplied, so uploaded as is their half-transparent pixels would be
 * premultiplied twice. A canvas is uploaded with straight alpha.
 */
export function createIframePage(html: string, width: number, height: number, layer: HTMLElement): PageHandle {
  const iframe = document.createElement('iframe');
  notePageMade();
  iframe.setAttribute('sandbox', 'allow-scripts');
  // Enforced on every document the frame ever loads: the page cannot navigate
  // itself to one without the policy and reach the network (RFC 11).
  iframe.setAttribute('csp', CANVAS_POLICY);
  // Silent until a trusted click lands in the page itself (spec 4.4). Set before
  // the frame loads: changing it later takes a reload.
  iframe.setAttribute('allow', FRAME_ALLOW);
  // Pointer input reaches the page through the terminal's screen (input.ts), never the frame itself.
  Object.assign(iframe.style, { position: 'absolute', inset: '0', width: '100%', height: '100%', border: '0', pointerEvents: 'none' });
  // In the window's mode (theme.ts): a page that follows prefers-color-scheme matches it.
  frameColorScheme(iframe);
  iframe.srcdoc = canvasDocument(html);
  layer.appendChild(iframe);

  // Never attached to the document; null until the page's first frame.
  const surface = document.createElement('canvas');
  surface.width = width;
  surface.height = height;
  let drawn = false;
  // After the first, frames are copied once an animation frame, the last one only: a page sends one each of
  // its own animation frames, and while the app's page is busy they pile up in its message queue, each a
  // copy into the surface. Coalesced, a backlog costs a close each (nine_canvases in three windows at
  // once kept the windows' pages seconds behind, 2026-11-12: replies late, the bridge unanswered).
  let pending: ImageBitmap | null = null;
  /** The pending frame's `shown` (PageHandle.frame). */
  let pendingShown: (() => void) | undefined;
  let copyScheduled = false;

  // A frame still on its initial about:blank drops messages: hold them until
  // the page's document has loaded, then send them after _canvas, in order
  // (a program sends cv and then bl or x at once; review focus 2).
  let loaded = false;
  const queued: unknown[] = [];
  // What the queue holds, `_blob` left out (RFC 3.8): past PAGE_QUEUE_MESSAGES or PAGE_QUEUE_BYTES the
  // pane stops reading output until the page loads (CanvasHost.room). Blobs are never counted or dropped.
  const backlog = { messages: 0, bytes: 0 };
  let markLoaded!: () => void;
  const loadedPromise = new Promise<void>((resolve) => { markLoaded = resolve; });
  // Sound (spec 4.4): while the page's icon is shown, the invisible frame sits
  // exactly under it, so the user's click lands in the page itself. It is
  // restyled, never moved in the DOM: moving a frame reloads it.
  let restore: string | null = null;
  const send = (message: unknown, bytes = 0) => {
    if (loaded) {
      iframe.contentWindow?.postMessage(message, '*');
      return;
    }
    queued.push(message);
    if ((message as { name?: unknown } | null)?.name === '_blob') return;
    backlog.messages++;
    backlog.bytes += bytes;
  };
  const settleLayer = () => {
    if (!layer.querySelector('iframe[data-armed]')) layer.style.zIndex = '';
  };
  /** After the frame is restyled back to full size: keep the webview from throttling it (WAKE_OPACITY). */
  const wakeLayer = () => {
    const before = layer.style.opacity;
    if (before === WAKE_OPACITY) return; // a wake under way restores the opacity
    layer.style.opacity = WAKE_OPACITY;
    requestAnimationFrame(() => requestAnimationFrame(() => {
      if (layer.style.opacity === WAKE_OPACITY) layer.style.opacity = before;
    }));
  };
  /** A frame into the surface the compositor samples, the bitmap closed. */
  const copy = (data: ImageBitmap) => {
    // A page that resizes its canvas resizes what is sampled.
    if (surface.width !== data.width || surface.height !== data.height) {
      surface.width = data.width;
      surface.height = data.height;
    }
    const g = surface.getContext('2d');
    if (g) {
      g.clearRect(0, 0, surface.width, surface.height);
      g.drawImage(data, 0, 0);
      drawn = true;
    }
    data.close();
  };
  const copyPending = () => {
    copyScheduled = false;
    const data = pending;
    const shown = pendingShown;
    pending = null;
    pendingShown = undefined;
    if (!data) return;
    copy(data);
    shown?.();
  };
  iframe.addEventListener('load', () => {
    loaded = true;
    iframe.contentWindow?.postMessage({ name: '_canvas', data: { width, height } }, '*');
    for (const message of queued.splice(0)) iframe.contentWindow?.postMessage(message, '*');
    backlog.messages = backlog.bytes = 0;
    markLoaded();
  }, { once: true });

  return {
    get window() {
      return iframe.contentWindow;
    },
    get source() {
      return drawn ? surface : null;
    },
    get element() {
      return iframe;
    },
    loaded: loadedPromise,
    backlog,
    // The layer is transparent, not hidden, so the frame can take focus; keys
    // then arrive as the browser's own KeyboardEvents, with IME (spec 3.3).
    focus: (regrant?: () => void) => {
      expectFrameFocus(iframe, regrant);
      iframe.focus();
      iframe.contentWindow?.focus();
    },
    post: send,
    arm: (icon) => {
      if (restore === null) {
        restore = iframe.style.cssText;
        iframe.dataset.armed = '';
        send({ name: '_audio_arm', data: { fill: true } });
      }
      Object.assign(iframe.style, {
        position: 'fixed', inset: 'auto',
        left: `${icon.left}px`, top: `${icon.top}px`,
        width: `${icon.right - icon.left}px`, height: `${icon.bottom - icon.top}px`,
        pointerEvents: 'auto', zIndex: '2147483647',
      });
      layer.style.zIndex = '2147483647';
    },
    disarm: () => {
      if (restore === null) return;
      iframe.style.cssText = restore;
      restore = null;
      delete iframe.dataset.armed;
      settleLayer();
      wakeLayer();
      send({ name: '_audio_disarm' });
    },
    frame: (data, shown) => {
      if (!isBitmap(data)) return;
      // The first at once: the canvas has something to show (a freeze waits for it, CanvasHost).
      if (!drawn) {
        copy(data);
        shown?.();
        return;
      }
      pending?.close();
      pending = data;
      pendingShown = shown;
      if (copyScheduled) return;
      copyScheduled = true;
      requestAnimationFrame(copyPending);
    },
    snapshot: async () => {
      copyPending();
      if (!drawn) return null;
      const still = document.createElement('canvas');
      still.width = surface.width;
      still.height = surface.height;
      const g = still.getContext('2d');
      if (!g) return null;
      g.drawImage(surface, 0, 0);
      return still;
    },
    destroy: () => {
      pending?.close();
      pending = null;
      pendingShown = undefined;
      queued.length = 0;
      backlog.messages = backlog.bytes = 0;
      iframe.remove();
      settleLayer();
      // Frees the backing store now, not at garbage collection.
      surface.width = surface.height = 0;
    },
  };
}
