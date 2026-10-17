import { vi } from 'vitest';
import { FNV_BASIS } from '../../src/protocol/fnv';
import type { DecodedMessage, HandlerContext } from '../../src/protocol/pane-protocol';
import type { Scope } from '../../src/protocol/scopes';
import { parseBody } from '../../src/protocol/wire';
import type { DrawPen } from '../../src/canvas/types';
import type { PageFactory, PageHandle } from '../../src/canvas/host';

/** A canvas page without a browser: its window is a real (empty) iframe window, for message routing. */
export class FakePage implements PageHandle {
  readonly window: Window;
  source: TexImageSource | null = null;
  readonly posted: unknown[] = [];
  destroyed = false;

  constructor(readonly html: string, readonly width: number, readonly height: number) {
    const frame = document.createElement('iframe');
    document.body.appendChild(frame);
    this.window = frame.contentWindow!;
  }

  post(message: unknown): void {
    this.posted.push(message);
  }

  frame(data: unknown): void {
    this.source = (data ?? { placeholder: this.html }) as TexImageSource;
  }

  snapshot = vi.fn(() => Promise.resolve({ still: this.html } as unknown as TexImageSource));

  destroy(): void {
    this.destroyed = true;
  }
}

export function fakeFactory(): { factory: PageFactory; pages: FakePage[] } {
  const pages: FakePage[] = [];
  const factory: PageFactory = (html, width, height) => {
    const page = new FakePage(html, width, height);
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
  const bindings = new Map<string, readonly [number, number, number]>();
  const osc = new Map<number, ((data: string) => boolean)[]>();
  const terminal = {
    cols: 4,
    buffer: { active: { length: 2 } },
    pen: null as DrawPen | null,
    calls,
    bindings,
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
    getCellBinding(line: number, col: number) {
      return bindings.get(`${line},${col}`);
    },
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

export function fakeContext(live: Scope[] = [liveScope]) {
  const sent: { cmd: string; keys: [string, unknown][]; payload: string | null }[] = [];
  const ctx: HandlerContext = {
    send: (cmd, keys, payload, route) => {
      if (route !== 'reply' && !live.includes(route)) return false;
      sent.push({ cmd, keys: keys as [string, unknown][], payload });
      return true;
    },
    isLive: (scope) => live.includes(scope),
  };
  return { ctx, sent };
}
