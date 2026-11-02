import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { SerializeAddon } from '@xterm/addon-serialize';
import { MiniSplit, setMiniSplitOff } from '../src/mini-split';

const write = (t: Terminal, d: string) => new Promise<void>((r) => t.write(d, r));

describe('MiniSplit renderer', () => {
  it('gives the terminal it opens the renderer the pane has, and follows the pane\'s background', async () => {
    // jsdom has no matchMedia, which xterm's open asks for its pixel ratio.
    window.matchMedia ??= (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
    const host = document.createElement('div');
    document.body.appendChild(host);
    const main = new Terminal({ cols: 20, rows: 8, allowProposedApi: true });
    main.open(host);
    const serializer = new SerializeAddon();
    main.loadAddon(serializer as never);
    await write(main, Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\r\n'));
    const setTransparentBackground = vi.fn();
    const renderer = vi.fn(() => ({ setTransparentBackground, mode: 'webgl' }));
    const mini = new MiniSplit(main, host, serializer, { input: () => {}, onKey: () => false, onFocus: () => {}, renderer });
    main.scrollLines(-5);
    mini.update();
    expect(mini.isOpen).toBe(true);
    expect(renderer).toHaveBeenCalledTimes(1);
    mini.setTransparentBackground(true);
    expect(setTransparentBackground).toHaveBeenCalledWith(true);
    // Settings change the pane's font while it is scrolled back (main.ts updates the mini split after).
    main.options.fontFamily = 'Fira Code';
    mini.update();
    expect((mini as unknown as { term: Terminal }).term.options.fontFamily).toBe('Fira Code');
    // TERMPAPER_NO_MINI_SPLIT=1: none, whatever the setting.
    setMiniSplitOff(true);
    mini.update();
    expect(mini.isOpen).toBe(false);
    setMiniSplitOff(false);
    mini.dispose();
    main.dispose();
  });
});
