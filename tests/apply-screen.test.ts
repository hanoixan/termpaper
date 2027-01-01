import { describe, expect, it, vi } from 'vitest';
import { applyScreen, type ScreenTerminal } from '../src/terminal-screen';

/** A terminal with a 10 x 20 px cell, 8 px padding on its text, in a host element. */
function fake(cols: number, rows: number): ScreenTerminal & { host: HTMLElement; resize: ReturnType<typeof vi.fn> } {
  const host = document.createElement('div');
  const element = document.createElement('div');
  element.style.padding = '8px';
  host.appendChild(element);
  const t = {
    cols, rows, element, host,
    resize: vi.fn((c: number, r: number) => { t.cols = c; t.rows = r; }),
    cellSize: () => ({ css: { width: 10, height: 20 }, device: { width: 10, height: 20 } }),
    // A blank screen: a clipped one shows its lower left.
    buffer: { active: { baseY: 0, getLine: () => ({ translateToString: () => '', getCell: () => ({ getChars: () => '', getWidth: () => 1 }) }) } },
  };
  return t;
}

describe('applyScreen', () => {
  it('fitting: resizes to what fits, and nothing is clipped', () => {
    const t = fake(80, 24);
    applyScreen(t, { cols: 50, rows: 10 }, { fitting: true });
    expect(t.resize).toHaveBeenCalledWith(50, 10);
    expect(t.host.classList.contains('screen-clipped')).toBe(false);
    expect(t.element!.style.width).toBe('');
  });

  it('unfocused and smaller: keeps its screen, shown from its lower-left corner', () => {
    const t = fake(80, 24);
    applyScreen(t, { cols: 6, rows: 4 }, { fitting: false });
    expect(t.resize).not.toHaveBeenCalled();
    expect(t.host.classList.contains('screen-clipped')).toBe(true);
    // The whole screen laid out: cells, the text's padding, the scroll bar's gutter.
    expect(t.element!.style.width).toBe(`${80 * 10 + 16 + 15}px`);
    expect(t.element!.style.height).toBe(`${24 * 20 + 16}px`);
  });

  it('unfocused and larger along one axis: grows along it', () => {
    const t = fake(80, 24);
    applyScreen(t, { cols: 120, rows: 4 }, { fitting: false });
    expect(t.resize).toHaveBeenCalledWith(120, 24);
    expect(t.host.classList.contains('screen-clipped')).toBe(true);
  });

  it('a first fit from a base size (the box with the mode off) takes it', () => {
    const t = fake(80, 24);
    applyScreen(t, { cols: 6, rows: 4 }, { fitting: false, base: { cols: 60, rows: 30 } });
    expect(t.resize).toHaveBeenCalledWith(60, 30);
  });

  it('back to fitting: the clip goes', () => {
    const t = fake(80, 24);
    applyScreen(t, { cols: 6, rows: 4 }, { fitting: false });
    applyScreen(t, { cols: 100, rows: 30 }, { fitting: true });
    expect(t.host.classList.contains('screen-clipped')).toBe(false);
    expect(t.element!.style.width).toBe('');
    expect(t.element!.style.height).toBe('');
  });
});
