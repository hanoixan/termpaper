/**
 * Full screen mode: with Hide menu bar when maximized on, a maximized window's bar hides; the mouse resting
 * at the top edge shows it over the panes, and it hides again a second after the mouse has left it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown) => undefined);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { BAR_KEYS_EVENT, FullScreen, SYSTEM_FULL_SCREEN_EVENT } from '../src/full-screen';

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
    root().remove('tp-bar-hidden', 'tp-bar-shown', 'tp-bar-edge-system');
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

  it("in macOS's full screen the top edge is the system's: the mouse there does not show the bar, the keyboard does", () => {
    full.setOn(true);
    full.setMaximized(true);
    full.setSystemEdge(true);
    expect(root().contains('tp-bar-edge-system')).toBe(true);
    enter(edge());
    vi.advanceTimersByTime(REVEAL_MS * 4);
    expect(root().contains('tp-bar-shown')).toBe(false);
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: true }));
    expect(root().contains('tp-bar-shown')).toBe(true);
    document.dispatchEvent(new CustomEvent(BAR_KEYS_EVENT, { detail: false }));
    expect(root().contains('tp-bar-shown')).toBe(false);
    // Out of full screen (a zoom that fills the screen): the top edge shows it again.
    full.setSystemEdge(false);
    expect(root().contains('tp-bar-edge-system')).toBe(false);
    leave(edge());
    enter(edge());
    vi.advanceTimersByTime(REVEAL_MS);
    expect(root().contains('tp-bar-shown')).toBe(true);
  });

  it("the system's full screen told by its event hides the bar and makes the top edge the system's", () => {
    full.setOn(true);
    document.dispatchEvent(new CustomEvent(SYSTEM_FULL_SCREEN_EVENT, { detail: true }));
    expect(root().contains('tp-bar-hidden')).toBe(true);
    expect(root().contains('tp-bar-edge-system')).toBe(true);
    document.dispatchEvent(new CustomEvent(SYSTEM_FULL_SCREEN_EVENT, { detail: false }));
    expect(root().contains('tp-bar-hidden')).toBe(false);
    expect(root().contains('tp-bar-edge-system')).toBe(false);
  });

  it('a rest at the edge begun before full screen does not show the bar in it', () => {
    full.setOn(true);
    full.setMaximized(true);
    enter(edge());
    full.setSystemEdge(true);
    vi.advanceTimersByTime(REVEAL_MS * 4);
    expect(root().contains('tp-bar-shown')).toBe(false);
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
});
