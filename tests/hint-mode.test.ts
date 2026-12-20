// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import { HintMode } from '../src/hints/hint-mode';

describe('hint mode in a pane', () => {
  function pane(lines: string[]) {
    document.body.innerHTML = '<div id="c"><div class="xterm-screen"></div></div>';
    const container = document.getElementById('c')!;
    const terminal = {
      rows: lines.length,
      cols: 80,
      buffer: { active: { viewportY: 0, getLine: (y: number) => ({ translateToString: () => lines[y] ?? '' }) } },
      cellSize: () => ({ css: { width: 8, height: 16 } }),
    };
    const acted: [string, boolean][] = [];
    const mode = new HintMode(terminal as never, container as never, { act: (m, copy) => acted.push([m.text, copy]), patterns: () => [] });
    const key = (k: string, shiftKey = false) => mode.handleKey({ type: 'keydown', key: k, shiftKey, preventDefault() {} } as never);
    return { mode, container, acted, key };
  }

  it('labels each match at its cell, and acts on the one typed', () => {
    const { mode, container, acted, key } = pane(['go to https://a.io', 'or ./b/c.txt']);
    expect(mode.enter()).toBe(true);
    const labels = [...container.querySelectorAll<HTMLElement>('.hint-label')];
    expect(labels.map((l) => [l.textContent, l.style.left, l.style.top])).toEqual([['a', '48px', '0px'], ['s', '24px', '16px']]);
    key('s');
    expect(acted).toEqual([['./b/c.txt', false]]);
    expect(mode.active).toBe(false);
    expect(container.querySelector('.hint-layer')).toBeNull();
  });

  it('copies with Shift, and leaves on Escape or a key that is no label', () => {
    const { mode, acted, key } = pane(['https://a.io']);
    mode.enter();
    key('A', true);
    expect(acted).toEqual([['https://a.io', true]]);
    mode.enter();
    key('Escape');
    expect(mode.active).toBe(false);
    mode.enter();
    key('z');
    expect(mode.active).toBe(false);
    expect(acted).toHaveLength(1);
  });

  it('shows nothing where nothing matches', () => {
    const { mode } = pane(['plain words']);
    expect(mode.enter()).toBe(false);
    expect(mode.active).toBe(false);
  });
});
