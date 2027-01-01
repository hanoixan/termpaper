import { describe, expect, it, vi } from 'vitest';
import { Terminal } from '@xterm/xterm';
import { SerializeAddon } from '@xterm/addon-serialize';
import { MiniSplit, miniSplitPageKey, programColorSequence, setMiniSplitOff, wheelRows } from '../src/mini-split';
import { useClipboardForChecks } from '../src/clipboard';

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
    // Settings change the pane's font while it is scrolled back (window/settings.ts updates the mini split after).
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
    // Each terminal parses on its own timer: the strip's waited for too (on a busy CI runner it had not yet).
    const both = async (d: string) => {
      mini.write(new TextEncoder().encode(d));
      await write(main, d);
      if (mini.terminal) await write(mini.terminal, '');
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

describe('MiniSplit while a full-screen program runs from it', () => {
  const both = async (main: Terminal, mini: MiniSplit, d: string) => {
    mini.write(new TextEncoder().encode(d));
    await write(main, d);
    if (mini.terminal) await write(mini.terminal, '');
  };
  /** The pane scrolled back with the strip open and a program on the alternate screen. */
  async function held(hooks: Partial<ConstructorParameters<typeof MiniSplit>[3]> = {}) {
    const p = await pane(hooks);
    p.main.focus();
    p.main.scrollLines(-5);
    p.mini.update();
    await both(p.main, p.mini, '\x1b[?1049h\x1b[Hfull screen');
    return p;
  }

  it('covers the held view: a press, drag and wheel there reach neither the program nor a selection', async () => {
    const { main, mini, host, done } = await held();
    expect(mini.holding).toBe(true);
    const cover = host.querySelector<HTMLElement>('.mini-split-held')!;
    expect(cover).not.toBeNull();
    const sent: string[] = [];
    main.onData((d) => sent.push(d));
    const at = { clientX: 5, clientY: 5, bubbles: true, cancelable: true };
    for (const type of ['mousedown', 'mousemove', 'mouseup'] as const) {
      const e = new MouseEvent(type, at);
      cover.dispatchEvent(e);
      expect(e.defaultPrevented).toBe(true);
    }
    const wheel = new WheelEvent('wheel', { ...at, deltaY: -100 });
    cover.dispatchEvent(wheel);
    expect(wheel.defaultPrevented).toBe(true);
    expect(sent).toEqual([]);
    expect(main.hasSelection()).toBe(false);
    await both(main, mini, '\x1b[?1049l');
    expect(mini.holding).toBe(false);
    expect(host.querySelector('.mini-split-held')).toBeNull();
    done();
  });

  it('stays open and held across a resize on the program\'s screen', async () => {
    const { main, mini, done } = await held();
    main.resize(main.cols + 2, main.rows);
    expect(mini.isOpen).toBe(true);
    expect(mini.holding).toBe(true);
    done();
  });

  it('does not open over a program that was already on the alternate screen', async () => {
    const { main, mini, done } = await pane();
    setMiniSplitOff(true);
    main.scrollLines(-5);
    mini.update();
    await write(main, '\x1b[?1049h\x1b[Hstarted on its own');
    setMiniSplitOff(false);
    mini.update();
    expect(mini.isOpen).toBe(false);
    expect(mini.holding).toBe(false);
    done();
  });

  it('gives the strip\'s WebGL context back with its tab, and takes one again', async () => {
    const release = vi.fn();
    const restore = vi.fn();
    const { main, mini, done } = await pane({ renderer: () => ({ setTransparentBackground: () => {}, mode: 'webgl', release, restore }) });
    main.scrollLines(-5);
    mini.update();
    mini.release();
    mini.restore();
    expect(release).toHaveBeenCalledTimes(1);
    expect(restore).toHaveBeenCalledTimes(1);
    done();
  });
});

describe('MiniSplit and a program reading focus (ESC[?1004h)', () => {
  it('tells it the focus is back once the strip has it', async () => {
    const { main, mini, typed, done } = await pane();
    await write(main, '\x1b[?1004h');
    main.focus();
    main.scrollLines(-5);
    mini.update();
    expect(mini.hasFocus()).toBe(true);
    await vi.waitFor(() => expect(typed).toContain('\x1b[I'));
    done();
  });
});

describe('MiniSplit input (RFC 7.4)', () => {
  it('passes a key it types with its event, so the pane can offer it to its key page (review I2)', async () => {
    const heard: [string, string | null][] = [];
    const { main, mini, done } = await pane({ input: (d, key) => heard.push([d, key ? key.key : null]) });
    main.focus();
    main.scrollLines(-5);
    mini.update();
    const textarea = mini.terminal!.textarea!;
    const down = new KeyboardEvent('keydown', { key: 'a', code: 'KeyA', bubbles: true, cancelable: true });
    Object.defineProperty(down, 'keyCode', { get: () => 65 });
    textarea.dispatchEvent(down);
    mini.terminal!.paste('pasted');
    expect(heard.filter(([d]) => d !== '\x1b[I' && d !== '\x1b[O')).toEqual([['a', 'a'], ['pasted', null]]);
    done();
  });
});

describe('MiniSplit copy', () => {
  it('Ctrl+C\'s copy takes a selection made in the strip\'s own rows', async () => {
    const writeText = vi.fn((_t: string) => Promise.resolve());
    useClipboardForChecks({ read: async () => null, write: writeText });
    const { main, mini, done } = await pane();
    main.scrollLines(-5);
    mini.update();
    await vi.waitFor(() => expect(mini.terminal!.buffer.active.getLine(0)?.translateToString(true)).toMatch(/line/));
    expect(mini.copySelection()).toBe(false);
    mini.terminal!.select(0, 0, 4);
    expect(mini.copySelection()).toBe(true);
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^line$/));
    expect(mini.terminal!.hasSelection()).toBe(false);
    useClipboardForChecks(null);
    done();
  });
});

describe('xterm (vendored): a held DOM-rendered view across a buffer switch (PATCHES.md 23)', () => {
  it('keeps its rows: the switch\'s clear waits for the next real render', async () => {
    // Renders in jsdom: animation frames as timers.
    const raf = window.requestAnimationFrame;
    window.requestAnimationFrame = (cb) => setTimeout(() => cb(performance.now()), 0) as unknown as number;
    try {
      const { main, host, done } = await pane();
      const rows = () => host.querySelector('.xterm-rows')?.textContent ?? '';
      await vi.waitFor(() => expect(rows()).toMatch(/line 29/));
      main.holdRendering(true);
      await write(main, '\x1b[?1049h\x1b[Hfull screen');
      await new Promise((r) => setTimeout(r, 50));
      expect(rows()).toMatch(/line 29/);
      expect(rows()).not.toMatch(/full screen/);
      main.holdRendering(false);
      await vi.waitFor(() => expect(rows()).toMatch(/full screen/));
      done();
    } finally {
      window.requestAnimationFrame = raf;
    }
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

describe('MiniSplit and the wheel', () => {
  /** The strip open over a pane with 20 px rows, its own row measured too (jsdom lays nothing out). */
  async function scrolledBack() {
    const p = await pane();
    vi.spyOn(p.main, 'cellSize').mockReturnValue({ css: { width: 10, height: 20 }, device: { width: 10, height: 20 } } as never);
    p.main.scrollLines(-10);
    p.mini.update();
    expect(p.mini.isOpen).toBe(true);
    (p.mini.terminal as unknown as { _core: { viewport: { _currentRowHeight: number } } })._core.viewport._currentRowHeight = 20;
    const wheel = (deltaY: number, deltaMode = 0) => p.mini.terminal!.element!.dispatchEvent(new WheelEvent('wheel', { deltaY, deltaMode, bubbles: true, cancelable: true }));
    return { ...p, wheel };
  }

  it("scrolls the pane behind the strip by the wheel's pixels, and sends the shell nothing", async () => {
    const { main, typed, wheel, done } = await scrolledBack();
    const y = main.buffer.normal.viewportY;
    // On the strip's own terminal, which has no scrollback (xterm turns a wheel there into arrow keys).
    wheel(-100);
    expect(typed).toEqual([]);
    expect(main.buffer.normal.viewportY).toBe(y - 5);
    done();
  });

  it("adds up a trackpad's many small pixel events, as the pane does", async () => {
    const { main, wheel, done } = await scrolledBack();
    const y = main.buffer.normal.viewportY;
    // 50 events of 2 px: 100 px, five 20 px rows, not one row (or three) an event.
    for (let i = 0; i < 50; i++) wheel(-2);
    expect(main.buffer.normal.viewportY).toBe(y - 5);
    for (let i = 0; i < 7; i++) wheel(3);
    expect(main.buffer.normal.viewportY).toBe(y - 4);
    done();
  });

  it('scrolls by lines and pages as the wheel gives them', async () => {
    const { main, wheel, done } = await scrolledBack();
    const y = main.buffer.normal.viewportY;
    wheel(-3, WheelEvent.DOM_DELTA_LINE);
    expect(main.buffer.normal.viewportY).toBe(y - 3);
    wheel(1, WheelEvent.DOM_DELTA_PAGE);
    expect(main.buffer.normal.viewportY).toBe(y - 3 + main.rows);
    done();
  });

  it('gives a full-screen program run from the strip the wheel, as keys', async () => {
    const { main, mini, typed, done } = await pane();
    main.scrollLines(-5);
    mini.update();
    const program = '\x1b[?1049h\x1b[Hfull screen';
    mini.write(new TextEncoder().encode(program));
    await write(main, program);
    await write(mini.terminal!, '');
    expect(mini.terminal!.buffer.active.type).toBe('alternate');
    (mini.terminal as unknown as { _core: { viewport: { _currentRowHeight: number } } })._core.viewport._currentRowHeight = 20;
    mini.terminal!.element!.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, deltaMode: 0, bubbles: true, cancelable: true }));
    expect(typed.join('')).toContain('\x1b[A');
    done();
  });
});

describe('wheelRows', () => {
  it('carries the part of a row over to the next event', () => {
    let carry = 0;
    let rows = 0;
    for (let i = 0; i < 10; i++) {
      const step = wheelRows({ deltaY: -7, deltaMode: 0, shiftKey: false }, 20, 8, 1, carry);
      rows += step.rows;
      carry = step.carry;
    }
    expect(rows).toBe(-3);
    expect(carry).toBe(-10);
  });

  it('scrolls nothing for a horizontal wheel, an unmeasured row or a count that is not finite', () => {
    expect(wheelRows({ deltaY: -100, deltaMode: 0, shiftKey: true }, 20, 8, 1, 0).rows).toBe(0);
    expect(wheelRows({ deltaY: -100, deltaMode: 0, shiftKey: false }, 0, 8, 1, 0).rows).toBe(0);
    expect(wheelRows({ deltaY: -Infinity, deltaMode: 0, shiftKey: false }, 20, 8, 1, 0)).toEqual({ rows: 0, carry: 0 });
  });
});

describe('MiniSplit and the colors a program set (OSC 4, 10, 11, 12)', () => {
  const shown = (t: Terminal) => (t as unknown as { _core: { _themeService: { colors: { foreground: { rgba: number }; background: { rgba: number }; cursor: { rgba: number }; ansi: { rgba: number }[] } } } })._core._themeService.colors;

  it('draws the strip in them, as the pane does: the serializer writes none', async () => {
    const { main, mini, done } = await pane();
    await write(main, '\x1b]4;100;rgb:ff/40/c0\x07\x1b]10;rgb:e0/b0/30\x07\x1b]11;rgb:20/30/40\x07\x1b]12;rgb:10/e0/e0\x07');
    expect(main.programColors()).toEqual([
      { slot: 100, rgb: 0xff40c0 },
      { slot: 'foreground', rgb: 0xe0b030 },
      { slot: 'background', rgb: 0x203040 },
      { slot: 'cursor', rgb: 0x10e0e0 },
    ]);
    main.scrollLines(-5);
    mini.update();
    const strip = mini.terminal!;
    await write(strip, '');
    const c = shown(strip);
    expect(c.ansi[100]!.rgba >>> 8).toBe(0xff40c0);
    expect(c.foreground.rgba >>> 8).toBe(0xe0b030);
    expect(c.background.rgba >>> 8).toBe(0x203040);
    expect(c.cursor.rgba >>> 8).toBe(0x10e0e0);
    // Set as the program set them, so the overrides go on top in the strip too.
    strip.setColorTransform((rgb) => rgb ^ 0xffffff);
    expect(shown(strip).ansi[100]!.rgba >>> 8).toBe(0xff40c0 ^ 0xffffff);
    expect(strip.programColors()).toEqual(main.programColors());
    done();
  });

  it('writes OSC 4, 10, 11 and 12', () => {
    expect(programColorSequence([{ slot: 7, rgb: 0x0a0b0c }, { slot: 'foreground', rgb: 0xffffff }, { slot: 'background', rgb: 0 }, { slot: 'cursor', rgb: 0x123456 }]))
      .toBe('\x1b]4;7;rgb:0a/0b/0c\x1b\\\x1b]10;rgb:ff/ff/ff\x1b\\\x1b]11;rgb:00/00/00\x1b\\\x1b]12;rgb:12/34/56\x1b\\');
    expect(programColorSequence([])).toBe('');
  });
});

describe("MiniSplit and a program's queries", () => {
  it("answers none: the pane does, and a second answer reached PowerShell as typed text (33;19R)", async () => {
    const { main, mini, typed, done } = await pane();
    main.scrollLines(-5);
    mini.update();
    expect(mini.isOpen).toBe(true);
    await new Promise<void>((r) => setTimeout(r, 0));
    typed.length = 0;
    // The pane's output, the strip given it too: a cursor position query, device attributes, a color.
    mini.write(new TextEncoder().encode('\x1b[6n\x1b[c\x1b]10;?\x07'));
    await write(mini.terminal!, '');
    expect(typed).toEqual([]);
    // What is typed in the strip still goes on.
    mini.terminal!.input('ls\r');
    expect(typed).toEqual(['ls\r']);
    done();
  });
});
