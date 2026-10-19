/**
 * Screen capture (spec 2.3, 2.4): Rust captures the frame from the webview
 * with alpha (src-tauri/src/capture.rs), with everything but the target
 * frames hidden for the call. Frames ending together share one capture. A
 * frame Termpaper does not show (scrolled out, inactive tab) cannot be
 * captured: on Windows it is paused through DevTools and captured when it is
 * next shown whole; elsewhere this method fails and the policy falls back.
 * Each call to Rust has CAPTURE_TIMEOUT_MS: a hidden WebView2 controller never answers.
 */
import { invoke } from '@tauri-apps/api/core';
import { CAPTURE_TIMEOUT_MS, withTimeout } from './policy';
import type { Size, Still } from './still';

export interface CaptureRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What Rust captured: a PNG (Base64) of the window's area x, y, width × height, in CSS pixels. */
export interface CaptureArea extends CaptureRect {
  png: string;
}

export interface CaptureInfo {
  supported: boolean;
  /** How an off-screen frame is handled: paused and captured later (Windows), or not at all. */
  offScreen: 'pause' | 'none';
}

/** On <html> while Rust captures: everything but the targets is hidden. */
export const CAPTURE_CLASS = 'termpaper-capturing';
/** On each frame being captured. */
export const CAPTURE_TARGET = 'data-termpaper-capture';
/** Names a frame for the Windows pause (DOM.querySelector). */
export const FREEZE_ATTR = 'data-termpaper-freeze';

export interface ScreenBackend {
  info(): Promise<CaptureInfo>;
  /** Hides all but the targets, captures `rect`, shows them again. */
  capture(rect: CaptureRect): Promise<CaptureArea>;
  /** Windows: stop a frame's media, audio, animations and timers (spec 2.4). */
  pause(selector: string): Promise<void>;
  /** The part of `area` under `rect`, as a still. */
  cut(area: CaptureArea, rect: CaptureRect): Promise<Still>;
}

export const tauriBackend: ScreenBackend = {
  info: () => invoke<CaptureInfo>('capture_info'),
  capture: (rect) => invoke<CaptureArea>('capture_region', { rect }),
  pause: (selector) => invoke<void>('pause_frame', { selector }),
  cut: async (area, rect) => {
    const bytes = Uint8Array.from(atob(area.png), (c) => c.charCodeAt(0));
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    const scale = image.width / area.width;
    const sx = Math.round((rect.x - area.x) * scale);
    const sy = Math.round((rect.y - area.y) * scale);
    const sw = Math.max(1, Math.round(rect.width * scale));
    const sh = Math.max(1, Math.round(rect.height * scale));
    const bitmap = await createImageBitmap(image, sx, sy, sw, sh);
    image.close();
    return { bitmap, width: sw, height: sh };
  },
};

const CAPTURE_CSS = `html.${CAPTURE_CLASS}, html.${CAPTURE_CLASS} body { background: transparent !important; }
html.${CAPTURE_CLASS} body * { visibility: hidden !important; }
html.${CAPTURE_CLASS} iframe[${CAPTURE_TARGET}] { visibility: visible !important; }`;

/** The rule that hides all but the targets, once per document. */
export function ensureCaptureStyle(doc: Document = document): void {
  if (doc.getElementById('termpaper-capture-style')) return;
  const style = doc.createElement('style');
  style.id = 'termpaper-capture-style';
  style.textContent = CAPTURE_CSS;
  doc.head.appendChild(style);
}

/** Whether the whole frame lies inside its pane's screen and the window, so a capture holds all of it. */
export function fullyShown(frame: CaptureRect, screen: CaptureRect, view: { width: number; height: number }): boolean {
  if (frame.width <= 0 || frame.height <= 0) return false;
  const left = Math.max(screen.x, 0) - 0.5;
  const top = Math.max(screen.y, 0) - 0.5;
  const right = Math.min(screen.x + screen.width, view.width) + 0.5;
  const bottom = Math.min(screen.y + screen.height, view.height) + 0.5;
  return frame.x >= left && frame.y >= top && frame.x + frame.width <= right && frame.y + frame.height <= bottom;
}

/** Whether the frame is no larger than its pane's screen, so scrolling could ever show it whole. */
export function fitsIn(frame: CaptureRect, screen: CaptureRect): boolean {
  return frame.width <= screen.width + 0.5 && frame.height <= screen.height + 0.5;
}

export interface ShownHooks {
  /** Whether the frame can be captured whole now. */
  shown(frame: HTMLIFrameElement): boolean;
  /** Whether it could ever be: a frame larger than its pane never is, and is not paused to wait for it. */
  fits(frame: HTMLIFrameElement): boolean;
  /** Resolves when it may have become so; never times out (spec 2.3). */
  whenShown(frame: HTMLIFrameElement): Promise<void>;
}

const rectOf = (el: Element): CaptureRect => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
};

export const domHooks: ShownHooks = {
  shown: (frame) => {
    const screen = frame.closest('.xterm-screen');
    return !!screen && !document.hidden && fullyShown(rectOf(frame), rectOf(screen), { width: innerWidth, height: innerHeight });
  },
  fits: (frame) => {
    const screen = frame.closest('.xterm-screen');
    return !!screen && fitsIn(rectOf(frame), rectOf(screen));
  },
  whenShown: (frame) => new Promise<void>((resolve) => {
    // Any change in how much of the frame is visible (scrolling, a tab shown, a resize) may make it whole.
    const observer = new IntersectionObserver(() => {
      if (domHooks.shown(frame) || !frame.isConnected) {
        observer.disconnect();
        resolve();
      }
    }, { threshold: [0, 0.25, 0.5, 0.75, 0.99, 1] });
    observer.observe(frame);
  }),
};

let nextFreeze = 1;

const union = (rects: CaptureRect[]): CaptureRect => {
  const x = Math.min(...rects.map((r) => r.x));
  const y = Math.min(...rects.map((r) => r.y));
  const right = Math.max(...rects.map((r) => r.x + r.width));
  const bottom = Math.max(...rects.map((r) => r.y + r.height));
  return { x, y, width: right - x, height: bottom - y };
};

const showAgain = () => document.documentElement.classList.remove(CAPTURE_CLASS);

export class ScreenCapture {
  private platform: Promise<CaptureInfo> | null = null;
  private batch: { rects: Map<HTMLIFrameElement, CaptureRect>; done: Promise<CaptureArea | null> } | null = null;

  constructor(private readonly backend: ScreenBackend = tauriBackend, private readonly hooks: ShownHooks = domHooks) {}

  async capture(frame: HTMLIFrameElement, _size: Size): Promise<Still | null> {
    const info = await this.info();
    if (!info.supported) return null;
    if (!this.hooks.shown(frame)) {
      // Paused content waits to be shown whole; one larger than its pane never would be, and would stay live.
      if (info.offScreen !== 'pause' || !this.hooks.fits(frame)) return null;
      const name = String(nextFreeze++);
      frame.setAttribute(FREEZE_ATTR, name);
      const paused = await withTimeout(
        this.backend.pause(`iframe[${FREEZE_ATTR}="${name}"]`).then(() => true, (err) => {
          console.warn('[freeze] pause_frame failed:', err);
          return false;
        }),
        CAPTURE_TIMEOUT_MS,
      );
      if (!paused) return null;
      await this.hooks.whenShown(frame);
      if (!frame.isConnected || !this.hooks.shown(frame)) return null;
    }
    return this.shoot(frame);
  }

  private info(): Promise<CaptureInfo> {
    const unsupported = (): CaptureInfo => ({ supported: false, offScreen: 'none' });
    this.platform ??= withTimeout(this.backend.info(), CAPTURE_TIMEOUT_MS).then((info) => info ?? unsupported(), unsupported);
    return this.platform;
  }

  /** Frames asked for in the same task share one capture of their union. */
  private async shoot(frame: HTMLIFrameElement): Promise<Still | null> {
    const rect = rectOf(frame);
    if (!this.batch) {
      const rects = new Map<HTMLIFrameElement, CaptureRect>();
      const done = new Promise<void>((resolve) => setTimeout(resolve, 0)).then(() => this.flush(rects));
      this.batch = { rects, done };
    }
    const batch = this.batch;
    batch.rects.set(frame, rect);
    const area = await batch.done;
    if (!area) return null;
    try {
      return await this.backend.cut(area, rect);
    } catch {
      return null;
    }
  }

  private async flush(rects: Map<HTMLIFrameElement, CaptureRect>): Promise<CaptureArea | null> {
    if (this.batch?.rects === rects) this.batch = null;
    ensureCaptureStyle();
    const frames = [...rects.keys()];
    for (const f of frames) f.setAttribute(CAPTURE_TARGET, '');
    try {
      const captured = this.backend.capture(union([...rects.values()])).catch((err) => {
        console.warn('[freeze] capture_region failed:', err);
        throw err;
      });
      // A late capture is dropped (a PNG string holds nothing to close); the window is shown again in case Rust hid it late.
      return await withTimeout(captured, CAPTURE_TIMEOUT_MS, showAgain);
    } finally {
      // Shown again whatever happened: Rust may have hidden the window and then failed or hung (review focus 5).
      showAgain();
      for (const f of frames) f.removeAttribute(CAPTURE_TARGET);
    }
  }
}
