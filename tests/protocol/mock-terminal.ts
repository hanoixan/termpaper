import { vi } from 'vitest';

type BufferType = 'normal' | 'alternate';

/** Enough of xterm's Terminal for SegmentManager. `pendingScroll` lines are added to baseY on the next write. */
export function createMockTerminal() {
  const csi = new Map<string, (params: number[]) => boolean>();
  const bufferListeners: ((b: { type: BufferType }) => void)[] = [];
  const scrollCallbacks: ((y: number) => void)[] = [];
  const markers: { line: number; disposeHandlers: (() => void)[]; dispose: () => void }[] = [];
  const active = { type: 'normal' as BufferType, viewportY: 0, baseY: 0, cursorY: 0, cursorX: 0 };
  const term: any = {
    rows: 24,
    cols: 80,
    options: {},
    pendingScroll: 0,
    buffer: { active, onBufferChange: (cb: any) => (bufferListeners.push(cb), { dispose: vi.fn() }) },
    parser: { registerCsiHandler: (id: { final: string }, cb: any) => (csi.set(id.final, cb), { dispose: vi.fn() }) },
    write: vi.fn((_d: string, cb?: () => void) => {
      active.baseY += term.pendingScroll;
      term.pendingScroll = 0;
      cb?.();
    }),
    registerMarker: vi.fn((offset: number) => {
      const marker = {
        line: active.baseY + active.cursorY + offset,
        disposeHandlers: [] as (() => void)[],
        onDispose: (fn: () => void) => (marker.disposeHandlers.push(fn), { dispose: vi.fn() }),
        dispose: () => marker.disposeHandlers.forEach((fn) => fn()),
      };
      markers.push(marker);
      return marker;
    }),
    onScroll: vi.fn((cb: (y: number) => void) => (scrollCallbacks.push(cb), { dispose: vi.fn() })),
    onRender: vi.fn(() => ({ dispose: vi.fn() })),
    focus: vi.fn(),
    scrollToBottom: vi.fn(),
    _core: { _renderService: { dimensions: { css: { cell: { width: 8, height: 17 } } } } },
    // test helpers
    csi,
    markers,
    scrollCallbacks,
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
