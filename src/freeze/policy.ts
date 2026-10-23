/**
 * The freeze policy (spec 2.3, 2.5, 2.6): the setting picks the method tried
 * first, the other is the fallback, and both failing leaves an empty box.
 * Content never stays live.
 */
import type { Size, Still } from './still';

/** "Frozen Content Capture": Page render (the default) or Screen capture. */
export type CaptureMethod = 'page' | 'screen';

/** How long the frame's runtime has to answer a page render. */
export const RENDER_TIMEOUT_MS = 2000;
/** How long each screen capture call has (a hidden WebView2 controller never answers). */
export const CAPTURE_TIMEOUT_MS = 2000;
/** How long ended content that has not loaded yet is waited for before freezing. */
export const LOAD_WAIT_MS = 2000;

export type Capturer = (frame: HTMLIFrameElement, size: Size) => Promise<Still | null>;

export interface Capturers {
  page: Capturer;
  screen: Capturer;
}

/** The setting as stored: anything but 'screen' is page render. */
export function parseCaptureMethod(value: unknown): CaptureMethod {
  return value === 'screen' ? 'screen' : 'page';
}

/** @internal Exported for its tests. */
export function captureOrder(method: CaptureMethod): CaptureMethod[] {
  return method === 'screen' ? ['screen', 'page'] : ['page', 'screen'];
}

/** The promise's value, or null after `ms` or on a rejection; a value that comes later goes to `late`. */
export function withTimeout<T>(promise: Promise<T>, ms: number, late?: (value: T) => void): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      settled = true;
      resolve(null);
    }, ms);
    promise.then(
      (value) => {
        if (settled) {
          late?.(value);
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

/** The still by the setting's method, then the other; null when both fail. A capturer that throws has failed. */
export async function freezeWith(frame: HTMLIFrameElement, size: Size, method: CaptureMethod, capturers: Capturers): Promise<Still | null> {
  for (const which of captureOrder(method)) {
    let still: Still | null = null;
    try {
      still = await capturers[which](frame, size);
    } catch {
      still = null;
    }
    if (still) return still;
  }
  return null;
}
