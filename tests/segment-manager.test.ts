import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SegmentManager } from '../src/segment-manager';
import { DEFAULT_BLEND, parsePlacement, placementOfRows } from '../src/protocol/placement';
import { parseBody } from '../src/protocol/wire';
import { expectFrameFocus } from '../src/frame-focus';
import { createMockTerminal, createRoot } from './protocol/mock-terminal';
import { Terminal as HeadlessTerminal } from '@xterm/headless';
import cls from './fixtures/conpty-cmd-cls.json';
import { appStylesheet, loadAppStyles } from './fixtures/app-styles';

// The content's look is the app's stylesheets' (src/styles/panes.css).
loadAppStyles();
const computed = (el: Element) => getComputedStyle(el);

describe('SegmentManager', () => {
  let root: HTMLElement;
  let manager: SegmentManager;
  let terminal: any;

  beforeEach(() => {
    document.body.innerHTML = '';
    root = createRoot();
    manager = new SegmentManager(root);
    terminal = createMockTerminal();
    terminal.buffer.active.cursorY = 4; // content anchors at buffer line 4
    manager.init(terminal);
  });

  it('creates active container on construction', () => {
    const active = root.querySelector('.term-segment.active');
    expect(active).toBeTruthy();
  });

  it('covers the normal-buffer lines its content occupies (spec 3.2)', () => {
    manager.insertIframe('c1', document.createElement('iframe'), 3); // anchored at line 4
    expect([3, 4, 5, 6, 7].map((line) => manager.covers(line))).toEqual([false, true, true, true, false]);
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
    const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item');
    expect(wrapper).toBeTruthy();
    expect(computed(wrapper!).position).toBe('absolute');
    expect(wrapper!.style.height).toBe(`${5 * 17}px`);
    // Under the text by default (RFC 8.4): the wrapper makes no stacking context, so its frame lies under the canvas.
    expect(wrapper!.style.zIndex).toBe('');
    expect(wrapper!.classList.contains('termpaper-content-under')).toBe(true);
  });

  it('clips its content to the screen: a block taller than the pane, scrolled up, leaves the pane bar alone', () => {
    // (dude --rows 60 in a pane of 22 rows: the block above the screen covered the pane bar, 2026-12-15)
    manager.insertIframe('tall', document.createElement('iframe'), 60);
    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
    const clip = wrapper.parentElement!;
    expect(clip.classList.contains('termpaper-content-clip')).toBe(true);
    expect(clip.parentElement).toBe(screen);
    expect(computed(clip).position).toBe('absolute');
    expect(computed(clip).overflow).toBe('clip');
    // The clip takes no pointer itself: the screen's canvas under it does, and the items in it do.
    expect(computed(clip).pointerEvents).toBe('none');
    expect(computed(wrapper).pointerEvents).toBe('auto');
  });

  it('insertIframe appends iframe inside wrapper', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
    expect(wrapper.contains(iframe)).toBe(true);
    expect(computed(iframe).width).toBe('100%');
    expect(computed(iframe).height).toBe('100%');
    expect(computed(iframe).display).toBe('block');
  });

  it('insertIframe positions wrapper based on marker line', () => {
    // marker.line = 4, viewportY = 0, rowHeight = 17
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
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
    terminal.scrollCallbacks[0](6);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
    expect(wrapper.style.display).toBe('block');
    expect(wrapper.style.top).toBe(`${(4 - 6) * 17}px`);
  });

  it('wrapper hidden when fully scrolled above viewport', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    // viewportY = 10 → top = (4 - 10) * 17 = -102, bottom = -102 + 85 = -17 < 0
    terminal.buffer.active.viewportY = 10;
    terminal.scrollCallbacks[0](10);

    const screen = root.querySelector('.xterm-screen')!;
    const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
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

  it('shows a picture in place of its frame, which is removed (spec 2.2)', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);
    const img = Object.assign(document.createElement('img'), { src: 'data:image/png;base64,QQ==' });
    expect(manager.stillOf('test-1')).toBeNull();
    expect(manager.freezeTo('test-1', img)).toBe(true);
    const wrapper = root.querySelector('.xterm-screen')!.querySelector<HTMLElement>('.termpaper-content-item')!;
    expect([wrapper.contains(img), wrapper.contains(iframe)]).toEqual([true, false]);
    expect([computed(img).width, computed(img).height]).toEqual(['100%', '100%']);
    expect(manager.stillOf('test-1')).toBe('data:image/png;base64,QQ==');
    expect(manager.getVisibleIframesSorted()).toEqual([]);
    expect(manager.focusIframe('test-1')).toBe(false);
    expect(manager.freezeTo('test-1', document.createElement('img'))).toBe(false);
    expect(manager.covers(4)).toBe(true);
  });

  it('gives the keyboard back to the terminal when focused content freezes or vacates; unfocused content leaves focus alone', () => {
    const frozen = document.createElement('iframe');
    manager.insertIframe('f', frozen, 2);
    expectFrameFocus(frozen); // the user gave it the keyboard (RFC 11.3)
    frozen.focus();
    expect(document.activeElement).toBe(frozen);
    manager.freezeTo('f', document.createElement('img'));
    expect(terminal.focus).toHaveBeenCalledTimes(1);

    const vacated = document.createElement('iframe');
    manager.insertIframe('v', vacated, 2);
    expectFrameFocus(vacated);
    vacated.focus();
    manager.vacate('v', () => {});
    expect(terminal.focus).toHaveBeenCalledTimes(2);

    manager.insertIframe('quiet', document.createElement('iframe'), 2);
    manager.insertIframe('quiet2', document.createElement('iframe'), 2);
    manager.freezeTo('quiet', document.createElement('img'));
    manager.vacate('quiet2', () => {});
    expect(terminal.focus).toHaveBeenCalledTimes(2);
  });

  it('places a still carried from another window, and an empty box as an empty still', () => {
    manager.insertIframe('s', document.createElement('div'), 2);
    expect(root.querySelector('iframe')).toBeNull();
    expect(manager.stillOf('s')).toBe('');
    expect(manager.sizeOf('s')).toEqual({ width: 80 * 8, height: 2 * 17 }); // never shown: cols × cell width
    expect(manager.sizeOf('nope')).toBeNull();
    expect([3, 4, 5, 6].map((line) => manager.covers(line))).toEqual([false, true, true, false]); // collapse keeps its rows
  });

  it('sizes content by its last shown width, or by cols × cell width if it was never shown (a hidden tab)', () => {
    manager.insertIframe('c', document.createElement('iframe'), 2);
    expect(manager.sizeOf('c')).toEqual({ width: 80 * 8, height: 2 * 17 });
    const wrapper = root.querySelector('.xterm-screen')!.querySelector<HTMLElement>('.termpaper-content-item')!;
    Object.defineProperty(wrapper, 'offsetWidth', { value: 500, configurable: true });
    terminal.scrollCallbacks.forEach((cb: (y: number) => void) => cb(0));
    Object.defineProperty(wrapper, 'offsetWidth', { value: 0, configurable: true }); // hidden again
    terminal.scrollCallbacks.forEach((cb: (y: number) => void) => cb(0));
    expect(manager.sizeOf('c')).toEqual({ width: 500, height: 2 * 17 });
  });

  it('vacates content: gone now, its rows erased at its place in the stream, then reported (spec 2.2)', () => {
    terminal.queueWrites = true;
    manager.insertIframe('test-1', document.createElement('iframe'), 3);
    terminal.flush();
    const done = vi.fn();
    manager.vacate('test-1', done);
    expect(root.querySelector('iframe')).toBeNull();
    expect(terminal.eraseLines).not.toHaveBeenCalled();
    terminal.flush();
    expect(terminal.eraseLines).toHaveBeenCalledWith(4, 3);
    expect(done).toHaveBeenCalledWith([4, 5, 6]);
  });

  it('reports no lines for vacated content not yet placed, or on the alternate screen', () => {
    terminal.queueWrites = true;
    manager.insertIframe('pending', document.createElement('iframe'), 3);
    expect(manager.isPending('pending')).toBe(true);
    const early = vi.fn();
    manager.vacate('pending', early);
    expect(early).toHaveBeenCalledWith([]);
    terminal.flush();
    expect(root.querySelector('iframe')).toBeNull();
    terminal.switchBuffer('alternate');
    manager.insertIframe('alt', document.createElement('iframe'), 2);
    terminal.flush();
    const alt = vi.fn();
    manager.vacate('alt', alt);
    terminal.flush();
    expect(alt).toHaveBeenCalledWith([]);
    expect(terminal.eraseLines).not.toHaveBeenCalled();
  });

  it('removeIframe removes wrapper from DOM', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('test-1', iframe, 5);

    manager.removeIframe('test-1');

    const screen = root.querySelector('.xterm-screen')!;
    expect(screen.querySelector<HTMLElement>('.termpaper-content-item')).toBeNull();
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

  it('getWindowSize excludes the terminal padding from the height', () => {
    const screen = root.querySelector('.xterm-screen')!;
    Object.defineProperty(screen, 'clientWidth', { value: 800, configurable: true });

    const xterm = document.createElement('div');
    xterm.className = 'xterm';
    xterm.style.padding = '8px';
    const viewport = document.createElement('div');
    viewport.className = 'xterm-viewport';
    Object.defineProperty(viewport, 'clientHeight', { value: 616 });
    xterm.appendChild(viewport);
    root.appendChild(xterm);

    expect(manager.getWindowSize()).toEqual({ widthPx: 800, heightPx: 600 });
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

  it('_focus_release from one of its own content frames focuses its terminal; from any other frame, nothing', () => {
    const iframe = document.createElement('iframe');
    manager.insertIframe('own', iframe, 2);
    const other = document.createElement('iframe');
    document.body.appendChild(other);
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_focus_release' }, source: other.contentWindow }));
    expect(terminal.focus).not.toHaveBeenCalled();
    window.dispatchEvent(new MessageEvent('message', { data: { type: 'termpaper', name: '_focus_release' }, source: iframe.contentWindow }));
    expect(terminal.focus).toHaveBeenCalledTimes(1);
  });

  it('dispose removes all wrappers', () => {
    const iframe1 = document.createElement('iframe');
    const iframe2 = document.createElement('iframe');

    manager.insertIframe('test-1', iframe1, 5);
    manager.insertIframe('test-2', iframe2, 3);

    manager.dispose();

    const screen = root.querySelector('.xterm-screen')!;
    expect(screen.querySelectorAll('.termpaper-content-item').length).toBe(0);
  });

  describe('maximize/restore toggle', () => {
    it('toggle button exists inside wrapper', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const btn = wrapper.querySelector<HTMLElement>('button.termpaper-maximize-toggle');
      expect(btn).toBeTruthy();
      expect(computed(btn!).position).toBe('absolute');
    });

    it('toggle button is hidden by default and shown on hover', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;
      expect(computed(btn).opacity).toBe('0');
      // Shown while the item is hovered (jsdom has no :hover; the app suite's uiSnapshots shoots it).
      expect(wrapper.classList.contains('termpaper-content-item')).toBe(true);
      expect(appStylesheet('panes.css')).toMatch(/\.termpaper-content-item:hover > \.termpaper-content-button \{ opacity: 1; \}/);
    });

    it('clicking toggle maximizes wrapper to fill viewport', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;

      btn.click();

      expect(wrapper.style.top).toBe('0px');
      expect(computed(wrapper).left).toMatch(/^0(px)?$/);
      expect(computed(wrapper).width).toBe('100%');
      expect(wrapper.style.height).toBe(`${24 * 17}px`);
      expect(wrapper.style.zIndex).toBe('20');
    });

    it('maximized wrapper stays visible when scrolled', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;

      btn.click();

      // Scroll far enough that the marker would normally be hidden
      terminal.buffer.active.viewportY = 100;
      terminal.scrollCallbacks[0](100);

      expect(wrapper.style.display).toBe('block');
      expect(wrapper.style.top).toBe('0px');
      expect(wrapper.style.zIndex).toBe('20');
    });

    it('second click restores original size and marker-based positioning', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;

      // Maximize
      btn.click();
      expect(wrapper.style.zIndex).toBe('20');

      // Restore
      btn.click();

      expect(wrapper.style.zIndex).toBe(''); // under the text again
      expect(wrapper.style.height).toBe(`${5 * 17}px`);
      expect(wrapper.style.top).toBe(`${4 * 17}px`);
    });

    it('puts content over the text with ov, at z-index 10 (RFC 8.4)', () => {
      manager.insertIframe('over', document.createElement('iframe'), { placement: { ...placementOfRows(5), over: true } });
      const wrapper = root.querySelector('.xterm-screen')!.querySelector<HTMLElement>('.termpaper-content-item')!;
      expect(wrapper.style.zIndex).toBe('10');
      expect(wrapper.classList.contains('termpaper-content-under')).toBe(false);
      expect(wrapper.style.height).toBe(`${5 * 17}px`);
      expect(wrapper.style.top).toBe(`${4 * 17}px`);
    });

    it('toggle button SVG changes between maximize and restore', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const btn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;

      const initialSvg = btn.innerHTML;
      expect(initialSvg).toContain('18 15 12 9 6 15'); // chevron-up points

      btn.click();
      expect(btn.innerHTML).toContain('6 9 12 15 18 9'); // chevron-down points

      btn.click();
      expect(btn.innerHTML).toContain('18 15 12 9 6 15'); // back to chevron-up
    });
  });

  describe('kill button (X)', () => {
    it('kill button exists to the right of the chevron', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const killBtn = wrapper.querySelector('button.termpaper-kill-toggle') as HTMLButtonElement;
      const chevronBtn = wrapper.querySelector('button.termpaper-maximize-toggle') as HTMLButtonElement;
      expect(killBtn).toBeTruthy();
      expect(computed(killBtn).right).toBe('2px');
      expect(computed(chevronBtn).right).toBe('24px');
    });

    it('kill button is hidden by default and shown on hover', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const btn = wrapper.querySelector('button.termpaper-kill-toggle') as HTMLButtonElement;
      expect(computed(btn).opacity).toBe('0');
      // Shown while the item is hovered (jsdom has no :hover; the app suite's uiSnapshots shoots it).
      expect(wrapper.classList.contains('termpaper-content-item')).toBe(true);
      expect(appStylesheet('panes.css')).toMatch(/\.termpaper-content-item:hover > \.termpaper-content-button \{ opacity: 1; \}/);
    });

    it('kill button always shows X icon', () => {
      const iframe = document.createElement('iframe');
      manager.insertIframe('test-1', iframe, 5);

      const screen = root.querySelector('.xterm-screen')!;
      const wrapper = screen.querySelector<HTMLElement>('.termpaper-content-item')!;
      const btn = wrapper.querySelector('button.termpaper-kill-toggle') as HTMLButtonElement;

      expect(btn.innerHTML).toContain('x1="18"');
      expect(btn.innerHTML).toContain('x2="6"');
    });
  });
});

function setup() {
  document.body.innerHTML = '';
  const term = createMockTerminal();
  const segments = new SegmentManager(createRoot());
  segments.init(term);
  const removed = vi.fn();
  segments.onRemoved = removed;
  return { term, segments, removed };
}

describe('SegmentManager removal reasons', () => {
  it('reports closed when × is pressed, and writes nothing to the PTY', () => {
    const t = setup();
    t.segments.insertIframe('a', document.createElement('iframe'), 2);
    (document.querySelector('.termpaper-kill-toggle') as HTMLButtonElement).click();
    expect(t.removed).toHaveBeenCalledWith('a', 'closed');
  });

  it.each([[0, 'below the cursor'], [2, 'the screen']])('CSI %iJ erases %s in buffer lines', (mode) => {
    const t = setup();
    t.term.buffer.active.baseY = 50;
    t.segments.insertIframe('a', document.createElement('iframe'), 2);
    t.term.csi.get('J')!([mode]);
    expect(t.removed).toHaveBeenCalledWith('a', 'erased');
  });

  it('CSI 3J erases the screen as well as the scrollback (the inbox ConPTY clears the screen with it)', () => {
    const t = setup();
    t.term.buffer.active.baseY = 50;
    t.segments.insertIframe('a', document.createElement('iframe'), 2);
    t.term.csi.get('J')!([3]);
    expect(t.removed).toHaveBeenCalledWith('a', 'erased');
  });

  it('gives the keyboard back to the terminal when focused content is closed', () => {
    const t = setup();
    const frame = document.createElement('iframe');
    t.segments.insertIframe('a', frame, 2);
    frame.focus();
    (document.querySelector('.termpaper-kill-toggle') as HTMLButtonElement).click();
    expect(t.term.focus).toHaveBeenCalled();
  });

  it('removeIframe does not report a reason', () => {
    const t = setup();
    t.segments.insertIframe('a', document.createElement('iframe'), 2);
    t.segments.removeIframe('a', false);
    expect(t.removed).not.toHaveBeenCalled();
  });
});

describe('SegmentManager replaying real ConPTY output (inbox conhost, the fallback)', () => {
  const write = (term: HeadlessTerminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));

  async function replay() {
    document.body.innerHTML = '';
    const term = new HeadlessTerminal({ cols: cls.cols, rows: cls.rows, allowProposedApi: true });
    (term as any).onRender = () => ({ dispose() {} }); // headless has no renderer
    (term as any).cellSize = () => undefined;
    const segments = new SegmentManager(createRoot());
    segments.init(term as any);
    const removed = vi.fn();
    segments.onRemoved = removed;
    await write(term, cls.before + '\r\n'); // a program's content starts at column 1
    segments.insertIframe('a', document.createElement('iframe'), 2);
    await write(term, '');
    return { term, removed };
  }

  it("cmd's cls (ESC[3J ESC[H, then EL on every row) removes content on the screen", async () => {
    const { term, removed } = await replay();
    expect(removed).not.toHaveBeenCalled();
    await write(term, cls.cls);
    expect(removed).toHaveBeenCalledWith('a', 'erased');
  });

  it('a repaint with EL alone (as conhost does on resize) keeps the content', async () => {
    const { term, removed } = await replay();
    await write(term, cls.cls.replace('\x1b[3J', ''));
    expect(removed).not.toHaveBeenCalled();
  });

  it("the bundled ConPTY's cls (ESC[H ESC[2J ESC[3J) removes content on the screen", async () => {
    const { term, removed } = await replay();
    await write(term, '\x1b[H\x1b[2J\x1b[3J');
    expect(removed).toHaveBeenCalledWith('a', 'erased');
  });
});

describe('SegmentManager anchoring when the cursor is not in column 1', () => {
  // The inbox ConPTY (conhost, the fallback) can pass the OSC through before
  // the CR LF that ends the command line, so c arrives with the cursor still
  // on the command line (RFC 8: c is sent in column 1). The content then
  // belongs on the next line.
  function at(cursorX: number, cursorY: number) {
    const t = setup();
    t.term.buffer.active.cursorX = cursorX;
    t.term.buffer.active.cursorY = cursorY;
    t.segments.insertIframe('a', document.createElement('iframe'), 2);
    return t;
  }
  const wrapper = () => document.querySelector('.xterm-screen .termpaper-content-item') as HTMLElement | null;

  it('anchors on the next line when the cursor is past column 1', () => {
    const t = at(30, 3);
    expect(t.term.markers.map((m: any) => m.line)).toEqual([4]);
    expect(wrapper()!.style.top).toBe(`${4 * 17}px`);
  });

  it('anchors on the cursor line when the cursor is in column 1', () => {
    const t = at(0, 3);
    expect(t.term.markers.map((m: any) => m.line)).toEqual([3]);
    expect(wrapper()!.style.top).toBe(`${3 * 17}px`);
  });

  it('on the last row, waits for the next line feed and anchors on the cursor line then', () => {
    const t = at(30, 23);
    expect(t.term.markers).toEqual([]);
    expect(wrapper()).toBeNull();
    t.term.queueWrites = true;
    t.term.write('\r\n');
    t.term.flush();
    expect(t.term.buffer.active.baseY).toBe(1);
    expect(t.term.markers.map((m: any) => m.line)).toEqual([24]);
    expect(wrapper()).not.toBeNull();
    t.term.write('\n');
    t.term.flush();
    expect(t.term.markers).toHaveLength(1); // anchored once
  });

  it('content removed while waiting for the line feed is never shown', () => {
    const t = at(30, 23);
    t.segments.removeIframe('a');
    t.term.queueWrites = true;
    t.term.write('\n');
    t.term.flush();
    expect(t.term.markers).toEqual([]);
    expect(wrapper()).toBeNull();
  });
});

describe('SegmentManager: a screen clear takes content partly on the screen too (owner, bug 1)', () => {
  const write = (term: HeadlessTerminal, data: string) => new Promise<void>((resolve) => term.write(data, resolve));

  it("bash's Ctrl+L (ESC[H ESC[2J) removes content whose first row has scrolled above the screen", async () => {
    document.body.innerHTML = '';
    const term = new HeadlessTerminal({ cols: 40, rows: 10, allowProposedApi: true });
    (term as any).onRender = () => ({ dispose() {} }); // headless has no renderer
    (term as any).cellSize = () => undefined;
    const segments = new SegmentManager(createRoot());
    segments.init(term as any);
    const removed = vi.fn();
    segments.onRemoved = removed;
    for (let i = 0; i < 12; i++) await write(term, `filler ${i}\r\n`);
    segments.insertIframe('a', document.createElement('iframe'), 4);
    await write(term, '\r\n\r\n\r\n\r\n'); // the program's rows for it
    for (let i = 0; i < 7; i++) await write(term, `output ${i}\r\n`); // its first row goes above the screen
    const b = term.buffer.active;
    expect(b.baseY).toBeGreaterThan(12); // the content's first row is in the scrollback, its others on screen
    expect(b.baseY).toBeLessThan(12 + 4);
    await write(term, '\x1b[H\x1b[2J');
    expect(removed).toHaveBeenCalledWith('a', 'erased');
  });

  it('keeps content wholly above the screen, in the scrollback (ED 2 erases the screen only)', async () => {
    document.body.innerHTML = '';
    const term = new HeadlessTerminal({ cols: 40, rows: 10, allowProposedApi: true });
    (term as any).onRender = () => ({ dispose() {} });
    (term as any).cellSize = () => undefined;
    const segments = new SegmentManager(createRoot());
    segments.init(term as any);
    const removed = vi.fn();
    segments.onRemoved = removed;
    segments.insertIframe('a', document.createElement('iframe'), 2);
    await write(term, '\r\n\r\n');
    for (let i = 0; i < 20; i++) await write(term, `output ${i}\r\n`);
    await write(term, '\x1b[H\x1b[2J');
    expect(removed).not.toHaveBeenCalled();
  });
});

describe('SegmentManager: content placed by its rectangle (RFC 8.2 to 8.5)', () => {
  let root: HTMLElement;
  let manager: SegmentManager;
  let terminal: any;
  const place = (body: string) => parsePlacement(parseBody(`c;k=1;i=0;${body}`)!.keys)!;
  const lineFeeds = (n: number) => {
    for (let i = 0; i < n; i++) {
      if (terminal.buffer.active.cursorY < terminal.rows - 1) terminal.buffer.active.cursorY++;
      else terminal.buffer.active.baseY++;
      terminal.lineFeedCallbacks.forEach((cb: () => void) => cb());
    }
    terminal.scrollCallbacks.forEach((cb: (y: number) => void) => cb(0));
  };
  const items = () => [...root.querySelectorAll<HTMLElement>('.termpaper-content-item')];

  beforeEach(() => {
    document.body.innerHTML = '';
    root = createRoot();
    manager = new SegmentManager(root);
    terminal = createMockTerminal();
    terminal.buffer.active.cursorY = 4;
    manager.init(terminal);
  });

  it('places content that reserves no rows at once, in any column (RFC 8.3)', () => {
    terminal.buffer.active.cursorY = 23;
    terminal.buffer.active.cursorX = 12;
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('cb=2;nr') });
    expect(manager.isPending('a')).toBe(false);
    expect(items()[0].style.top).toBe(`${23 * 17}px`);
  });

  it('grows end-tied content with the output, follows a scroll, and never shrinks it (RFC 8.2)', () => {
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('cb=-0;nr') });
    lineFeeds(3);
    expect(manager.linesOf('a')).toEqual([4, 7]);
    terminal.buffer.active.cursorY = 5; // cursor up
    lineFeeds(0);
    terminal.onWriteParsed.mock.calls.forEach(([cb]: [() => void]) => cb());
    expect(manager.linesOf('a')).toEqual([4, 7]);
    terminal.buffer.active.cursorY = 23;
    lineFeeds(3); // the screen scrolls: lines move into the scrollback, the span keeps its buffer lines
    expect(manager.linesOf('a')).toEqual([4, 26]);
  });

  it('places the end row again at the cursor when its marker goes with its line (a scroll region)', () => {
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('ct=-1;cb=-0;nr') });
    lineFeeds(4);
    const end = terminal.markers[terminal.markers.length - 1];
    end.dispose();
    lineFeeds(1);
    expect(manager.linesOf('a')).toEqual([8, 9]);
  });

  it('keeps end-only content when its anchor leaves the scrollback; its span then starts at line 0 (RFC 8.7)', () => {
    const removed = vi.fn();
    manager.onRemoved = removed;
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('ct=-1;cb=-0;nr') });
    manager.insertIframe('b', document.createElement('iframe'), { placement: place('cb=-0;nr') });
    terminal.markers[0].dispose(); // a's anchor
    terminal.markers[2].dispose(); // b's anchor
    expect(removed.mock.calls).toEqual([['b', 'trimmed']]);
    expect(manager.linesOf('a')).not.toBeNull();
  });

  it('removes content by its rectangle: ED 2 takes end-tied content, whose end row is on the screen (RFC 8.7, A5)', () => {
    const removed = vi.fn();
    manager.onRemoved = removed;
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('cb=-0;nr') });
    lineFeeds(30); // the anchor scrolls far into the scrollback
    terminal.csi.get('J')([2]);
    expect(removed).toHaveBeenCalledWith('a', 'erased');
  });

  it('keeps a row inside any content\'s rectangle from collapsing, nr content included (RFC 8.1)', () => {
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('ct=1;cb=2;nr') });
    expect([4, 5, 6, 7].map((l) => manager.covers(l))).toEqual([false, true, true, false]);
  });

  it('erases and marks only the rows content reserved when l=r content ends', () => {
    terminal.queueWrites = true;
    manager.insertIframe('nr', document.createElement('iframe'), { placement: place('cb=2;nr') });
    terminal.flush();
    const done = vi.fn();
    manager.vacate('nr', done);
    terminal.flush();
    expect(terminal.eraseLines).not.toHaveBeenCalled();
  });

  it('tells the pane when content under the text appears and when the last goes (its default background then transparent)', () => {
    const under = vi.fn();
    manager.onUnderChange = under;
    manager.insertIframe('over', document.createElement('iframe'), { placement: { ...place('cb=2'), over: true } });
    expect(under).not.toHaveBeenCalled();
    manager.insertIframe('a', document.createElement('iframe'), 2);
    manager.insertIframe('b', document.createElement('iframe'), 2);
    expect(under.mock.calls).toEqual([[true]]);
    manager.removeIframe('a', false);
    manager.removeIframe('b', false);
    expect(under.mock.calls).toEqual([[true], [false]]);
    // Hidden with its buffer, it does not count.
    manager.insertIframe('c', document.createElement('iframe'), 2);
    terminal.switchBuffer('alternate');
    expect(under.mock.calls).toEqual([[true], [false], [true], [false]]);
  });

  it('gives the renderer each covered cell: the topmost under-text mask, and nf from any covering item (RFC 8.4)', () => {
    terminal.rows = 10;
    terminal.cols = 20;
    const changed = vi.fn();
    manager.contentLayers().onChange(changed);
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('cb=1;cl=0;cr=9'), blend: { ...DEFAULT_BLEND, mask: { kind: 'default' } } });
    manager.insertIframe('b', document.createElement('iframe'), { placement: place('cb=0;cl=5;cr=14'), blend: { ...DEFAULT_BLEND, noFg: true } });
    manager.insertIframe('c', document.createElement('iframe'), { placement: { ...place('cb=0;cl=12;cr=-0'), over: true }, blend: { ...DEFAULT_BLEND, noFg: true } });
    expect(changed).toHaveBeenCalled();
    const cover = manager.contentLayers().cover()!;
    const at = (row: number, col: number) => [cover.mask[row * 20 + col] === -1 ? null : cover.masks[cover.mask[row * 20 + col]].kind, cover.noFg[row * 20 + col]];
    // Row 4 is the anchor row: a covers columns 0–9 on rows 4 and 5, b (newer, *) columns 5–14 on row 4, c is over the text.
    expect([at(4, 0), at(4, 6), at(4, 13), at(4, 18), at(5, 6), at(6, 0)]).toEqual([
      ['default', 0], ['any', 1], ['any', 1], [null, 1], ['default', 0], [null, 0],
    ]);
    // Asked again with nothing moved: the same cover, the same version.
    expect(manager.contentLayers().cover()).toBe(cover);
    // Maximized content has no mask or nf (RFC 8.9).
    root.querySelectorAll<HTMLButtonElement>('button.termpaper-maximize-toggle')[1].click();
    expect(manager.contentLayers().cover()!.noFg[4 * 20 + 6]).toBe(0);
  });

  it('scales a page that states its size into its rectangle, and maps a press through the scale', () => {
    const frame = document.createElement('iframe');
    manager.insertIframe('a', frame, { placement: place('cb=9;cl=0;cr=19'), blend: { ...DEFAULT_BLEND, justify: 'lt' } });
    manager.setNatural('a', { width: 80, height: 85, statedWidth: true, statedHeight: true });
    // 160 × 170 px fits 80 × 85 at 2.
    expect([frame.style.width, frame.style.height, frame.style.transform]).toEqual(['80px', '85px', 'translate(0px, 0px) scale(2, 2)']);
    const wrapper = items()[0];
    wrapper.getBoundingClientRect = () => ({ left: 100, top: 50, right: 260, bottom: 220, width: 160, height: 170 } as DOMRect);
    expect(manager.under('a', 110, 60)).toBe(true);
  });

  it('freezes a tall item to its screen part, anchored to that part\'s top line (RFC 8.5)', () => {
    terminal.rows = 10;
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('cb=-0;nr') });
    terminal.buffer.active.cursorY = 9;
    lineFeeds(20); // the span runs from line 4 to line 29; the screen is lines 20–29
    expect(manager.linesOf('a')).toEqual([4, 29]);
    const slice = manager.stillSlice('a')!;
    expect(slice).toEqual({ top: 16 * 17, height: 10 * 17, width: 640 });
    expect(manager.freezeTo('a', document.createElement('img'), slice)).toBe(true);
    expect(manager.linesOf('a')).toEqual([20, 29]);
    // It no longer follows the output.
    lineFeeds(3);
    expect(manager.linesOf('a')).toEqual([20, 29]);
  });

  it('keeps a still of its last screen of rows for content scrolled back when it ends (RFC 8.5, R4)', () => {
    terminal.rows = 10;
    manager.insertIframe('a', document.createElement('iframe'), { placement: place('cb=14') });
    terminal.buffer.active.cursorY = 9;
    lineFeeds(40);
    const slice = manager.stillSlice('a')!;
    expect(slice).toEqual({ top: 5 * 17, height: 10 * 17, width: 640 });
  });
});

describe('SegmentManager: content under the text takes real presses (its shield over the WebGL addon\'s layers)', () => {
  it('lies its shield and buttons over the link layer\'s canvas (z-index 2), and its frame under the text', () => {
    document.body.innerHTML = '';
    loadAppStyles();
    const root = createRoot();
    const manager = new SegmentManager(root);
    manager.init(createMockTerminal());
    const frame = document.createElement('iframe');
    manager.insertIframe('a', frame, 2);
    const wrapper = root.querySelector<HTMLElement>('.termpaper-content-item')!;
    const shield = wrapper.querySelector<HTMLElement>('[data-termpaper-shield]')!;
    const button = wrapper.querySelector<HTMLElement>('.termpaper-content-button')!;
    const LINK_LAYER = 2; // vendor/xterm/addon-webgl/WebglRenderer.ts: new LinkRenderLayer(…, 2, …)
    expect(Number(getComputedStyle(shield).zIndex)).toBeGreaterThan(LINK_LAYER);
    expect(Number(getComputedStyle(button).zIndex)).toBeGreaterThan(Number(getComputedStyle(shield).zIndex));
    expect(getComputedStyle(frame).zIndex).toBe('-1');
  });
});
