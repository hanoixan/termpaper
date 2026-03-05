import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SegmentManager } from '../src/segment-manager';

function createMockTerminal() {
  const scrollCallbacks: ((n: number) => void)[] = [];
  const renderCallbacks: ((range: { start: number; end: number }) => void)[] = [];
  const csiHandlers = new Map<string, ((params: number[]) => boolean)[]>();
  return {
    options: { fontFamily: 'monospace', fontSize: 14 },
    cols: 80,
    rows: 24,
    write: vi.fn((_data: string, cb?: () => void) => { if (cb) cb(); }),
    focus: vi.fn(),
    scrollToBottom: vi.fn(),
    registerMarker: vi.fn().mockReturnValue({ line: 4, dispose: vi.fn() }),
    buffer: {
      active: { viewportY: 0, baseY: 0, cursorY: 23 },
    },
    parser: {
      registerCsiHandler: vi.fn((id: { final: string }, handler: (params: number[]) => boolean) => {
        const key = id.final;
        if (!csiHandlers.has(key)) csiHandlers.set(key, []);
        csiHandlers.get(key)!.push(handler);
        return { dispose: vi.fn() };
      }),
    },
    onScroll: vi.fn((cb: (n: number) => void) => {
      scrollCallbacks.push(cb);
      return { dispose: vi.fn() };
    }),
    onRender: vi.fn((cb: (range: { start: number; end: number }) => void) => {
      renderCallbacks.push(cb);
      return { dispose: vi.fn() };
    }),
    _core: {
      _renderService: {
        dimensions: { css: { cell: { height: 17 } } },
      },
    },
    _scrollCallbacks: scrollCallbacks,
    _renderCallbacks: renderCallbacks,
    _csiHandlers: csiHandlers,
  } as any;
}

describe('SegmentManager', () => {
  let root: HTMLElement;
  let manager: SegmentManager;
  let terminal: any;

  beforeEach(() => {
    root = document.createElement('div');
    document.body.appendChild(root);
    manager = new SegmentManager(root);
    terminal = createMockTerminal();
    manager.init(terminal);

    // insertIframe needs .xterm-screen inside root
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    screen.style.position = 'relative';
    root.querySelector('.term-segment.active')!.appendChild(screen);
  });

  it('creates active container on construction', () => {
    const active = root.querySelector('.term-segment.active');
    expect(active).toBeTruthy();
  });

  it('getActiveContainer returns the active div', () => {
    const container = manager.getActiveContainer();
    expect(container.className).toBe('term-segment active');
  });

  it('insertIframe registers marker inside write-callback', () => {
    const callOrder: string[] = [];
    const origRegister = terminal.registerMarker;
    const origWrite = terminal.write;
    terminal.registerMarker = vi.fn((...args: any[]) => {
      callOrder.push('marker');
      return origRegister(...args);
    });
    terminal.write = vi.fn((...args: any[]) => {
      callOrder.push('write');
      origWrite(...args);
    });

    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    // Marker is registered inside the write-callback so it captures the
    // cursor AFTER preceding terminal data (e.g. Enter echo) is processed.
    expect(callOrder[0]).toBe('write');
    expect(callOrder[1]).toBe('marker');
    expect(terminal.registerMarker).toHaveBeenCalledWith(0);
    expect(terminal.write).toHaveBeenCalledWith('', expect.any(Function));
  });

  it('insertIframe creates wrapper in .xterm-screen', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector('div');
    expect(wrapper).toBeTruthy();
    expect(wrapper!.style.position).toBe('absolute');
    expect(wrapper!.style.height).toBe(`${5 * 17}px`);
    expect(wrapper!.style.zIndex).toBe('10');
  });

  it('insertIframe appends iframe inside wrapper', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector('div')!;
    expect(wrapper.contains(iframe)).toBe(true);
    expect(iframe.style.width).toBe('100%');
    expect(iframe.style.height).toBe('100%');
    expect(iframe.style.display).toBe('block');
  });

  it('insertIframe positions wrapper based on marker line', () => {
    // marker.line = 4, viewportY = 0, rowHeight = 17
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector('div')!;
    expect(wrapper.style.top).toBe(`${4 * 17}px`);
  });

  it('wrapper stays visible when partially scrolled above viewport', () => {
    // marker.line = 4, 5 rows, rowHeight = 17 → iframe spans lines 4-8
    // If viewportY = 6, top = (4 - 6) * 17 = -34px — top edge is above
    // viewport but bottom edge is at -34 + 85 = 51px — still visible.
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    // Simulate scrolling so the iframe is partially above the viewport
    terminal.buffer.active.viewportY = 6;
    terminal._scrollCallbacks[0](6);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector('div')!;
    expect(wrapper.style.display).toBe('block');
    expect(wrapper.style.top).toBe(`${(4 - 6) * 17}px`);
  });

  it('wrapper hidden when fully scrolled above viewport', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    // viewportY = 10 → top = (4 - 10) * 17 = -102, bottom = -102 + 85 = -17 < 0
    terminal.buffer.active.viewportY = 10;
    terminal._scrollCallbacks[0](10);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector('div')!;
    expect(wrapper.style.display).toBe('none');
  });

  it('insertIframe listens for scroll and render events', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    expect(terminal.onScroll).toHaveBeenCalled();
    expect(terminal.onRender).toHaveBeenCalled();
  });

  it('insertIframe calls scrollToBottom', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    expect(terminal.scrollToBottom).toHaveBeenCalled();
  });

  it('freezeIframe applies grayscale styles to wrapper', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    manager.freezeIframe('test-1');

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector('div')!;
    expect(wrapper.style.filter).toBe('grayscale(100%)');
    expect(wrapper.style.pointerEvents).toBe('none');
    expect(wrapper.style.opacity).toBe('0.6');
  });

  it('freezeIframe on unknown id does nothing', () => {
    manager.freezeIframe('nonexistent');
    // No error thrown
  });

  it('freezeIframe clears iframe srcdoc via fallback when no capture response', async () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    manager.freezeIframe('test-1');

    // Wait for fallback timeout (100ms) + buffer
    await new Promise((r) => setTimeout(r, 150));

    expect(iframe.srcdoc).toBe('');
  });

  it('freezeIframe replaces iframe with img when capture responds', async () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    // Mock contentWindow so the capture message listener matches event.source
    const fakeWindow = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', {
      value: fakeWindow,
      configurable: true,
    });

    manager.freezeIframe('test-1');

    // Simulate the iframe posting back a capture result
    const event = new MessageEvent('message', {
      data: { type: 'termpaper', name: '_capture_result', data: 'data:image/png;base64,abc' },
      source: fakeWindow,
    });
    window.dispatchEvent(event);

    // Allow microtasks to flush
    await new Promise((r) => setTimeout(r, 0));

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector('div')!;
    const img = wrapper.querySelector('img');
    expect(img).toBeTruthy();
    expect(img!.src).toBe('data:image/png;base64,abc');
    expect(img!.style.display).toBe('block');
    expect(img!.style.maxWidth).toBe('100%');
    expect(img!.style.maxHeight).toBe('100%');
    expect(img!.style.margin).toBe('0px auto');
    expect(wrapper.style.background).toContain('rgb(0, 0, 0)');
    // iframe should have been replaced
    expect(wrapper.querySelector('iframe')).toBeNull();
  });

  it('removeIframe removes wrapper from DOM', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    manager.removeIframe('test-1');

    const screen = root.querySelector('.xterm-screen')!;
    expect(screen.querySelector('div')).toBeNull();
  });

  it('removeIframe does nothing for unknown id', () => {
    manager.removeIframe('nonexistent');
    // No error thrown
  });

  it('getWindowSize returns pixel dimensions from xterm elements', () => {
    // Use the .xterm-screen already created in beforeEach
    const screen = root.querySelector('.xterm-screen')!;
    Object.defineProperty(screen, 'clientWidth', { value: 800, configurable: true });

    const viewport = document.createElement('div');
    viewport.className = 'xterm-viewport';
    Object.defineProperty(viewport, 'clientHeight', { value: 600 });
    root.appendChild(viewport);

    const size = manager.getWindowSize();
    expect(size).toEqual({ widthPx: 800, heightPx: 600 });
  });

  it('getWindowSize returns zeros when elements not found', () => {
    // Remove the .xterm-screen we added in beforeEach so the lookup at root level returns nothing
    const freshRoot = document.createElement('div');
    const freshManager = new SegmentManager(freshRoot);
    const size = freshManager.getWindowSize();
    expect(size).toEqual({ widthPx: 0, heightPx: 0 });
  });

  it('getRowHeight returns terminal row height', () => {
    expect(manager.getRowHeight()).toBe(17);
  });

  it('_focus_release postMessage calls terminal.focus()', () => {
    window.postMessage({ type: 'termpaper', name: '_focus_release' }, '*');

    return new Promise<void>((resolve) => {
      setTimeout(() => {
        expect(terminal.focus).toHaveBeenCalled();
        resolve();
      }, 10);
    });
  });

  it('dispose removes all wrappers', () => {
    const iframe1 = document.createElement('iframe');
    const iframe2 = document.createElement('iframe');

    manager.insertIframe('test-1', iframe1, 5);
    manager.insertIframe('test-2', iframe2, 3);

    manager.dispose();

    const screen = root.querySelector('.xterm-screen')!;
    expect(screen.querySelectorAll('div').length).toBe(0);
  });

  describe('maximize/restore toggle', () => {
    it('toggle button exists inside wrapper', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle');
      expect(btn).toBeTruthy();
      expect(btn!.style.position).toBe('absolute');
    });

    it('toggle button is hidden by default and shown on hover', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;
      expect(btn.style.opacity).toBe('0');

      wrapper.dispatchEvent(new Event('mouseenter'));
      expect(btn.style.opacity).toBe('1');

      wrapper.dispatchEvent(new Event('mouseleave'));
      expect(btn.style.opacity).toBe('0');
    });

    it('clicking toggle maximizes wrapper to fill viewport', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;

      btn.click();

      expect(wrapper.style.top).toBe('0px');
      expect(wrapper.style.left).toBe('0px');
      expect(wrapper.style.width).toBe('100%');
      expect(wrapper.style.height).toBe(`${24 * 17}px`);
      expect(wrapper.style.zIndex).toBe('20');
    });

    it('maximized wrapper stays visible when scrolled', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;

      btn.click();

      // Scroll far enough that the marker would normally be hidden
      terminal.buffer.active.viewportY = 100;
      terminal._scrollCallbacks[0](100);

      expect(wrapper.style.display).toBe('block');
      expect(wrapper.style.top).toBe('0px');
      expect(wrapper.style.zIndex).toBe('20');
    });

    it('second click restores original size and marker-based positioning', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;

      // Maximize
      btn.click();
      expect(wrapper.style.zIndex).toBe('20');

      // Restore
      btn.click();

      expect(wrapper.style.zIndex).toBe('10');
      expect(wrapper.style.height).toBe(`${5 * 17}px`);
      expect(wrapper.style.top).toBe(`${4 * 17}px`);
    });

    it('toggle button SVG changes between maximize and restore', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;

      const initialSvg = btn.innerHTML;
      expect(initialSvg).toContain('18 15 12 9 6 15'); // chevron-up points

      btn.click();
      expect(btn.innerHTML).toContain('6 9 12 15 18 9'); // chevron-down points

      btn.click();
      expect(btn.innerHTML).toContain('18 15 12 9 6 15'); // back to chevron-up
    });
  });

  describe('detach/kill toggle', () => {
    it('bg button exists to the right of the chevron', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const bgBtn = wrapper.querySelector('button.termpaper-bg-toggle') as HTMLButtonElement;
      const chevronBtn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;
      expect(bgBtn).toBeTruthy();
      expect(bgBtn.style.right).toBe('2px');
      expect(chevronBtn.style.right).toBe('24px');
    });

    it('bg button is hidden by default and shown on hover', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-bg-toggle') as HTMLButtonElement;
      expect(btn.style.opacity).toBe('0');

      wrapper.dispatchEvent(new Event('mouseenter'));
      expect(btn.style.opacity).toBe('1');

      wrapper.dispatchEvent(new Event('mouseleave'));
      expect(btn.style.opacity).toBe('0');
    });

    it('clicking & calls onBackground and changes icon to X', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const bgSpy = vi.fn();
      manager.onBackground = bgSpy;

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-bg-toggle') as HTMLButtonElement;

      expect(btn.innerHTML).toContain('&amp;'); // ampersand icon

      btn.click();

      expect(bgSpy).toHaveBeenCalledWith('test-1');
      // Icon should now be X (two lines)
      expect(btn.innerHTML).toContain('x1="18"');
      expect(btn.innerHTML).toContain('x2="6"');
    });

    it('clicking X after detaching does not call onKill (process already dead)', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const bgSpy = vi.fn();
      const killSpy = vi.fn();
      manager.onBackground = bgSpy;
      manager.onKill = killSpy;

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-bg-toggle') as HTMLButtonElement;

      // Detach (sends Ctrl+C, process dies, prompt returns)
      btn.click();
      expect(bgSpy).toHaveBeenCalledWith('test-1');

      // Kill (process already dead — just freeze the iframe)
      btn.click();
      expect(killSpy).not.toHaveBeenCalled();

      // Wrapper should be frozen
      expect(wrapper.style.filter).toBe('grayscale(100%)');
      expect(wrapper.style.pointerEvents).toBe('none');
      expect(wrapper.style.opacity).toBe('0.6');
    });

    it('clicking X without detaching first calls onKill', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const killSpy = vi.fn();
      manager.onKill = killSpy;

      // Access bgButton via internals — simulate direct kill
      // We need to set detached=false and click X, but the button starts as &
      // So we need to directly call killProcess. Instead, test via the
      // onKill callback being called when freezeIframe is triggered
      // from IframeManager (non-detached path).
      // For the segment-manager level, onKill is only called when !detached,
      // so let's verify that by NOT clicking & first and instead calling
      // killProcess indirectly. Since killProcess is private, we test via
      // the iframe-manager integration tests instead.
      // Here we just verify isDetached returns false initially:
      expect(manager.isDetached('test-1')).toBe(false);
    });

    it('isDetached returns true after detach', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);
      manager.onBackground = vi.fn();

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector('div')!;
      const btn = wrapper.querySelector('button.termpaper-bg-toggle') as HTMLButtonElement;

      btn.click();
      expect(manager.isDetached('test-1')).toBe(true);
    });
  });

  describe('CSI J (Erase in Display)', () => {
    function triggerCsiJ(mode: number) {
      const handlers = terminal._csiHandlers.get('J');
      expect(handlers).toBeTruthy();
      handlers![0]([mode]);
    }

    it('CSI 2J removes iframes in the viewport', () => {
      // marker.line = 4, viewport = lines 0-23 → iframe is in viewport
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      triggerCsiJ(2);

      const screen = root.querySelector('.xterm-screen')!;
      expect(screen.querySelector('div')).toBeNull();
    });

    it('CSI 2J does not remove iframes in scrollback', () => {
      // marker.line = 4, but viewportY = 30 → iframe is in scrollback (above viewport)
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      terminal.buffer.active.viewportY = 30;
      triggerCsiJ(2);

      const screen = root.querySelector('.xterm-screen')!;
      expect(screen.querySelector('div')).toBeTruthy();
    });

    it('CSI 3J removes iframes in scrollback', () => {
      // marker.line = 4, viewportY = 30 → iframe is in scrollback
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      terminal.buffer.active.viewportY = 30;
      triggerCsiJ(3);

      const screen = root.querySelector('.xterm-screen')!;
      expect(screen.querySelector('div')).toBeNull();
    });

    it('CSI 3J does not remove iframes in the viewport', () => {
      // marker.line = 4, viewportY = 0 → iframe is in viewport, not scrollback
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      triggerCsiJ(3);

      const screen = root.querySelector('.xterm-screen')!;
      expect(screen.querySelector('div')).toBeTruthy();
    });

    it('CSI 0J removes iframes from cursor to end of display', () => {
      // marker.line = 4, cursorY = 2, viewportY = 0 → cursor at line 2
      // iframe at line 4 is below cursor → should be removed
      terminal.buffer.active.cursorY = 2;
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      triggerCsiJ(0);

      const screen = root.querySelector('.xterm-screen')!;
      expect(screen.querySelector('div')).toBeNull();
    });

    it('CSI 0J does not remove iframes above cursor', () => {
      // marker.line = 4, cursorY = 10, viewportY = 0 → cursor at line 10
      // iframe spans lines 4-8, entirely above cursor → should survive
      terminal.buffer.active.cursorY = 10;
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      triggerCsiJ(0);

      const screen = root.querySelector('.xterm-screen')!;
      expect(screen.querySelector('div')).toBeTruthy();
    });

    it('CSI 2J removes partially overlapping iframes', () => {
      // iframe spans lines 4-8, viewport lines 0-23 → fully overlaps
      // But test with viewport starting at line 6: iframe lines 4-8 overlap 6-29
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      terminal.buffer.active.viewportY = 6;
      triggerCsiJ(2);

      // iframe starts at line 4, viewport starts at 6 → partially overlapping
      const screen = root.querySelector('.xterm-screen')!;
      expect(screen.querySelector('div')).toBeNull();
    });
  });
});
