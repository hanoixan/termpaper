import { vi } from 'vitest';

type BufferType = 'normal' | 'alternate';

/**
 * Enough of xterm's Terminal for SegmentManager. By default writes run at once
 * and `pendingScroll` lines are added to baseY on the next write. With
 * `queueWrites`, writes are queued as xterm queues them and run by `flush()`:
 * each line feed moves the cursor down, then scrolls, and once `scrollback`
 * lines are kept, trims the top line (markers move up; those above 0 go).
 */
export function createMockTerminal() {
  const csi = new Map<string, (params: number[]) => boolean>();
  const oscHandlers = new Map<number, ((data: string) => boolean)[]>();
  const bufferListeners: ((b: { type: BufferType }) => void)[] = [];
  const scrollCallbacks: ((y: number) => void)[] = [];
  const lineFeedCallbacks = new Set<() => void>();
  const markers: { line: number; disposeHandlers: (() => void)[]; dispose: () => void }[] = [];
  const queue: { d: string | Uint8Array; cb?: () => void }[] = [];
  const lineFeed = () => {
    if (active.cursorY < term.rows - 1) active.cursorY++;
    else if (active.baseY < term.scrollback) active.baseY++;
    else {
      for (const m of [...markers]) {
        m.line--;
        if (m.line < 0) {
          markers.splice(markers.indexOf(m), 1);
          m.dispose();
        }
      }
    }
    for (const cb of [...lineFeedCallbacks]) cb();
  };
  const active = { type: 'normal' as BufferType, viewportY: 0, baseY: 0, cursorY: 0, cursorX: 0 };
  const term: any = {
    rows: 24,
    cols: 80,
    options: {},
    pendingScroll: 0,
    buffer: { active, normal: { get length() { return active.baseY + term.rows; } }, alternate: { get length() { return term.rows; } }, onBufferChange: (cb: any) => (bufferListeners.push(cb), { dispose: vi.fn() }) },
    parser: {
      registerCsiHandler: (id: { final: string }, cb: any) => (csi.set(id.final, cb), { dispose: vi.fn() }),
      registerOscHandler: (ident: number, cb: (data: string) => boolean) => {
        oscHandlers.set(ident, [...(oscHandlers.get(ident) ?? []), cb]);
        return { dispose: vi.fn() };
      },
    },
    queueWrites: false,
    scrollback: 1000,
    write: vi.fn((d: string | Uint8Array, cb?: () => void) => {
      if (term.queueWrites) {
        queue.push({ d, cb });
        return;
      }
      active.baseY += term.pendingScroll;
      term.pendingScroll = 0;
      cb?.();
    }),
    flush() {
      while (queue.length) {
        const { d, cb } = queue.shift()!;
        const text = typeof d === 'string' ? d : new TextDecoder().decode(d);
        for (const ch of text) if (ch === '\n') lineFeed();
        cb?.();
      }
    },
    registerMarker: vi.fn((offset: number) => {
      const marker = {
        line: active.baseY + active.cursorY + offset,
        isDisposed: false,
        disposeHandlers: [] as (() => void)[],
        onDispose: (fn: () => void) => (marker.disposeHandlers.push(fn), { dispose: vi.fn() }),
        dispose: () => { marker.isDisposed = true; marker.disposeHandlers.forEach((fn) => fn()); },
      };
      markers.push(marker);
      return marker;
    }),
    onScroll: vi.fn((cb: (y: number) => void) => (scrollCallbacks.push(cb), { dispose: vi.fn() })),
    onRender: vi.fn(() => ({ dispose: vi.fn() })),
    onResize: vi.fn(() => ({ dispose: vi.fn() })),
    onWriteParsed: vi.fn(() => ({ dispose: vi.fn() })),
    onLineFeed: vi.fn((cb: () => void) => (lineFeedCallbacks.add(cb), { dispose: () => lineFeedCallbacks.delete(cb) })),
    pen: null as unknown,
    setDrawPen: vi.fn((pen: unknown) => { term.pen = pen; }),
    drawRect: vi.fn(),
    boundHandles: vi.fn(() => new Set<number>()),
    eraseLines: vi.fn(),
    osc: (ident: number, data: string) => {
      for (const callback of [...(oscHandlers.get(ident) ?? [])].reverse()) if (callback(data)) return;
    },
    focus: vi.fn(),
    scrollToBottom: vi.fn(),
    cellSize: () => ({ css: { width: 8, height: 17 }, device: { width: 8, height: 17 } }),
    // test helpers
    csi,
    markers,
    scrollCallbacks,
    lineFeedCallbacks,
    switchBuffer(type: BufferType) {
      active.type = type;
      bufferListeners.forEach((cb) => cb({ type }));
    },
  };
  return term;
}

/** A root element with the .xterm-screen SegmentManager overlays into. */
export function createRoot(): HTMLElement {
  const root = document.createElement('div');
  const screen = document.createElement('div');
  screen.className = 'xterm-screen';
  root.appendChild(screen);
  document.body.appendChild(root);
  return root;
}
