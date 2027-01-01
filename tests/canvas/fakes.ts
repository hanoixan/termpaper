import { vi } from 'vitest';
import { FNV_BASIS } from '../../src/protocol/fnv';
import type { DecodedMessage, HandlerContext } from '../../src/protocol/pane-protocol';
import type { Scope } from '../../src/protocol/scopes';
import { parseBody } from '../../src/protocol/wire';
import type { DrawPen } from '../../src/canvas/types';
import type { PageFactory, PageHandle } from '../../src/canvas/host';
import { BlobCache } from '../../src/canvas/blob-cache';
import type { Rect } from '../../src/audio/speaker';

/** A canvas page without a browser: its window is a real (empty) iframe window, for message routing. */
export class FakePage implements PageHandle {
  readonly window: Window;
  readonly iframe: HTMLIFrameElement;
  source: TexImageSource | null = null;
  readonly posted: unknown[] = [];
  destroyed = false;
  focused = 0;

  /** Set for a page made `unloaded`: settles at markLoaded(). */
  loaded?: Promise<void>;
  /** What an unloaded page holds, counted as page.ts counts it. */
  backlog?: { messages: number; bytes: number };
  markLoaded: () => void = () => {};

  constructor(readonly html: string, readonly width: number, readonly height: number, placeholder = false, unloaded = false) {
    if (placeholder) this.source = { placeholder: 'loaded' } as unknown as TexImageSource;
    if (unloaded) {
      this.backlog = { messages: 0, bytes: 0 };
      this.loaded = new Promise((resolve) => {
        this.markLoaded = () => {
          this.backlog = { messages: 0, bytes: 0 };
          resolve();
        };
      });
    }
    this.iframe = document.createElement('iframe');
    document.body.appendChild(this.iframe);
    this.window = this.iframe.contentWindow!;
  }

  get element(): HTMLElement {
    return this.iframe;
  }

  post(message: unknown, bytes = 0): void {
    this.posted.push(message);
    const name = (message as { name?: unknown } | null)?.name;
    if (this.backlog && name !== '_blob') {
      this.backlog.messages++;
      this.backlog.bytes += bytes;
    }
  }

  /** Set by a test to hold each frame's `shown` and run it later (a real page copies at the next animation frame). */
  holdShown: (() => void)[] | null = null;

  frame(data: unknown, shown?: () => void): void {
    this.source = (data ?? { placeholder: this.html }) as TexImageSource;
    if (!shown) return;
    if (this.holdShown) this.holdShown.push(shown);
    else shown();
  }

  focus(): void {
    this.focused++;
  }

  readonly armed: Rect[] = [];
  disarmed = 0;

  arm(icon: Rect): void {
    this.armed.push(icon);
  }

  disarm(): void {
    this.disarmed++;
  }

  snapshot = vi.fn(() => Promise.resolve({ still: this.html } as unknown as TexImageSource));

  destroy(): void {
    this.destroyed = true;
  }
}

/**
 * `placeholder`: pages have a source before their first frame, which the provider must not take for one.
 * `unloaded`: pages wait for markLoaded(), counting what they hold until then.
 */
export function fakeFactory(placeholder = false, unloaded = false): { factory: PageFactory; pages: FakePage[] } {
  const pages: FakePage[] = [];
  const factory: PageFactory = (html, width, height) => {
    const page = new FakePage(html, width, height, placeholder, unloaded);
    pages.push(page);
    return page;
  };
  return { factory, pages };
}

/** A message from a page, as the runtime posts it. */
export function fromPage(page: FakePage, name: string, data?: unknown): void {
  window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name, data }, source: page.window }));
}

export const tick = () => new Promise((r) => setTimeout(r, 0));

export const liveScope: Scope = { key: 'AAAAAA', short: '1', handshake: true, hash: FNV_BASIS, deadline: 1e9, foreground: null };
export const outputScope: Scope = { key: 'BBBBBB', short: null, handshake: false, hash: FNV_BASIS, deadline: Infinity, foreground: null };

export function message(body: string, payload?: string): DecodedMessage {
  return { ...parseBody(body)!, data: payload === undefined ? null : new TextEncoder().encode(payload) };
}

/** The handler's view of the terminal: write callbacks wait for flush(), as xterm's queue does. */
export function fakeTerminal() {
  const queue: (() => void)[] = [];
  const calls: string[] = [];
  const osc = new Map<number, ((data: string) => boolean)[]>();
  const terminal = {
    rows: 24,
    cols: 80,
    pen: null as DrawPen | null,
    calls,
    bound: new Set<number>(),
    boundHandles() { return terminal.bound; },
    /** Each handle's lowest bound line, as boundLines reports it. */
    boundAt: new Map<number, number>(),
    boundLines(from = 0, to = Infinity) {
      return new Map([...terminal.boundAt].filter(([, line]) => line >= from && line < to));
    },
    /** The buffer's length, for boundRowsBack. */
    bufferLength: 24,
    boundRowsBack() {
      return new Map([...terminal.boundAt].map(([handle, line]) => [handle, terminal.bufferLength - 1 - line]));
    },
    /** Lines eraseBound reports, as the vendored terminal would. */
    erasedLines: [] as number[],
    erased: [] as number[][],
    eraseBound(handles: ReadonlySet<number>) {
      terminal.erased.push([...handles]);
      calls.push(`erase:${[...handles].join(',')}`);
      return terminal.erasedLines;
    },
    write(data: string, callback?: () => void) {
      if (data) calls.push(`text:${data}`);
      if (callback) queue.push(callback);
    },
    setDrawPen(pen: DrawPen | null) {
      terminal.pen = pen;
      calls.push(pen ? `pen:${pen.handle}` : 'pen:none');
    },
    drawRect(rows: number, cols: number) {
      calls.push(`rect:${rows}x${cols}`);
    },
    onRender: () => ({ dispose() {} }),
    onScroll: () => ({ dispose() {} }),
    onResize: () => ({ dispose() {} }),
    onWriteParsed: () => ({ dispose() {} }),
    buffer: { onBufferChange: () => ({ dispose() {} }) },
    parser: {
      registerOscHandler(ident: number, callback: (data: string) => boolean) {
        osc.set(ident, [...(osc.get(ident) ?? []), callback]);
        return { dispose: () => osc.set(ident, (osc.get(ident) ?? []).filter((c) => c !== callback)) };
      },
    },
    /** An OSC sequence as xterm dispatches it: newest handler first, until one returns true. */
    osc(ident: number, data: string) {
      for (const callback of [...(osc.get(ident) ?? [])].reverse()) if (callback(data)) return;
    },
    flush() {
      while (queue.length) queue.shift()!();
    },
  };
  return terminal;
}

export function fakeContext(live: Scope[] = [liveScope], budget?: number) {
  const sent: { cmd: string; keys: [string, unknown][]; payload: string | null }[] = [];
  const blobs = new BlobCache(budget);
  const ctx: HandlerContext = {
    send: (cmd, keys, payload, route) => {
      if (route !== 'reply' && !live.includes(route)) return false;
      sent.push({ cmd, keys: keys as [string, unknown][], payload });
      return true;
    },
    isLive: (scope) => live.includes(scope),
    blobs,
  };
  return { ctx, sent, blobs };
}
