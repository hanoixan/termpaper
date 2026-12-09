/**
 * The vendored xterm's cursor patches (vendor/xterm/PATCHES.md): the blink interval (28), the faint bar
 * and faint underline cursors (29), the window's focus (31), the underline's place (36) and the cursor kept by
 * a drawing of other rows (37).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Terminal, type ITerminalOptions } from '@xterm/xterm';
import { CursorBlinkStateManager } from 'browser/renderer/shared/CursorBlinkStateManager';
import { FAINT_CURSOR_OPACITY } from 'browser/renderer/shared/Constants';
import { RectangleRenderer } from 'xterm-webgl/RectangleRenderer';
import { underbarTop, underbarInk } from 'xterm-webgl/UnderbarCursor';
import { WebglRenderer } from 'xterm-webgl/WebglRenderer';
import { RenderModel } from 'xterm-webgl/RenderModel';
import { CellColorResolver } from 'browser/renderer/shared/CellColorResolver';
import { CellData } from 'common/buffer/CellData';

/** The faint bar: the vendored xterm's (patch 29), not in the npm typings the type check reads. */
const FAINT_BAR = 'faintBar' as ITerminalOptions['cursorInactiveStyle'];
/** The faint underline, the same. */
const FAINT_UNDERLINE = 'faintUnderline' as ITerminalOptions['cursorInactiveStyle'];

/** The browser service the blink needs: focused, its window this one. */
const browser = (focused = true) => ({ isFocused: focused, window }) as unknown as ConstructorParameters<typeof CursorBlinkStateManager>[1];

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

/** A terminal opened in the page (jsdom has no matchMedia, which xterm's pixel ratio monitor asks). */
function opened(options: ConstructorParameters<typeof Terminal>[0]): { term: Terminal; host: HTMLElement } {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const term = new Terminal(options);
  term.open(host);
  return { term, host };
}

describe('patch 28, the blink interval', () => {
  it('is an option, 600 ms by default, a whole number of ms at least 1', () => {
    expect(new Terminal().options.cursorBlinkInterval).toBe(600);
    expect(new Terminal({ cursorBlinkInterval: 500 }).options.cursorBlinkInterval).toBe(500);
    expect(new Terminal({ cursorBlinkInterval: 0 }).options.cursorBlinkInterval).toBe(1);
    expect(new Terminal({ cursorBlinkInterval: 250.7 }).options.cursorBlinkInterval).toBe(250);
  });

  it('hides and shows the cursor every interval', () => {
    vi.useFakeTimers();
    const blink = new CursorBlinkStateManager(() => {}, browser(), 500);
    let now = 0;
    const at = (ms: number) => {
      vi.advanceTimersByTime(ms - now);
      now = ms;
      return blink.isCursorVisible;
    };
    expect([at(499), at(501), at(999), at(1001), at(1499), at(1501)]).toEqual([true, false, false, true, true, false]);
    blink.dispose();
  });

  it('keeps upstream\'s 600 ms without one', () => {
    vi.useFakeTimers();
    const blink = new CursorBlinkStateManager(() => {}, browser());
    vi.advanceTimersByTime(590);
    expect(blink.isCursorVisible).toBe(true);
    vi.advanceTimersByTime(30);
    expect(blink.isCursorVisible).toBe(false);
    blink.dispose();
  });

  it('sets the DOM renderer\'s blink period to twice it', () => {
    const { term } = opened({ cursorBlink: true, cursorBlinkInterval: 500 });
    const css = [...document.querySelectorAll('style')].map((s) => s.textContent).join('\n');
    expect(css).toMatch(/animation: blink_bar_\S+ 1000ms step-end infinite;/);
    expect(css).toMatch(/animation: blink_underline_\S+ 1000ms step-end infinite;/);
    term.dispose();
  });
});

/** The row the DOM renderer makes for row 0 with `inactive` (jsdom lays out nothing, so it draws none itself), not focused, and its stylesheet. */
async function domRow(inactive: string): Promise<{ cursor: HTMLElement | undefined; css: string; term: Terminal }> {
  const { term } = opened({ cursorInactiveStyle: inactive as ITerminalOptions['cursorInactiveStyle'], theme: { cursor: '#ffffff' } });
  await new Promise<void>((done) => term.write('ab', done));
  type Renderer = { _rowFactory: { createRow(...args: unknown[]): HTMLElement[] }; _widthCache: unknown };
  const core = (term as unknown as { _core: { _renderService: { _renderer: { value: Renderer } }; buffer: { lines: { get(i: number): unknown } } } })._core;
  const renderer = core._renderService._renderer.value;
  // As after a first focus or key (xterm draws no cursor before).
  (term as unknown as { _core: { coreService: { isCursorInitialized: boolean } } })._core.coreService.isCursorInitialized = true;
  const spans = renderer._rowFactory.createRow(core.buffer.lines.get(0), 0, true, 'block', inactive, 2, false, 9, renderer._widthCache, -1, -1);
  const css = [...document.querySelectorAll('style')].map((st) => st.textContent).join('\n');
  return { cursor: spans.find((span) => span.classList.contains('xterm-cursor')), css, term };
}

/** The WebGL renderer's cursor rectangles for `style` (x, y, width, height in device pixels; alpha), its cells 10 by 20, the cursor's colour opaque white. */
function webglCursor(style: string, cursorWidth = 2): { x: number; y: number; w: number; h: number; alpha: number }[] {
  const r = Object.create(RectangleRenderer.prototype) as Record<string, unknown> & { updateCursor(model: unknown): void };
  r._dimensions = { device: { cell: { width: 10, height: 20 }, char: { width: 10, height: 20, top: 0, left: 0 }, canvas: { width: 100, height: 100 } } };
  r._terminal = { options: { fontFamily: 'monospace', fontSize: 15 } };
  r._verticesCursor = { attributes: new Float32Array(64), count: 0 };
  r._cursorFloat = new Float32Array([1, 1, 1, 1]);
  r._cursorFaintFloat = new Float32Array([1, 1, 1, FAINT_CURSOR_OPACITY]);
  r.updateCursor({ cursor: { x: 2, y: 1, width: 1, style, cursorWidth, dpr: 1 } });
  const v = r._verticesCursor as { attributes: Float32Array; count: number };
  return [...Array(v.count).keys()].map((i) => {
    const a = v.attributes.subarray(i * 8, i * 8 + 8);
    return { x: Math.round(a[0]! * 100), y: Math.round(a[1]! * 100), w: Math.round(a[2]! * 100), h: Math.round(a[3]! * 100), alpha: Math.round(a[7]! * 100) / 100 };
  });
}

describe('patch 29, the faint bar cursor', () => {
  it('is an inactive style', () => {
    expect(new Terminal({ cursorInactiveStyle: FAINT_BAR }).options.cursorInactiveStyle).toBe('faintBar');
    expect(new Terminal({ cursorInactiveStyle: FAINT_UNDERLINE }).options.cursorInactiveStyle).toBe('faintUnderline');
    expect(FAINT_CURSOR_OPACITY).toBeGreaterThan(0);
    expect(FAINT_CURSOR_OPACITY).toBeLessThan(0.5);
  });

  it('is drawn by the DOM renderer as the bar, in the cursor\'s colour at a low opacity', async () => {
    const { term } = opened({ cursorInactiveStyle: FAINT_BAR, theme: { cursor: '#ffffff' } });
    await new Promise<void>((done) => term.write('ab', done));
    // The row as the DOM renderer makes it (jsdom lays out nothing, so it draws none itself), not focused.
    type Renderer = { _rowFactory: { createRow(...args: unknown[]): HTMLElement[] }; _widthCache: unknown };
    const core = (term as unknown as { _core: { _renderService: { _renderer: { value: Renderer } }; buffer: { lines: { get(i: number): unknown } } } })._core;
    const renderer = core._renderService._renderer.value;
    // As after a first focus or key (xterm draws no cursor before).
    (term as unknown as { _core: { coreService: { isCursorInitialized: boolean } } })._core.coreService.isCursorInitialized = true;
    const spans = renderer._rowFactory.createRow(core.buffer.lines.get(0), 0, true, 'block', 'faintBar', 2, false, 9, renderer._widthCache, -1, -1);
    const cursor = spans.find((span) => span.classList.contains('xterm-cursor'));
    expect(cursor?.classList.contains('xterm-cursor-faint-bar')).toBe(true);
    const css = [...document.querySelectorAll('style')].map((st) => st.textContent).join('\n');
    const alpha = Math.round(FAINT_CURSOR_OPACITY * 255).toString(16).padStart(2, '0');
    expect(css).toContain(`xterm-cursor-faint-bar { box-shadow: 1px 0 0 #ffffff${alpha} inset;`);
    term.dispose();
  });

  it('is drawn by the DOM renderer as the underline too, in the cursor\'s colour at a low opacity', async () => {
    const { cursor, css, term } = await domRow('faintUnderline');
    expect(cursor?.classList.contains('xterm-cursor-faint-underline')).toBe(true);
    expect(cursor?.classList.contains('xterm-cursor-underline')).toBe(false);
    const alpha = Math.round(FAINT_CURSOR_OPACITY * 255).toString(16).padStart(2, '0');
    expect(css).toContain(`xterm-cursor-faint-underline { border-bottom: 1px #ffffff${alpha}; border-bottom-style: solid; height: calc(100% - 1px);`);
    term.dispose();
  });

  it('is drawn by the WebGL renderer as the bar or the underline, at the faint opacity', () => {
    expect(webglCursor('bar')).toEqual([{ x: 20, y: 20, w: 2, h: 20, alpha: 1 }]);
    expect(webglCursor('faintBar')).toEqual([{ x: 20, y: 20, w: 2, h: 20, alpha: FAINT_CURSOR_OPACITY }]);
    // The underline one device pixel high, the cell's width; at the cell's foot here, where jsdom measures no font
    // (with one, just under its `_`: patch 36).
    expect(webglCursor('underline')).toEqual([{ x: 20, y: 39, w: 10, h: 1, alpha: 1 }]);
    expect(webglCursor('faintUnderline')).toEqual([{ x: 20, y: 39, w: 10, h: 1, alpha: FAINT_CURSOR_OPACITY }]);
    expect(webglCursor('outline')).toHaveLength(4);
    expect(webglCursor('none')).toEqual([]);
  });
});

describe('patch 31, the window\'s focus', () => {
  /** The terminal's internals the patch works on. */
  const core = (term: Terminal) => (term as unknown as { _core: { _coreBrowserService: { isFocused: boolean }; _renderService: { handleFocus(): void; handleBlur(): void }; element: HTMLElement; coreService: { isCursorInitialized: boolean } } })._core;

  /** The page's focused element `el`, with no focus event (as a webview leaves it out), and the window's focus `on`. */
  function pageFocus(el: Element | null, on: boolean): void {
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => el ?? document.body });
    Object.defineProperty(document, 'hasFocus', { configurable: true, value: () => on });
  }

  afterEach(() => {
    delete (document as { activeElement?: unknown }).activeElement;
    delete (document as { hasFocus?: unknown }).hasFocus;
  });

  it('gives the renderer the focus when the window gets it with the textarea already focused', () => {
    const { term } = opened({ cursorBlink: true });
    const c = core(term);
    const focus = vi.spyOn(c._renderService, 'handleFocus');
    pageFocus(term.textarea!, false);
    expect(c._coreBrowserService.isFocused).toBe(false);
    pageFocus(term.textarea!, true);
    window.dispatchEvent(new FocusEvent('focus'));
    expect(focus).toHaveBeenCalledTimes(1);
    expect(c._coreBrowserService.isFocused).toBe(true);
    expect(c.element.classList.contains('focus')).toBe(true);
    expect(c.coreService.isCursorInitialized).toBe(true);
    term.dispose();
  });

  it('leaves a terminal whose textarea is not the focused element', () => {
    const { term } = opened({ cursorBlink: true });
    const c = core(term);
    const focus = vi.spyOn(c._renderService, 'handleFocus');
    pageFocus(document.body, true);
    window.dispatchEvent(new FocusEvent('focus'));
    expect(focus).not.toHaveBeenCalled();
    expect(c._coreBrowserService.isFocused).toBe(false);
    term.dispose();
  });

  it('tells the renderer at the window\'s blur, and stops listening once disposed', () => {
    const { term } = opened({ cursorBlink: true });
    const c = core(term);
    const blur = vi.spyOn(c._renderService, 'handleBlur');
    window.dispatchEvent(new FocusEvent('blur'));
    expect(blur).toHaveBeenCalledTimes(1);
    term.dispose();
    window.dispatchEvent(new FocusEvent('blur'));
    expect(blur).toHaveBeenCalledTimes(1);
  });
});

describe('patch 36, the underline cursors under the font\'s underbar', () => {
  it('draws the line just under where `_` ends, not at the foot of a cell its font leaves room below', () => {
    // A 20 px cell, the glyph box the whole cell; `_` ends 4 px above the box's foot: the line's top at 16.
    expect(underbarTop(20, 0, 20, -4, 1)).toBe(16);
    // With line height, the glyph box is centred: 2 px down, so 18.
    expect(underbarTop(24, 2, 20, -4, 1)).toBe(18);
    // A whole pixel.
    expect(underbarTop(20, 0, 20, -3.4, 1)).toBe(17);
  });

  it('keeps the line in its cell, with room for its height', () => {
    expect(underbarTop(20, 0, 20, 3, 2)).toBe(18); // ink below the cell: at its foot
    expect(underbarTop(20, 0, 20, -40, 1)).toBe(0);
  });

  it('measures nothing without a canvas, and the cell\'s foot is kept then', () => {
    // jsdom has no 2D context: null, so the renderer draws the line at the foot as upstream.
    expect(underbarInk('monospace', 15)).toBeNull();
  });
});

describe('patch 37, the cursor kept by a drawing of other rows', () => {
  type Cursor = { x: number; y: number; style: string } | undefined;
  type Model = { cursor: Cursor; resize(cols: number, rows: number): void; selection: unknown };
  type Core = { coreService: { isCursorInitialized: boolean }; _coreBrowserService: { isFocused: boolean } } & Record<string, unknown>;
  const coreOf = (term: Terminal) => (term as unknown as { _core: Core })._core;

  /**
   * The WebGL renderer's model update over `term`: the renderer made without its WebGL context (jsdom has none),
   * its GL passes stubbed. Its model's cursor is what the cursor pass draws.
   */
  function webglModel(term: Terminal): { update(start: number, end: number): void; cursor(): Cursor } {
    const core = coreOf(term);
    const model = new RenderModel() as unknown as Model;
    model.resize(term.cols, term.rows);
    const r = Object.create(WebglRenderer.prototype) as Record<string, unknown> & { _updateModel(start: number, end: number): void };
    Object.assign(r, {
      _terminal: term,
      _core: core,
      _model: model,
      _workCell: new CellData(),
      _bindings: new Int32Array(0),
      _fgColors: new Uint8Array(0),
      _overlay: new Uint32Array(0),
      _content: new Uint8Array(0),
      _contentCover: null,
      _characterJoinerService: { getJoinedCharacters: () => [] },
      _coreService: core.coreService,
      _coreBrowserService: core._coreBrowserService,
      _themeService: core._themeService,
      _decorationService: core._decorationService,
      _cursorBlinkStateManager: { value: undefined },
      _textureRenderer: { value: undefined },
      _glyphRenderer: { value: { updateCell: () => {} } },
      _rectangleRenderer: { value: { updateBackgrounds: () => {}, updateOverlay: () => {}, updateCursor: () => {} } },
      dimensions: { device: { cell: { width: 10, height: 20 } } },
      _devicePixelRatio: 1,
    });
    r._cellColorResolver = new CellColorResolver(term, core.optionsService as never, model.selection as never, core._decorationService as never, core._coreBrowserService as never, core._themeService as never);
    return { update: (start, end) => r._updateModel(start, end), cursor: () => model.cursor };
  }

  async function written(text: string, options: ConstructorParameters<typeof Terminal>[0] = {}): Promise<Terminal> {
    const { term } = opened({ cursorStyle: 'underline', cursorInactiveStyle: FAINT_UNDERLINE, ...options });
    await new Promise<void>((done) => term.write(text, done));
    coreOf(term).coreService.isCursorInitialized = true; // as after a first focus or key
    return term;
  }

  it('keeps the cursor when a drawing holds rows above or below it (WSLg\'s follow-up drawing of row 0)', async () => {
    const term = await written('one\r\ntwo\r\nthree');
    const gl = webglModel(term);
    gl.update(0, term.rows - 1);
    expect(gl.cursor()).toMatchObject({ x: 5, y: 2, style: 'faintUnderline' });
    // Upstream cleared the model's cursor and set it again only where its row was drawn: no cursor was drawn.
    gl.update(0, 0);
    expect(gl.cursor()).toMatchObject({ x: 5, y: 2, style: 'faintUnderline' });
    gl.update(3, 5);
    expect(gl.cursor()).toMatchObject({ x: 5, y: 2, style: 'faintUnderline' });
    term.dispose();
  });

  it('draws it in the style of the moment: focused, at a drawing of other rows after the focus', async () => {
    const term = await written('one\r\ntwo');
    const gl = webglModel(term);
    gl.update(0, term.rows - 1);
    expect(gl.cursor()?.style).toBe('faintUnderline');
    Object.defineProperty(coreOf(term)._coreBrowserService, 'isFocused', { configurable: true, get: () => true });
    gl.update(0, 0);
    expect(gl.cursor()).toMatchObject({ x: 3, y: 1, style: 'underline' });
    term.dispose();
  });

  it('draws none where the cursor is off the viewport (scrolled back)', async () => {
    const term = await written('1\r\n2\r\n3\r\n4\r\n5\r\n6', { rows: 3, scrollback: 10 });
    term.scrollToTop();
    const gl = webglModel(term);
    gl.update(0, 0);
    expect(gl.cursor()).toBeUndefined();
    gl.update(0, term.rows - 1);
    expect(gl.cursor()).toBeUndefined();
    term.dispose();
  });
});
