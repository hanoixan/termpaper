/**
 * The vendored xterm's patch 40: folded rows. A fold hides scrollback rows from the display (scrolling, the
 * renderers' rows, mouse and selection coordinates) and keeps them in the buffer.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { Terminal } from '@xterm/xterm';

type Buf = {
  ydisp: number; ybase: number; displayLength: number;
  viewportLine(y: number): number; viewportY(row: number): number; displayRow(row: number): number;
};
type Core = { buffer: Buf; _renderService: { _renderer: { value: { renderRows(start: number, end: number): void } } } };
const core = (t: Terminal) => (t as unknown as { _core: Core })._core;
/** A marker on buffer line `line`. */
const at = (t: Terminal, line: number) => t.registerMarker(line - t.buffer.normal.baseY - t.buffer.normal.cursorY);
/** The next frame, for the viewport's sync a resize or a clear asks for to run before the terminal is disposed. */
const frame = () => new Promise((r) => requestAnimationFrame(r));
const write = (t: Terminal, s: string) => new Promise<void>((r) => t.write(s, r));
const text = (t: Terminal, y: number) => t.buffer.normal.getLine(y)?.translateToString(true) ?? '';
/** The rows the viewport shows, by buffer text. */
const shown = (t: Terminal) => Array.from({ length: t.rows }, (_, y) => text(t, core(t).buffer.viewportLine(y)));

/** A terminal opened in the document (jsdom), as scrolling needs its viewport. */
function opened(scrollback: number) {
  if (!window.matchMedia) {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: () => ({ matches: false, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {} }) });
  }
  const host = document.createElement('div');
  document.body.appendChild(host);
  const t = new Terminal({ cols: 10, rows: 5, scrollback, allowProposedApi: true });
  t.open(host);
  return t;
}

/** 30 numbered lines into a 5-row terminal: rows 0-24 are the scrollback (ybase 25). */
async function term() {
  const t = opened(100);
  await write(t, Array.from({ length: 30 }, (_, i) => `L${i}`).join('\r\n'));
  return t;
}

afterEach(() => document.body.replaceChildren());

describe('patch 40, folded rows', () => {
  it('hides the rows from the viewport and keeps them in the buffer', async () => {
    const t = await term();
    const b = core(t).buffer;
    expect(b.ybase).toBe(25);
    const fold = t.registerFold(at(t, 6), 4)!;  // rows 6-9
    expect(fold.marker.line).toBe(6);
    expect(fold.count).toBe(4);
    expect(b.displayLength).toBe(26);
    t.scrollToLine(4);
    expect(shown(t)).toEqual(['L4', 'L5', 'L10', 'L11', 'L12']);
    expect(text(t, 7)).toBe('L7');
    expect(t.buffer.normal.length).toBe(30);
    expect(b.viewportY(10)).toBe(2);
    await frame();
    t.dispose();
  });

  it('scrolls in display rows, to the top, to a line and back to the bottom', async () => {
    const t = await term();
    const b = core(t).buffer;
    t.registerFold(at(t, 0), 5);  // rows 0-4
    t.scrollToTop();
    expect(b.ydisp).toBe(5);
    expect(shown(t)[0]).toBe('L5');
    t.scrollLines(1);
    expect(b.ydisp).toBe(6);
    t.scrollLines(-3);
    expect(b.ydisp).toBe(5);
    t.scrollToBottom();
    expect(b.ydisp).toBe(25);
    expect(shown(t)).toEqual(['L25', 'L26', 'L27', 'L28', 'L29']);
    await frame();
    t.dispose();
  });

  it('moves a view on folded rows off them, and dispose unfolds', async () => {
    const t = await term();
    const b = core(t).buffer;
    t.scrollToLine(7);
    const fold = t.registerFold(at(t, 5), 5)!;  // rows 5-9
    expect(b.ydisp).toBe(10);
    let fired = 0;
    fold.onDispose(() => fired++);
    t.onFoldsChanged(() => fired++);
    fold.dispose();
    expect(fold.isDisposed).toBe(true);
    expect(fired).toBe(2);
    expect(b.displayLength).toBe(30);
    t.scrollToLine(5);
    expect(shown(t)[0]).toBe('L5');
    await frame();
    t.dispose();
  });

  it('refuses rows on the screen, overlaps, empty folds and the alternate buffer', async () => {
    const t = await term();
    const m = at(t, 15);
    expect(t.registerFold(m, 0)).toBeUndefined();
    expect(t.registerFold(m, 11)).toBeUndefined();  // reaches row 25, the screen's top
    expect(t.registerFold(m, 10)).toBeDefined();
    expect(t.registerFold(at(t, 13), 3)).toBeUndefined();  // rows 13-15 overlap
    await write(t, '\x1b[?1049h');
    expect(t.registerFold(at(t, 0), 1)).toBeUndefined();
    await frame();
    t.dispose();
  });

  it('is disposed when its first row is trimmed, by a reset and by a clear', async () => {
    const t = opened(10);
    await write(t, Array.from({ length: 15 }, (_, i) => `L${i}`).join('\r\n'));
    const trimmed = t.registerFold(at(t, 0), 2)!;  // rows 0-1
    const cleared = t.registerFold(at(t, 5), 2)!;
    await write(t, '\r\nmore');
    expect(trimmed.isDisposed).toBe(true);
    expect(cleared.isDisposed).toBe(false);
    t.clear();
    expect(cleared.isDisposed).toBe(true);
    await write(t, Array.from({ length: 12 }, (_, i) => `M${i}`).join('\r\n'));
    const reset = t.registerFold(at(t, 2), 2)!;
    t.reset();
    expect(reset.isDisposed).toBe(true);
    await frame();
    t.dispose();
  });

  it('is disposed by ED 3 and by a reflow', async () => {
    const t = await term();
    const ed3 = t.registerFold(at(t, 5), 2)!;
    await write(t, '\x1b[3J');
    expect(ed3.isDisposed).toBe(true);
    await write(t, '\r\n' + Array.from({ length: 10 }, (_, i) => `N${i}`).join('\r\n'));
    const reflow = t.registerFold(at(t, 2), 2)!;
    t.resize(12, 5);
    expect(reflow.isDisposed).toBe(true);
    await frame();
    t.dispose();
  });

  it('draws the rows the viewport shows in the DOM renderer', async () => {
    const t = await term();
    const host = t.element!;
    t.registerFold(at(t, 6), 4);  // rows 6-9
    t.scrollToLine(4);
    core(t)._renderService._renderer.value.renderRows(0, 4);
    const rows = Array.from(host.querySelectorAll('.xterm-rows > div'), (e) => e.textContent?.trim());
    expect(rows).toEqual(['L4', 'L5', 'L10', 'L11', 'L12']);
    await frame();
    t.dispose();
  });
});
