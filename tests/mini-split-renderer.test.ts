import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { SerializeAddon } from '@xterm/addon-serialize';
import { MiniSplit, miniSplitPageKey, setMiniSplitOff } from '../src/mini-split';

const write = (t: Terminal, d: string) => new Promise<void>((r) => t.write(d, r));

/** A pane's terminal with 30 lines in an 8-row screen, and its mini split. */
async function pane(hooks: Partial<ConstructorParameters<typeof MiniSplit>[3]> = {}) {
  // jsdom has no matchMedia, which xterm's open asks for its pixel ratio.
  window.matchMedia ??= (() => ({ matches: false, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {} })) as never;
  const host = document.createElement('div');
  document.body.appendChild(host);
  const main = new Terminal({ cols: 20, rows: 8, allowProposedApi: true });
  main.open(host);
  const serializer = new SerializeAddon();
  main.loadAddon(serializer as never);
  await write(main, Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\r\n'));
  const typed: string[] = [];
  const mini = new MiniSplit(main, host, serializer, { input: (d) => typed.push(d), onKey: () => false, onFocus: () => {}, ...hooks });
  const done = () => {
    mini.dispose();
    main.dispose();
    host.remove();
  };
  return { host, main, mini, typed, done };
}

const strip = (mini: MiniSplit) => mini.terminal!.textarea!;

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

describe('MiniSplit and a full-screen program', () => {
  it('stays open on the program\'s screen, holds the scrolled view above, and lets it go after', async () => {
    const { main, mini, done } = await pane();
    const hold = vi.spyOn(main, 'holdRendering');
    main.focus();
    main.scrollLines(-5);
    mini.update();
    const y = main.buffer.normal.viewportY;
    const both = async (d: string) => {
      mini.write(new TextEncoder().encode(d));
      await write(main, d);
    };
    await both('\x1b[?1049h\x1b[Hfull screen');
    expect(main.buffer.active.type).toBe('alternate');
    expect(mini.isOpen).toBe(true);
    expect(mini.hasFocus()).toBe(true);
    expect(mini.terminal!.buffer.active.type).toBe('alternate');
    expect(hold).toHaveBeenLastCalledWith(true);
    // A scroll on the program's screen (its viewport's, whose scroll area shrank to the screen).
    main.scrollLines(1);
    await both('\x1b[?1049l\r\nmore output\r\n');
    expect(main.buffer.active.type).toBe('normal');
    expect(main.buffer.active.viewportY).toBe(y);
    expect(mini.isOpen).toBe(true);
    expect(hold).toHaveBeenLastCalledWith(false);
    done();
  });

  it('does not open for a full-screen program started at the bottom', async () => {
    const { main, mini, done } = await pane();
    await write(main, '\x1b[?1049h\x1b[Hfull screen');
    mini.update();
    expect(mini.isOpen).toBe(false);
    done();
  });
});

describe('xterm (vendored): a scrolled-back view and the alternate screen', () => {
  it('keeps the normal buffer scrolled back through a scroll on the alternate screen (PATCHES.md 22)', async () => {
    const { main, done } = await pane();
    main.scrollLines(-5);
    const y = main.buffer.active.viewportY;
    await write(main, '\x1b[?1049h');
    main.scrollLines(1);
    await write(main, '\x1b[?1049l\r\nnew line after the program\r\n');
    expect(main.buffer.active.viewportY).toBe(y);
    done();
  });
});

describe('MiniSplit keyboard', () => {
  it("takes the pane's focus when it opens, keeps it, and gives it back when it closes", async () => {
    const { main, mini, done } = await pane();
    main.focus();
    expect(document.activeElement).toBe(main.textarea);
    main.scrollLines(-5);
    mini.update();
    expect(mini.isOpen).toBe(true);
    expect(document.activeElement).toBe(strip(mini));
    // A focus given to the pane's own terminal (a click in the scrolled view, a move from another pane).
    main.focus();
    expect(document.activeElement).toBe(strip(mini));
    main.scrollToBottom();
    mini.update();
    expect(mini.isOpen).toBe(false);
    expect(document.activeElement).toBe(main.textarea);
    done();
  });

  it('leaves the focus where it was when the pane had none', async () => {
    const { main, mini, done } = await pane();
    const elsewhere = document.createElement('input');
    document.body.appendChild(elsewhere);
    elsewhere.focus();
    main.scrollLines(-5);
    mini.update();
    expect(mini.isOpen).toBe(true);
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
    done();
  });

  it("stops input scrolling the pane's view while open, and gives it back after", async () => {
    const { main, mini, done } = await pane();
    expect(main.options.scrollOnUserInput).toBe(true);
    main.scrollLines(-5);
    mini.update();
    expect(main.options.scrollOnUserInput).toBe(false);
    const y = main.buffer.active.viewportY;
    main.paste('typed while scrolled back');
    expect(main.buffer.active.viewportY).toBe(y);
    mini.close();
    expect(main.options.scrollOnUserInput).toBe(true);
    done();
  });

  it("copies the scrolled view's selection from the strip", async () => {
    const { main, mini, done } = await pane({ selection: () => 'line 12' });
    main.scrollLines(-5);
    mini.update();
    const data = new Map<string, string>();
    const event = new Event('copy', { bubbles: true, cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { setData: (k: string, v: string) => data.set(k, v) } });
    strip(mini).dispatchEvent(event);
    expect(data.get('text/plain')).toBe('line 12');
    expect(event.defaultPrevented).toBe(true);
    done();
  });

  it('takes Shift+PageUp and Shift+PageDown for the scrolled view, and nothing else', () => {
    const key = (k: string, mods: Partial<KeyboardEvent> = {}) => ({ type: 'keydown', key: k, shiftKey: true, altKey: false, ctrlKey: false, metaKey: false, ...mods });
    expect(miniSplitPageKey(key('PageUp'))).toBe(-1);
    expect(miniSplitPageKey(key('PageDown'))).toBe(1);
    expect(miniSplitPageKey(key('PageUp', { shiftKey: false }))).toBeNull();
    expect(miniSplitPageKey(key('PageDown', { ctrlKey: true }))).toBeNull();
    expect(miniSplitPageKey(key('PageUp', { type: 'keyup' }))).toBeNull();
    expect(miniSplitPageKey(key('a'))).toBeNull();
  });
});
