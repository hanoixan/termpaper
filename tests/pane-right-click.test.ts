/**
 * A pane's right clicks (src/pane-right-click.ts): decided at the press, so a press and its release go to the
 * program together or not at all; Shift+right click opens the menu; on macOS Ctrl+click is the right button.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { isPaneMenuKey, wirePaneRightClick } from '../src/pane-right-click';

let pane: HTMLElement;
let screen: HTMLElement;
let ac: AbortController;
let opened: ({ x: number; y: number } | null)[];
/** What reached the screen (where xterm listens): type and button. */
let heard: string[];
let mac: boolean;

const init = (o: MouseEventInit = {}) => ({ bubbles: true, cancelable: true, clientX: 30, clientY: 40, ...o });
const fire = (target: EventTarget, type: string, o: MouseEventInit = {}) => {
  const e = new MouseEvent(type, init(o));
  target.dispatchEvent(e);
  return e;
};

beforeEach(() => {
  vi.useFakeTimers();
  pane = document.createElement('div');
  screen = document.createElement('div');
  pane.appendChild(screen);
  document.body.appendChild(pane);
  ac = new AbortController();
  opened = [];
  heard = [];
  mac = false;
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'auxclick', 'contextmenu']) {
    screen.addEventListener(type, (e) => heard.push(`${type} ${(e as MouseEvent).button}${(e as MouseEvent).ctrlKey ? ' ctrl' : ''}`));
  }
  // xterm hears the release on the document, once it has seen the press.
  document.addEventListener('mouseup', onDocUp);
  wirePaneRightClick(pane, { openMenu: (at) => opened.push(at), mac: () => mac, signal: ac.signal });
});

function onDocUp(e: MouseEvent): void {
  if (e.target !== screen) heard.push(`document mouseup ${e.button}`);
}

afterEach(() => {
  ac.abort();
  document.removeEventListener('mouseup', onDocUp);
  pane.remove();
  vi.useRealTimers();
});

/** A whole click: press, release and menu event, Windows' order (the menu event after the release). */
function click(o: MouseEventInit, shiftAt: { down?: boolean; up?: boolean; menu?: boolean } = {}) {
  fire(screen, 'pointerdown', { ...o, shiftKey: shiftAt.down ?? o.shiftKey });
  fire(screen, 'mousedown', { ...o, shiftKey: shiftAt.down ?? o.shiftKey });
  fire(screen, 'mouseup', { ...o, shiftKey: shiftAt.up ?? o.shiftKey });
  fire(screen, 'auxclick', { ...o, shiftKey: shiftAt.up ?? o.shiftKey });
  return fire(screen, 'contextmenu', { ...o, shiftKey: shiftAt.menu ?? o.shiftKey });
}

describe('a pane\'s right clicks', () => {
  it('a plain right click: its press and release reach the terminal; no menu; the menu event goes no further', () => {
    const menu = click({ button: 2 });
    expect(heard).toEqual(['pointerdown 2', 'mousedown 2', 'mouseup 2', 'auxclick 2']);
    expect(opened).toEqual([]);
    expect(menu.defaultPrevented).toBe(true);
  });

  it('Shift+right click: the menu at the pointer, and nothing reaches the terminal', () => {
    click({ button: 2, shiftKey: true });
    expect(heard).toEqual([]);
    expect(opened).toEqual([{ x: 30, y: 40 }]);
  });

  it('a plain right click on a command block\'s mark: the menu at the pointer, nothing to the terminal', () => {
    const mark = document.createElement('div');
    mark.className = 'command-block-mark';
    screen.appendChild(mark);
    const o = { button: 2 };
    fire(mark, 'pointerdown', o);
    fire(mark, 'mousedown', o);
    fire(mark, 'mouseup', o);
    fire(mark, 'contextmenu', o);
    expect(heard).toEqual([]);
    expect(opened).toEqual([{ x: 30, y: 40 }]);
  });

  it('Shift pressed after the press: the click stays the program\'s, its release included, and no menu', () => {
    click({ button: 2 }, { down: false, up: true, menu: true });
    expect(heard).toEqual(['pointerdown 2', 'mousedown 2', 'mouseup 2', 'auxclick 2']);
    expect(opened).toEqual([]);
  });

  it('Shift let go before the release: the click stays the menu\'s, its release held back too', () => {
    click({ button: 2 }, { down: true, up: false, menu: false });
    expect(heard).toEqual([]);
    expect(opened).toEqual([{ x: 30, y: 40 }]);
  });

  it('Linux and macOS order (the menu event at the press) decides the same', () => {
    fire(screen, 'mousedown', { button: 2, shiftKey: true });
    fire(screen, 'contextmenu', { button: 2, shiftKey: true });
    fire(screen, 'mouseup', { button: 2 });
    expect(heard).toEqual([]);
    expect(opened).toHaveLength(1);
  });

  it('a release outside the pane is still held back with a Shift+right press', () => {
    fire(screen, 'mousedown', { button: 2, shiftKey: true });
    const up = fire(document.body, 'mouseup', { button: 2 });
    expect(heard).toEqual([]);
    expect(up.defaultPrevented).toBe(false);
  });

  describe('on macOS', () => {
    beforeEach(() => { mac = true; });

    it('a Ctrl+click reaches the terminal as the right button\'s press and release, without Ctrl', () => {
      fire(screen, 'pointerdown', { button: 0, ctrlKey: true });
      fire(screen, 'mousedown', { button: 0, ctrlKey: true, buttons: 1 });
      fire(screen, 'contextmenu', { button: 0, ctrlKey: true });
      fire(screen, 'mouseup', { button: 0, ctrlKey: true });
      // The pages too (a content shield, a canvas cell) get the right button's press: never a left one.
      expect(heard).toEqual(['pointerdown 2', 'mousedown 2', 'mouseup 2']);
      expect(opened).toEqual([]);
    });

    it('a Ctrl+drag is a right drag: its moves hold the right button', () => {
      const moves: number[] = [];
      screen.addEventListener('mousemove', (e) => moves.push((e as MouseEvent).buttons));
      fire(screen, 'pointerdown', { button: 0, ctrlKey: true, buttons: 1 });
      fire(screen, 'mousedown', { button: 0, ctrlKey: true, buttons: 1 });
      fire(screen, 'mousemove', { buttons: 1, ctrlKey: true, clientX: 40 });
      fire(document.body, 'mousemove', { buttons: 1, ctrlKey: true, clientX: 50 });
      fire(screen, 'mouseup', { button: 0, ctrlKey: true });
      fire(screen, 'mousemove', { buttons: 0, clientX: 60 });
      expect(moves).toEqual([2, 0]);
    });

    it('a Ctrl+Shift+click opens the menu, and nothing reaches the terminal', () => {
      fire(screen, 'pointerdown', { button: 0, ctrlKey: true, shiftKey: true });
      fire(screen, 'mousedown', { button: 0, ctrlKey: true, shiftKey: true });
      fire(screen, 'contextmenu', { button: 0, ctrlKey: true, shiftKey: true });
      fire(screen, 'mouseup', { button: 0, ctrlKey: true, shiftKey: true });
      const after = fire(screen, 'click', { button: 0, ctrlKey: true, shiftKey: true });
      expect(heard).toEqual([]);
      expect(opened).toHaveLength(1);
      expect(after.defaultPrevented).toBe(true);
    });

    it('elsewhere a Ctrl+click is a left click', () => {
      mac = false;
      fire(screen, 'mousedown', { button: 0, ctrlKey: true });
      expect(heard).toEqual(['mousedown 0 ctrl']);
    });
  });

  it('the menu key opens it centered; a right click soon after its release is the terminal\'s again', () => {
    pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }));
    fire(screen, 'contextmenu', { button: 0 });
    pane.dispatchEvent(new KeyboardEvent('keyup', { key: 'ContextMenu', bubbles: true }));
    expect(opened).toEqual([null]);
    click({ button: 2 });
    expect(opened).toEqual([null]);
  });

  it('the menu keys: the menu key and Shift+F10, except on the Mac; not with Ctrl, Alt or Cmd', () => {
    const k = (key: string, o: Partial<KeyboardEvent> = {}) => ({ key, shiftKey: false, ctrlKey: false, altKey: false, metaKey: false, ...o });
    expect(isPaneMenuKey(k('ContextMenu'), false)).toBe(true);
    expect(isPaneMenuKey(k('ContextMenu'), true)).toBe(true);
    expect(isPaneMenuKey(k('F10', { shiftKey: true }), false)).toBe(true);
    expect(isPaneMenuKey(k('F10', { shiftKey: true }), true)).toBe(false);
    expect(isPaneMenuKey(k('F10'), false)).toBe(false);
    expect(isPaneMenuKey(k('ContextMenu', { ctrlKey: true }), false)).toBe(false);
    expect(isPaneMenuKey(k('M', { shiftKey: true, altKey: true }), false)).toBe(false);
  });

  it('the menu key, its menu event at the release (Windows)', () => {
    pane.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true }));
    vi.advanceTimersByTime(800);
    pane.dispatchEvent(new KeyboardEvent('keyup', { key: 'ContextMenu', bubbles: true }));
    vi.advanceTimersByTime(500);
    fire(screen, 'contextmenu', { button: 0 });
    expect(opened).toEqual([null]);
  });

  it('the pane\'s own fields and buttons keep their right click (Termpaper\'s field menu)', () => {
    const field = document.createElement('input');
    const config = document.createElement('div');
    config.className = 'pane-config';
    config.appendChild(field);
    pane.appendChild(config);
    const reached = vi.fn();
    field.addEventListener('mousedown', reached);
    fire(field, 'mousedown', { button: 2, shiftKey: true });
    const menu = fire(field, 'contextmenu', { button: 2, shiftKey: true });
    expect(reached).toHaveBeenCalledTimes(1);
    expect(menu.defaultPrevented).toBe(false);
    expect(opened).toEqual([]);
  });

  it('a menu event with no press heard (a script\'s) opens the menu only with Shift', () => {
    fire(screen, 'contextmenu', { button: 2 });
    fire(screen, 'contextmenu', { button: 2, shiftKey: true, clientX: 5, clientY: 6 });
    expect(opened).toEqual([{ x: 5, y: 6 }]);
  });
});

describe('rectangle selection\'s press', () => {
  it('is Ctrl+drag, and on macOS Option+Cmd+drag (Ctrl+click is the right button there)', async () => {
    const { startsRectSelection } = await import('../src/pane-wiring');
    const p = (o: Partial<MouseEvent>) => ({ button: 0, ctrlKey: false, altKey: false, shiftKey: false, metaKey: false, ...o });
    expect(startsRectSelection(p({ ctrlKey: true }), false)).toBe(true);
    expect(startsRectSelection(p({ ctrlKey: true }), true)).toBe(false);
    expect(startsRectSelection(p({ altKey: true, metaKey: true }), true)).toBe(true);
    expect(startsRectSelection(p({ altKey: true, metaKey: true }), false)).toBe(false);
    expect(startsRectSelection(p({ ctrlKey: true, shiftKey: true }), false)).toBe(false);
    expect(startsRectSelection(p({ ctrlKey: true, button: 2 }), false)).toBe(false);
  });
});

describe('rectangle selection\'s release', () => {
  async function wired() {
    const { wireRectSelection } = await import('../src/pane-wiring');
    const container = document.createElement('div');
    const screen = document.createElement('div');
    screen.className = 'xterm-screen';
    container.appendChild(screen);
    document.body.appendChild(container);
    const terminal = { cellSize: () => ({ css: { width: 10, height: 20 } }), buffer: { active: { viewportY: 0, baseY: 0 } }, cols: 80, rows: 24 };
    const cursor = { startMouseRect: vi.fn(), updateMouseRect: vi.fn(), finishMouseRect: vi.fn(), exit: vi.fn() };
    const done = new AbortController();
    wireRectSelection(container, terminal as never, cursor as never, done.signal);
    const at = (type: string, x: number, y: number, target: EventTarget = document) =>
      target.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ctrlKey: true, clientX: x, clientY: y }));
    return { container, screen, cursor, at, done };
  }

  it('drops a Ctrl+click\'s one-cell rectangle (a link\'s click), so the next Ctrl+C is the program\'s', async () => {
    const { screen, cursor, at, done, container } = await wired();
    at('mousedown', 15, 25, screen);
    at('mousemove', 17, 27);
    at('mouseup', 17, 27);
    expect(cursor.exit).toHaveBeenCalledTimes(1);
    expect(cursor.finishMouseRect).not.toHaveBeenCalled();
    done.abort();
    container.remove();
  });

  it('drops it too for a jitter across a cell edge: the link\'s own slop decides, so a link\'s click never leaves one', async () => {
    const { screen, cursor, at, done, container } = await wired();
    at('mousedown', 19, 25, screen);
    at('mousemove', 21, 25);
    at('mouseup', 21, 25);
    expect(cursor.exit).toHaveBeenCalledTimes(1);
    expect(cursor.finishMouseRect).not.toHaveBeenCalled();
    done.abort();
    container.remove();
  });

  it('keeps the rectangle of a Ctrl+drag across cells', async () => {
    const { screen, cursor, at, done, container } = await wired();
    at('mousedown', 15, 25, screen);
    at('mousemove', 55, 65);
    at('mouseup', 55, 65);
    expect(cursor.finishMouseRect).toHaveBeenCalledTimes(1);
    expect(cursor.exit).not.toHaveBeenCalled();
    done.abort();
    container.remove();
  });
});

describe('Shift+right click given to the program (Settings: "Shift+right-click goes to the program")', () => {
  let bar: HTMLElement;
  let toProgram: boolean;
  let ac2: AbortController;
  beforeEach(() => {
    // A second wiring on a pane of its own, with the setting.
    ac.abort();
    ac2 = new AbortController();
    toProgram = true;
    bar = document.createElement('div');
    bar.className = 'pane-header';
    pane.prepend(bar);
    wirePaneRightClick(pane, { openMenu: (at) => opened.push(at), mac: () => mac, shiftToProgram: () => toProgram, signal: ac2.signal });
  });
  afterEach(() => ac2.abort());

  it("on the pane's text: its press and release reach the terminal with Shift, and no menu opens", () => {
    const shifted: boolean[] = [];
    screen.addEventListener('mousedown', (e) => shifted.push(e.shiftKey));
    const menu = click({ button: 2, shiftKey: true });
    expect(heard).toEqual(['pointerdown 2', 'mousedown 2', 'mouseup 2', 'auxclick 2']);
    expect(shifted).toEqual([true]);
    expect(opened).toEqual([]);
    expect(menu.defaultPrevented).toBe(true); // nor the engine's
  });

  it("on the pane's bar: the menu still opens", () => {
    fire(bar, 'pointerdown', { button: 2, shiftKey: true });
    fire(bar, 'mousedown', { button: 2, shiftKey: true });
    fire(bar, 'mouseup', { button: 2, shiftKey: true });
    fire(bar, 'contextmenu', { button: 2, shiftKey: true });
    expect(opened).toEqual([{ x: 30, y: 40 }]);
  });

  it('macOS: Ctrl+Shift+click on the text is the program\'s right click, with Shift', () => {
    mac = true;
    const got: string[] = [];
    screen.addEventListener('mousedown', (e) => got.push(`${e.button}${e.shiftKey ? ' shift' : ''}${e.ctrlKey ? ' ctrl' : ''}`));
    click({ button: 0, ctrlKey: true, shiftKey: true });
    expect(got).toContain('2 shift');
    expect(opened).toEqual([]);
  });

  it('off again: a Shift+right click on the text opens the menu', () => {
    toProgram = false;
    click({ button: 2, shiftKey: true });
    expect(heard).toEqual([]);
    expect(opened).toEqual([{ x: 30, y: 40 }]);
  });
});
