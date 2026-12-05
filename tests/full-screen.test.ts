/**
 * Full screen mode: with Hide menu bar when maximized on, a maximized window's bar hides; the mouse resting
 * at the top edge shows it over the panes, and it hides again a second after the mouse has left it. On the Mac
 * macOS's menu bar coming down over the window's top shows it under it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { popupMenu, setPopupStandIn } from '../src/native-menu';
import { BAR_ACCESSORY_EVENT, BAR_KEYS_EVENT, FullScreen, MENU_BAR_EVENT, menuBarInPage, SYSTEM_FULL_SCREEN_EVENT } from '../src/full-screen';

/** full-screen.ts's REVEAL_MS and HIDE_MS. */
const REVEAL_MS = 125;
const HIDE_MS = 1000;

const root = () => document.documentElement.classList;
const enter = (el: Element) => el.dispatchEvent(new MouseEvent('mouseenter'));
const leave = (el: Element) => el.dispatchEvent(new MouseEvent('mouseleave'));

describe('full screen mode', () => {
  let bar: HTMLElement;
  let full: FullScreen;
  const edge = () => document.getElementById('titlebar-reveal')!;

  beforeEach(() => {
    vi.useFakeTimers();
    invoke.mockClear();
    bar = document.createElement('div');
    bar.id = 'titlebar';
    document.body.appendChild(bar);
    full = new FullScreen(bar);
  });
  afterEach(() => {
    full.dispose();
    vi.useRealTimers();
    document.body.replaceChildren();
    root().remove('tp-bar-hidden', 'tp-bar-shown', 'tp-bar-under-menu', 'tp-bar-accessory');
    document.documentElement.style.removeProperty('--tp-bar-under');
  });

  it('hides the bar only with the setting on and the window maximized, and tells the app', () => {
    full.setMaximized(true);
    expect(root().contains('tp-bar-hidden')).toBe(false);
    full.setOn(true);
    expect(root().contains('tp-bar-hidden')).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith('window_bar_hidden', { hidden: true });
    full.setMaximized(false);
    expect(root().contains('tp-bar-hidden')).toBe(false);
    expect(invoke).toHaveBeenLastCalledWith('window_bar_hidden', { hidden: false });
    full.setMaximized(true);
    full.setOn(false);
    expect(root().contains('tp-bar-hidden')).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  const menuBar = (down: boolean, top = 0) =>
    document.dispatchEvent(new CustomEvent(MENU_BAR_EVENT, { detail: { down, top } }));
  const under = () => document.documentElement.style.getPropertyValue('--tp-bar-under');

  it("the system's full screen told by its event hides the bar, and its end shows it again", () => {
    full.setOn(true);
    document.dispatchEvent(new CustomEvent(SYSTEM_FULL_SCREEN_EVENT, { detail: true }));
    expect(root().contains('tp-bar-hidden')).toBe(true);
    document.dispatchEvent(new CustomEvent(SYSTEM_FULL_SCREEN_EVENT, { detail: false }));
    expect(root().contains('tp-bar-hidden')).toBe(false);
  });

  it("in macOS's full screen the top edge still shows the bar", () => {
    full.setOn(true);
    document.dispatchEvent(new CustomEvent(SYSTEM_FULL_SCREEN_EVENT, { detail: true }));
    enter(edge());
    vi.advanceTimersByTime(REVEAL_MS);
    expect(root().contains('tp-bar-shown')).toBe(true);
  });

  it("macOS's menu bar coming down over the window shows the bar at once, under it, following it down", () => {
    full.setOn(true);
    full.setMaximized(true);
    menuBar(true, 12);
    expect(root().contains('tp-bar-shown')).toBe(true);
    expect(root().contains('tp-bar-under-menu')).toBe(true);
    expect(under()).toBe('12px');
    menuBar(true, 30);
    expect(under()).toBe('30px');
    expect(full.state.under).toBe(30);
    // Held while it is down, the mouse up in it, however long.
    leave(bar);
    vi.advanceTimersByTime(HIDE_MS * 3);
    expect(root().contains('tp-bar-shown')).toBe(true);
  });

  it("macOS's menu bar gone up: the bar hides a second later, unless the mouse is in it", () => {
    full.setOn(true);
    full.setMaximized(true);
    menuBar(true, 30);
    menuBar(false);
    vi.advanceTimersByTime(HIDE_MS - 100);
    expect(root().contains('tp-bar-shown')).toBe(true);
    // It stays where it was meanwhile: no jump from under the mouse.
    expect(under()).toBe('30px');
    vi.advanceTimersByTime(100);
    expect(root().contains('tp-bar-shown')).toBe(false);
    expect(root().contains('tp-bar-under-menu')).toBe(false);
    expect(under()).toBe('');
    expect(root().contains('tp-bar-hidden')).toBe(true);
    // Down again, the mouse moved into the bar, and up: held while the mouse is in it, hidden a second after it leaves.
    menuBar(true, 30);
    enter(bar);
    menuBar(false);
    vi.advanceTimersByTime(HIDE_MS * 3);
    expect(root().contains('tp-bar-shown')).toBe(true);
    leave(bar);
    vi.advanceTimersByTime(HIDE_MS);
    expect(root().contains('tp-bar-shown')).toBe(false);
  });

  it("the mouse out of the bar up into macOS's menu bar does not hide it while that is down", () => {
    full.setOn(true);
    full.setMaximized(true);
    enter(edge());
    vi.advanceTimersByTime(REVEAL_MS);
    enter(bar);
    leave(bar);
    menuBar(true, 24);
    vi.advanceTimersByTime(HIDE_MS * 3);
    expect(root().contains('tp-bar-shown')).toBe(true);
    menuBar(false);
    vi.advanceTimersByTime(HIDE_MS);
    expect(root().contains('tp-bar-shown')).toBe(false);
  });

  it("macOS's menu bar is nothing to the bar while it does not hide, and old once it hides again", () => {
    menuBar(true, 30);
    expect(root().contains('tp-bar-shown')).toBe(false);
    full.setOn(true);
    full.setMaximized(true);
    // Down before the bar hid: shown at once.
    expect(root().contains('tp-bar-shown')).toBe(true);
    full.setMaximized(false);
    expect(root().contains('tp-bar-shown')).toBe(false);
    full.setMaximized(true);
    expect(root().contains('tp-bar-shown')).toBe(false);
  });

  it("a negative top outside the title bar's window is the page's top", () => {
    full.setOn(true);
    full.setMaximized(true);
    menuBar(true, -20);
    expect(full.state).toMatchObject({ shown: true, under: 0 });
    expect(root().contains('tp-bar-under-menu')).toBe(false);
  });

  it("in the full screen title bar's window the bar follows the accessory exactly, up and down", () => {
    full.setOn(true);
    full.setMaximized(true);
    full.setAccessory(true);
    expect(root().contains('tp-bar-accessory')).toBe(true);
    // Sliding in from above the page's top, then down, then back up a little: each reading's top, not the deepest.
    menuBar(true, -32);
    expect(full.state).toMatchObject({ shown: true, under: -32 });
    expect(root().contains('tp-bar-under-menu')).toBe(true);
    expect(under()).toBe('-32px');
    menuBar(true, 40);
    expect(under()).toBe('40px');
    menuBar(true, 10);
    expect(under()).toBe('10px');
    expect(full.state.under).toBe(10);
    menuBar(true, -23);
    expect(under()).toBe('-23px');
    // Held while down, the mouse in and out (forwarded moves).
    enter(bar);
    leave(bar);
    vi.advanceTimersByTime(HIDE_MS * 3);
    expect(full.state.shown).toBe(true);
    // Up: hidden at once, even with the mouse in the bar.
    enter(bar);
    menuBar(false);
    expect(full.state).toMatchObject({ shown: false, under: 0 });
    expect(root().contains('tp-bar-under-menu')).toBe(false);
    expect(under()).toBe('');
    vi.advanceTimersByTime(HIDE_MS * 3);
    expect(full.state.shown).toBe(false);
  });

  it("in the title bar's window the keyboard holds the bar at the accessory while down, at the top once it is up", () => {
    full.setOn(true);
    full.setMaximized(true);
    full.setAccessory(true);
    menuBar(true, 40);
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: true }));
    expect(full.state).toMatchObject({ shown: true, keys: true, under: 40 });
    menuBar(true, 20);
    expect(full.state.under).toBe(20);
    menuBar(false);
    expect(full.state).toMatchObject({ shown: true, keys: true, under: 0 });
    expect(root().contains('tp-bar-under-menu')).toBe(false);
    // Down again, and the keyboard leaving: it stays with the accessory, and hides as that goes up.
    menuBar(true, 30);
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: false }));
    expect(full.state).toMatchObject({ shown: true, keys: false, under: 30 });
    menuBar(false);
    expect(full.state.shown).toBe(false);
  });

  it("out of the title bar's window while above the page's top, the bar is back in the page; today's rules again", () => {
    full.setOn(true);
    full.setMaximized(true);
    full.setAccessory(true);
    menuBar(true, -10);
    full.setAccessory(false);
    expect(root().contains('tp-bar-accessory')).toBe(false);
    expect(full.state.under).toBe(0);
    // The app's up reading after the detach: the mouse's second again.
    menuBar(false);
    vi.advanceTimersByTime(HIDE_MS - 100);
    expect(full.state.shown).toBe(true);
    vi.advanceTimersByTime(100);
    expect(full.state.shown).toBe(false);
  });

  it("reads the app's menu bar in the page's CSS px", () => {
    expect(menuBarInPage({ down: true, top: 30, height: 1000 }, 800)).toEqual({ down: true, top: 24 });
    expect(menuBarInPage({ down: true, top: 30, height: 0 }, 800)).toEqual({ down: true, top: 30 });
    // The accessory's top above the page's while it slides: kept negative (FullScreen takes it as 0 elsewhere).
    expect(menuBarInPage({ down: true, top: -5, height: 1000 }, 1000)).toEqual({ down: true, top: -5 });
    expect(menuBarInPage({ down: true, top: -0.2, height: 1000 }, 1000)).toEqual({ down: true, top: 0 });
    expect(menuBarInPage({ down: false, top: 30, height: 1000 }, 1000)).toEqual({ down: false, top: 0 });
    expect(menuBarInPage({}, 1000)).toEqual({ down: false, top: 0 });
  });

  it('shows the bar once the mouse has rested at the top edge, not at a pass over it', () => {
    full.setOn(true);
    full.setMaximized(true);
    enter(edge());
    vi.advanceTimersByTime(REVEAL_MS - 25);
    leave(edge());
    vi.advanceTimersByTime(200);
    expect(full.state.shown).toBe(false);
    enter(edge());
    vi.advanceTimersByTime(REVEAL_MS);
    expect(full.state.shown).toBe(true);
    expect(root().contains('tp-bar-shown')).toBe(true);
  });

  it('hides the shown bar a second after the mouse left it, not if it came back', () => {
    full.setOn(true);
    full.setMaximized(true);
    enter(edge());
    vi.advanceTimersByTime(REVEAL_MS);
    enter(bar);
    leave(bar);
    vi.advanceTimersByTime(HIDE_MS - 100);
    enter(bar);
    vi.advanceTimersByTime(HIDE_MS);
    expect(full.state.shown).toBe(true);
    leave(bar);
    vi.advanceTimersByTime(HIDE_MS);
    expect(full.state.shown).toBe(false);
    expect(root().contains('tp-bar-shown')).toBe(false);
    expect(root().contains('tp-bar-hidden')).toBe(true);
  });

  it('keeps the bar while one of its own lists shows', () => {
    full.setOn(true);
    full.setMaximized(true);
    const list = document.createElement('div');
    list.id = 'titlebar-new-dropdown';
    list.className = 'open';
    bar.appendChild(list);
    enter(edge());
    vi.advanceTimersByTime(REVEAL_MS);
    leave(bar);
    vi.advanceTimersByTime(HIDE_MS * 3);
    expect(full.state.shown).toBe(true);
    list.classList.remove('open');
    vi.advanceTimersByTime(HIDE_MS);
    expect(full.state.shown).toBe(false);
  });

  it('has no key that shows it: only the top edge', () => {
    full.setOn(true);
    full.setMaximized(true);
    for (const key of ['Alt', 'F10', 'Escape', 'F11']) document.dispatchEvent(new KeyboardEvent('keydown', { key }));
    vi.advanceTimersByTime(HIDE_MS);
    expect(full.state.shown).toBe(false);
  });

  it("shows while the keyboard is in the bar (the tab strip's focus mode), and hides as it leaves for a pane", () => {
    full.setOn(true);
    full.setMaximized(true);
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: true }));
    expect(root().contains('tp-bar-shown')).toBe(true);
    expect(full.state.keys).toBe(true);
    // The mouse's delay is not the keyboard's: still shown however long, even with the mouse in and out.
    enter(bar);
    leave(bar);
    vi.advanceTimersByTime(HIDE_MS * 3);
    expect(root().contains('tp-bar-shown')).toBe(true);
    // Back to a pane (Esc, Enter on a tab, a click): hidden at once.
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: false }));
    expect(root().contains('tp-bar-shown')).toBe(false);
    expect(root().contains('tp-bar-hidden')).toBe(true);
  });

  it("shows while one of the bar's controls has the keyboard (Tab into it), and hides once the focus is out of it", () => {
    const pane = document.createElement('textarea');
    document.body.appendChild(pane);
    const gear = document.createElement('button');
    bar.appendChild(gear);
    full.setOn(true);
    full.setMaximized(true);
    // Focused by a press of the mouse: the mouse's (it hides a second after the mouse leaves, as ever).
    gear.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    gear.focus();
    expect(root().contains('tp-bar-shown')).toBe(false);
    pane.focus();
    // Reached with Tab: the keyboard's.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }));
    gear.focus();
    expect(root().contains('tp-bar-shown')).toBe(true);
    pane.focus();
    vi.advanceTimersByTime(0);
    expect(root().contains('tp-bar-shown')).toBe(false);
  });

  it('shows at once when the bar hides while the keyboard is already in it, and is left alone when it does not hide', () => {
    full.setOn(true);
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: true }));
    expect(root().contains('tp-bar-shown')).toBe(false);
    full.setMaximized(true);
    expect(root().contains('tp-bar-shown')).toBe(true);
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: false }));
    expect(root().contains('tp-bar-shown')).toBe(false);
  });

  it('a native popup holds the bar like the HTML dropdown', async () => {
    full.setOn(true);
    full.setMaximized(true);
    menuBar(true, 30);
    menuBar(false);
    full.setAccessory(true);
    expect(full.accessory).toBe(true);
    let answer!: (id: string | null) => void;
    setPopupStandIn(() => new Promise((resolve) => { answer = resolve; }));
    try {
      const chosen = popupMenu([{ id: 'shell:zsh', label: 'zsh' }], 0, 0);
      enter(bar);
      leave(bar);
      vi.advanceTimersByTime(HIDE_MS);
      expect(full.state.shown).toBe(true);
      vi.advanceTimersByTime(HIDE_MS * 2);
      expect(full.state.shown).toBe(true);
      answer(null);
      await chosen;
      vi.advanceTimersByTime(HIDE_MS);
      expect(full.state.shown).toBe(false);
    } finally {
      setPopupStandIn(null);
    }
  });

  it('the keyboard leaving the bar while a native popup is open hides it a second after the popup closes', async () => {
    full.setOn(true);
    full.setMaximized(true);
    full.setAccessory(true);
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: true }));
    expect(full.state.shown).toBe(true);
    let answer!: (id: string | null) => void;
    setPopupStandIn(() => new Promise((resolve) => { answer = resolve; }));
    try {
      const chosen = popupMenu([{ id: 'shell:zsh', label: 'zsh' }], 0, 0);
      // Tab focus mode ends as the menu opens: the popup still holds the bar.
      document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: false }));
      expect(full.state).toMatchObject({ shown: true, keys: false });
      vi.advanceTimersByTime(HIDE_MS * 3);
      expect(full.state.shown).toBe(true);
      answer(null);
      await chosen;
      // No mouse ever left the bar: the timer the keyboard armed hides it.
      vi.advanceTimersByTime(HIDE_MS);
      expect(full.state.shown).toBe(false);
    } finally {
      setPopupStandIn(null);
    }
  });

  it("setAccessory(false) while hidden keeps the bar's state; the document's event sets it too", () => {
    full.setOn(true);
    full.setMaximized(true);
    document.dispatchEvent(new CustomEvent(BAR_ACCESSORY_EVENT, { detail: true }));
    expect(full.accessory).toBe(true);
    expect(() => full.setAccessory(false)).not.toThrow();
    expect(full.accessory).toBe(false);
    expect(full.state).toMatchObject({ hidden: true, shown: false });
  });
});
