import { vi } from 'vitest';
import { CANVAS_RUNTIME, TERMPAPER_RUNTIME } from '../../src/protocol/page-runtime';

export const flush = () => new Promise((r) => setTimeout(r, 0));

export interface RuntimeFrame {
  win: any;
  frame: HTMLIFrameElement;
  /** Everything the runtime posted to the terminal, in order. */
  posted: any[];
  /** Calls on the page canvas's 2D context: [method, ...args]. */
  drawn: unknown[][];
  readonly api: any;
  named(name: string): any[];
  /** A message from the terminal (the frame's parent). */
  send(name: string, data?: unknown): void;
  /** Run the animation frames queued so far. */
  tick(): void;
  /** Make the terminal's postMessage throw for some messages, as a DataCloneError does. */
  failPosts(fail: (data: any) => Error | null): void;
  dispose(): void;
}

/**
 * A page runtime in its own jsdom frame, as a canvas or line feed page has:
 * its window's parent (in jsdom not this test's window, so it is the frame's
 * own parent that is spied on) has its postMessage recorded instead of
 * delivered. OffscreenCanvas and createImageBitmap are stubs, and animation
 * frames run only on tick(). `before` runs against the frame's window before
 * the runtime does. One runtime frame per test.
 */
export function runtimeFrame(options: { code?: string; before?: (win: any) => void; twoD?: boolean } = {}): RuntimeFrame {
  const frame = document.createElement('iframe');
  document.body.appendChild(frame);
  const win = frame.contentWindow as any;
  const parent: Window = win.parent;
  const drawn: unknown[][] = [];
  const context = {
    drawImage: (...a: unknown[]) => drawn.push(['drawImage', ...a]),
    fillRect: (...a: unknown[]) => drawn.push(['fillRect', ...a]),
    clearRect: (...a: unknown[]) => drawn.push(['clearRect', ...a]),
  };
  const twoD = options.twoD ?? true;
  win.OffscreenCanvas = class {
    constructor(public width: number, public height: number) {}
    getContext(kind: string) { return kind === '2d' && twoD ? context : null; }
  };
  win.createImageBitmap = (from: unknown) => Promise.resolve({ from });
  let queue: ((t: number) => void)[] = [];
  win.requestAnimationFrame = (cb: (t: number) => void) => { queue.push(cb); return queue.length; };
  const posted: any[] = [];
  let fail: ((data: any) => Error | null) | null = null;
  const spy = vi.spyOn(parent, 'postMessage').mockImplementation(((data: any) => {
    const err = fail?.(data);
    if (err) throw err;
    posted.push(data);
  }) as typeof window.postMessage);
  options.before?.(win);
  win.eval(options.code ?? TERMPAPER_RUNTIME + CANVAS_RUNTIME);
  return {
    win,
    frame,
    posted,
    drawn,
    get api() { return win.termpaper; },
    named: (name) => posted.filter((p) => p?.name === name),
    send: (name, data) => win.dispatchEvent(new win.MessageEvent('message', { data: { name, data }, source: parent })),
    tick: () => {
      const run = queue;
      queue = [];
      for (const cb of run) cb(0);
    },
    failPosts: (f) => { fail = f; },
    dispose: () => {
      spy.mockRestore();
      frame.remove();
    },
  };
}
