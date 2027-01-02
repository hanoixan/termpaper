/**
 * The pane menu opens at a Shift+right click in a pane, at the pointer (the press never reaching the program),
 * or at the menu key, centered in the pane; never at a plain right click, which is the terminal's. The pane's
 * gear opens its Pane Settings. Real panes (xterm in jsdom), with the backend's commands answered here.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let nextSession = 0;
const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  if (cmd === 'list_shells') return [];
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({
  invoke: (cmd: string) => invoke(cmd),
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('../src/cell-metrics', () => ({ cellMetrics: () => null }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));
const config = vi.hoisted(() => ({ opened: 0, openIn: null as HTMLElement | null }));
vi.mock('../src/pane-config', () => ({
  openPaneConfig: async (leaf: { container: HTMLElement }) => { config.opened++; config.openIn = leaf.container; },
  closePaneConfigIn: (container: HTMLElement) => {
    if (config.openIn !== container) return false;
    config.openIn = null;
    return true;
  },
}));

import { SplitViewTree } from '../src/split-view';
import type { SplitViewCallbacks, ViewLeaf } from '../src/split-view';
import { hidePaneMenu, placeMenu } from '../src/pane-menu';
import { applyPaneHeaderSettings, createPaneHeader, gearMetrics, releasePaneHeader } from '../src/pane-header';
import { getSettings } from '../src/settings';
import { PaneKeys } from '../src/keys/pane-keys';
import { useClipboardForChecks } from '../src/clipboard';

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function callbacks(): SplitViewCallbacks {
  return {
    onLeafCreated: () => {}, onLeafRemoved: () => {}, onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
    onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
  };
}

const menu = () => document.querySelector<HTMLElement>('.split-context-menu');
const shown = () => !!menu() && menu()!.style.display !== 'none';
const items = () => [...menu()!.querySelectorAll<HTMLElement>('.split-menu-item')].map((i) => i.textContent!.trim());
const choose = (label: string) => [...menu()!.querySelectorAll<HTMLElement>('.split-menu-item')].find((i) => i.textContent!.trim() === label)!.click();

describe('placeMenu', () => {
  const view = { width: 1000, height: 800 };
  it('puts the menu at the click, or centered in the pane', () => {
    expect(placeMenu({ at: { x: 30, y: 40 } }, { width: 160, height: 100 }, view)).toEqual({ x: 30, y: 40 });
    expect(placeMenu({ centerIn: { left: 100, top: 50, width: 400, height: 300 } }, { width: 160, height: 100 }, view)).toEqual({ x: 220, y: 150 });
  });
  it('keeps it inside the window, 4 px in', () => {
    expect(placeMenu({ at: { x: 990, y: 790 } }, { width: 160, height: 100 }, view)).toEqual({ x: 836, y: 696 });
    expect(placeMenu({ centerIn: { left: 900, top: 700, width: 100, height: 100 } }, { width: 160, height: 300 }, view)).toEqual({ x: 836, y: 496 });
    expect(placeMenu({ centerIn: { left: 0, top: 0, width: 60, height: 40 } }, { width: 160, height: 300 }, view)).toEqual({ x: 4, y: 4 });
  });
});

describe('gearMetrics', () => {
  it('is the title bar\'s gear (28 px, its icon 16) where the bar is as tall', () => {
    expect(gearMetrics(31)).toEqual({ size: 28, icon: 16 });
    expect(gearMetrics(48)).toEqual({ size: 28, icon: 16 });
  });
  it('fits a shorter bar with a pixel above and below, its icon 2 px inside', () => {
    expect(gearMetrics(18)).toEqual({ size: 15, icon: 13 });
    expect(gearMetrics(14)).toEqual({ size: 11, icon: 9 });
  });
  it('is none on a bar too short to hit it in', () => {
    expect(gearMetrics(13)).toBeNull();
    expect(gearMetrics(14)).not.toBeNull();
  });
});

describe('the pane header\'s gear', () => {
  it('comes after the change time, at the bar\'s right end, and is sized with the bar', () => {
    const header = createPaneHeader(0);
    expect([...header.el.children].map((c) => c.className)).toEqual(['pane-header-shell-icon', 'pane-header-title', 'pane-header-time', 'pane-header-gear']);
    expect(header.gear.getAttribute('aria-label')).toBe('Pane settings');
    expect(header.gear.querySelector('svg')).not.toBeNull();
    applyPaneHeaderSettings(header, { ...getSettings(), paneBarTextSizePt: 9 });
    expect([header.gear.style.width, header.gear.style.height, header.gear.style.getPropertyValue('--tp-pane-gear-icon')]).toEqual(['15px', '15px', '13px']);
    expect(header.gear.hidden).toBe(false);
    // Not in the Tab order (Tab is the terminal's).
    expect(header.gear.tabIndex).toBe(-1);
    expect([header.el.style.height, header.el.style.fontSize]).toEqual(['18px', '12px']);
    // Text under 7 pt: a bar under 14 px, no gear.
    applyPaneHeaderSettings(header, { ...getSettings(), paneBarTextSizePt: 6 });
    expect(header.el.style.height).toBe('12px');
    expect(header.gear.hidden).toBe(true);
    releasePaneHeader(header);
  });
});

describe('the pane menu', () => {
  let root: HTMLElement;
  let tree: SplitViewTree;
  let leaves: ViewLeaf[];
  const presets: [string, number, number][] = [];

  beforeEach(async () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    root = document.createElement('div');
    document.body.appendChild(root);
    tree = new SplitViewTree(root, callbacks());
    tree.onSavePreset = (x, y) => presets.push(['preset', x, y]);
    tree.onSaveTemplate = (x, y) => presets.push(['template', x, y]);
    const first = tree.createLeaf('s0', root, null);
    await tree.split(first, 'vertical', null);
    leaves = tree.getAllLeaves();
    presets.length = 0;
    config.opened = 0;
  });

  afterEach(() => {
    hidePaneMenu();
    tree.dispose();
    root.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** A Shift+right click at (x, y) in `leaf`'s screen: its press, release and context menu event. */
  const shiftRight = (leaf: ViewLeaf, x = 20, y = 20) => {
    const screen = leaf.container.querySelector('.xterm-screen') ?? leaf.container;
    const init = { bubbles: true, cancelable: true, button: 2, clientX: x, clientY: y, shiftKey: true };
    screen.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 2 }));
    screen.dispatchEvent(new MouseEvent('mouseup', init));
    const e = new MouseEvent('contextmenu', init);
    screen.dispatchEvent(e);
    return e;
  };

  it('does not open at a plain right click in a pane; the menu event stops there, the engine’s menu off', () => {
    const reached = vi.fn();
    const xterm = vi.fn();
    document.addEventListener('contextmenu', reached);
    leaves[0].terminal.element!.addEventListener('contextmenu', xterm);
    const screen = leaves[0].container.querySelector('.xterm-screen') ?? leaves[0].container;
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 20, clientY: 20 });
    screen.dispatchEvent(e);
    expect(shown()).toBe(false);
    expect(e.defaultPrevented).toBe(true);
    // Neither xterm (whose handler would put its text box under the pointer) nor the document hears it.
    expect(xterm).not.toHaveBeenCalled();
    expect(reached).not.toHaveBeenCalled();
    document.removeEventListener('contextmenu', reached);
  });

  it("opens at a Shift+right click, at the pointer, the engine's menu kept off", () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return this.classList.contains('split-context-menu') ? new DOMRect(0, 0, 160, 200) : new DOMRect(0, 0, 0, 0);
    });
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 600);
    const e = shiftRight(leaves[1], 520, 40);
    expect(shown()).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    expect([menu()!.style.left, menu()!.style.top]).toEqual(['520px', '40px']);
  });

  it('lets no Shift+right press or release reach the terminal (no report to a program), a plain one it does', () => {
    const screen = leaves[0].container.querySelector('.xterm-screen')!;
    const heard: string[] = [];
    for (const type of ['mousedown', 'mouseup']) screen.addEventListener(type, (e) => heard.push(`${type}${(e as MouseEvent).shiftKey ? ' shift' : ''}`));
    shiftRight(leaves[0]);
    expect(heard).toEqual([]);
    screen.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 2, buttons: 2 }));
    screen.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 2 }));
    // A Shift+left press is xterm's selection, as before.
    screen.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0, buttons: 1, shiftKey: true }));
    expect(heard).toEqual(['mousedown', 'mouseup', 'mousedown shift']);
  });

  it("the pane's gear opens its Pane Settings, not the menu, and pressed again closes them", () => {
    shiftRight(leaves[1]);
    leaves[1].header.gear.click();
    expect(config.opened).toBe(1);
    expect(config.openIn).toBe(leaves[1].container);
    expect(shown()).toBe(false);
    leaves[1].header.gear.click();
    expect(config.opened).toBe(1);
    expect(config.openIn).toBeNull();
  });

  it('Shift+F10 opens the menu taking the keys: the arrows move, Enter chooses, Escape closes, no key reaches the program', async () => {
    const leaf = leaves[0];
    const textarea = leaf.container.querySelector('textarea')!;
    textarea.focus();
    const key = (k: string, o: KeyboardEventInit = {}) => (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...o }));
    const encoder = vi.spyOn(PaneKeys.prototype, 'handle');
    key('F10', { code: 'F10', shiftKey: true });
    expect(shown()).toBe(true);
    // Ahead of the keyboard modes' encoder: the key is never encoded for the program.
    expect(encoder).not.toHaveBeenCalled();
    // The focus stays in the terminal (no focus report to the program), but its keys are the menu's.
    expect(document.activeElement).toBe(textarea);
    const typed = vi.fn();
    textarea.addEventListener('keydown', typed);
    key('x');
    expect(typed).not.toHaveBeenCalled();
    textarea.removeEventListener('keydown', typed);
    const focused = () => menu()!.querySelector('.split-menu-item-focused')?.textContent;
    expect(focused()).toBe('Copy');
    key('ArrowDown');
    expect(focused()).toBe('Paste');
    key('End');
    expect(focused()).toBe('Save Window as Preset\u2026');
    key('Home');
    key('ArrowUp');
    expect(focused()).toBe('Save Window as Preset\u2026');
    key('Escape');
    expect(shown()).toBe(false);
    expect(document.activeElement).toBe(textarea);
    key('F10', { code: 'F10', shiftKey: true });
    key('ArrowDown');
    key('ArrowDown');
    const selectAll = vi.spyOn(leaf.terminal, 'selectAll');
    key('Enter');
    expect(selectAll).toHaveBeenCalledTimes(1);
    expect(shown()).toBe(false);
    expect(document.activeElement).toBe(textarea);
  });

  it('the menu key opens it at its press, ahead of the encoder; its release and its menu event are the menu\'s', () => {
    const textarea = leaves[0].container.querySelector('textarea')!;
    textarea.focus();
    const encoder = vi.spyOn(PaneKeys.prototype, 'handle');
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', code: 'ContextMenu', bubbles: true, cancelable: true }));
    expect(shown()).toBe(true);
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ContextMenu', code: 'ContextMenu', bubbles: true, cancelable: true }));
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 });
    textarea.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(shown()).toBe(true);
    expect(encoder).not.toHaveBeenCalled();
    // Alt+Shift+M is the program's (no Termpaper key).
    hidePaneMenu();
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'M', code: 'KeyM', altKey: true, shiftKey: true, bubbles: true, cancelable: true }));
    expect(shown()).toBe(false);
  });

  it('a Shift+right click on Pane Settings\' field keeps the field\'s own menu', () => {
    const field = document.createElement('input');
    const panel = document.createElement('div');
    panel.className = 'pane-config';
    panel.appendChild(field);
    leaves[0].container.appendChild(panel);
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, shiftKey: true });
    field.dispatchEvent(e);
    expect(shown()).toBe(false);
    panel.remove();
  });

  it('opens at the menu key, as before: the context menu event that follows it in the pane', () => {
    const textarea = leaves[0].container.querySelector('textarea')!;
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 });
    const pane = leaves[0].container;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === pane) return new DOMRect(0, 0, 500, 600);
      return this.classList.contains('split-context-menu') ? new DOMRect(0, 0, 160, 200) : new DOMRect(0, 0, 0, 0);
    });
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 600);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    textarea.dispatchEvent(e);
    expect(shown()).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    // Centered in the pane: the key has no pointer.
    expect([menu()!.style.left, menu()!.style.top]).toEqual(['170px', '200px']);
    hidePaneMenu();
    // Once: the next right click is the terminal's again.
    textarea.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }));
    expect(shown()).toBe(false);
  });

  it('closes at Escape pressed in the terminal, which the program does not get', () => {
    shiftRight(leaves[0]);
    const textarea = leaves[0].container.querySelector('textarea')!;
    const heard = vi.fn();
    textarea.addEventListener('keydown', heard);
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(shown()).toBe(false);
    expect(heard).not.toHaveBeenCalled();
    // With the menu closed, Escape is the program's again.
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('in the mini split too, the menu keys open the menu and go no further (not to its encoder)', () => {
    const leaf = leaves[0];
    const mini = tree as unknown as { handleMiniSplitKey(e: KeyboardEvent, leaf: ViewLeaf): boolean };
    const k = (type: string, key: string, o: KeyboardEventInit = {}) => mini.handleMiniSplitKey(new KeyboardEvent(type, { key, bubbles: true, cancelable: true, ...o }), leaf);
    expect(k('keydown', 'F10', { shiftKey: true })).toBe(true);
    expect(shown()).toBe(true);
    expect(k('keyup', 'F10', { shiftKey: true })).toBe(true);
    hidePaneMenu();
    expect(k('keydown', 'ContextMenu')).toBe(true);
    expect(shown()).toBe(true);
    expect(k('keyup', 'ContextMenu')).toBe(true);
    hidePaneMenu();
    // Other keys are the strip's shell's, as before: F10 alone, a letter.
    expect(k('keydown', 'F10')).toBe(false);
    expect(k('keydown', 'x')).toBe(false);
    expect(shown()).toBe(false);
  });

  it('a press on the gear takes no keyboard and does not reach the pane', () => {
    const textarea = leaves[0].container.querySelector('textarea')!;
    textarea.focus();
    const reached = vi.fn();
    leaves[0].container.addEventListener('mousedown', reached);
    const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    leaves[0].header.gear.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(reached).not.toHaveBeenCalled();
    leaves[0].header.gear.click();
    expect(document.activeElement).toBe(textarea);
  });

  it("offers at a Shift+right click every item the right click's menu did, and each does its work", async () => {
    const leaf = leaves[0];
    shiftRight(leaf);
    expect(items()).toEqual(['Copy', 'Paste', 'Select All', 'New H Split', 'New V Split', 'Remove Pane', 'Restart Pane',
      'Mute Window Audio', 'Pane Settings…', 'Save Tab as Template…', 'Save Window as Preset…']);
    // The clipboard is Termpaper's (clipboard.ts), never the engine's API: a stand-in for the system's here.
    const clipboard = { read: vi.fn(async () => 'pasted'), write: vi.fn(async (_t: string) => {}) };
    const webApi = { readText: vi.fn(), writeText: vi.fn() };
    vi.stubGlobal('navigator', { ...navigator, clipboard: webApi });
    useClipboardForChecks(clipboard);
    const paste = vi.spyOn(leaf.terminal, 'paste').mockImplementation(() => {});
    choose('Paste');
    expect(shown()).toBe(false);
    await vi.waitFor(() => expect(paste).toHaveBeenCalledWith('pasted'));
    const selectAll = vi.spyOn(leaf.terminal, 'selectAll');
    shiftRight(leaf);
    choose('Select All');
    expect(selectAll).toHaveBeenCalledTimes(1);
    shiftRight(leaf);
    const getSelection = vi.spyOn(leaf.terminal, 'getSelection').mockReturnValue('text');
    vi.spyOn(leaf.terminal, 'hasSelection').mockReturnValue(true);
    choose('Copy');
    expect(clipboard.write).toHaveBeenCalledWith('text');
    expect(webApi.readText).not.toHaveBeenCalled();
    expect(webApi.writeText).not.toHaveBeenCalled();
    useClipboardForChecks(null);
    getSelection.mockRestore();
    const split = vi.spyOn(tree, 'requestSplit').mockResolvedValue(null);
    shiftRight(leaf);
    choose('New H Split');
    shiftRight(leaf);
    choose('New V Split');
    expect(split.mock.calls.map(([l, d]) => [l === leaf, d])).toEqual([[true, 'horizontal'], [true, 'vertical']]);
    shiftRight(leaf);
    choose('Pane Settings…');
    expect(config.opened).toBe(1);
    shiftRight(leaf);
    const at = { x: parseInt(menu()!.style.left, 10), y: parseInt(menu()!.style.top, 10) };
    choose('Save Tab as Template…');
    shiftRight(leaf);
    choose('Save Window as Preset…');
    expect(presets).toEqual([['template', at.x, at.y], ['preset', at.x, at.y]]);
    shiftRight(leaf);
    choose('Remove Pane');
    expect(tree.getAllLeaves()).toHaveLength(1);
    // The last pane has no Remove Pane; Restart Pane, under where it would be, it has.
    shiftRight(tree.getAllLeaves()[0]);
    expect(items()).not.toContain('Remove Pane');
    expect(items().slice(3, 6)).toEqual(['New H Split', 'New V Split', 'Restart Pane']);
    const restore = vi.spyOn(tree, 'restorePane').mockResolvedValue(null);
    choose('Restart Pane');
    expect(shown()).toBe(false);
    expect(restore).toHaveBeenCalledWith(tree.getAllLeaves()[0]);
  });
});
