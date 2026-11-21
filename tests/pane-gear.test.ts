/**
 * The pane menu opens at a Shift+right click in a pane, at the pointer (the press never reaching the program),
 * or at the menu key, centred in the pane; never at a plain right click, which is the terminal's. The pane's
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
const config = vi.hoisted(() => ({ opened: 0 }));
vi.mock('../src/pane-config', () => ({ openPaneConfig: async () => { config.opened++; } }));

import { SplitViewTree } from '../src/split-view';
import type { SplitViewCallbacks, ViewLeaf } from '../src/split-view';
import { hidePaneMenu, placeMenu } from '../src/pane-menu';
import { applyPaneHeaderSettings, createPaneHeader, gearMetrics, releasePaneHeader } from '../src/pane-header';
import { getSettings } from '../src/settings';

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
  it('puts the menu at the click, or centred in the pane', () => {
    expect(placeMenu({ at: { x: 30, y: 40 } }, { width: 160, height: 100 }, view)).toEqual({ x: 30, y: 40 });
    expect(placeMenu({ centreIn: { left: 100, top: 50, width: 400, height: 300 } }, { width: 160, height: 100 }, view)).toEqual({ x: 220, y: 150 });
  });
  it('keeps it inside the window, 4 px in', () => {
    expect(placeMenu({ at: { x: 990, y: 790 } }, { width: 160, height: 100 }, view)).toEqual({ x: 836, y: 696 });
    expect(placeMenu({ centreIn: { left: 900, top: 700, width: 100, height: 100 } }, { width: 160, height: 300 }, view)).toEqual({ x: 836, y: 496 });
    expect(placeMenu({ centreIn: { left: 0, top: 0, width: 60, height: 40 } }, { width: 160, height: 300 }, view)).toEqual({ x: 4, y: 4 });
  });
});

describe('gearMetrics', () => {
  it('is the title bar\'s gear (28 px, its icon 16) where the bar is as tall', () => {
    expect(gearMetrics(31, true)).toEqual({ size: 28, icon: 16 });
    expect(gearMetrics(48, true)).toEqual({ size: 28, icon: 16 });
  });
  it('fits a shorter bar with a pixel above and below, its icon 2 px inside', () => {
    expect(gearMetrics(18, true)).toEqual({ size: 15, icon: 13 });
    expect(gearMetrics(10, true)).toEqual({ size: 7, icon: 5 });
  });
  it('over a bare bar is the default bar\'s', () => {
    expect(gearMetrics(4, false)).toEqual(gearMetrics(18, true));
  });
});

describe('the pane header\'s gear', () => {
  it('comes after the change time, at the bar\'s right end, and is sized with the bar', () => {
    const header = createPaneHeader(0);
    expect([...header.el.children].map((c) => c.className)).toEqual(['pane-header-title', 'pane-header-time', 'pane-header-gear']);
    expect(header.gear.getAttribute('aria-label')).toBe('Pane settings');
    expect(header.gear.querySelector('svg')).not.toBeNull();
    applyPaneHeaderSettings(header, { ...getSettings(), paneHeaderHeight: 18 });
    expect([header.gear.style.width, header.gear.style.height, header.gear.style.getPropertyValue('--tp-pane-gear-icon'), header.gear.style.top]).toEqual(['15px', '15px', '13px', '']);
    // Bare: below the bar's line.
    applyPaneHeaderSettings(header, { ...getSettings(), paneHeaderHeight: 4 });
    expect(header.el.classList.contains('pane-header-bare')).toBe(true);
    expect([header.gear.style.width, header.gear.style.top]).toEqual(['15px', '4px']);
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

  it('does not open at a plain right click in a pane, and leaves it to the terminal and the page', () => {
    const reached = vi.fn();
    document.addEventListener('contextmenu', reached, { once: true });
    const screen = leaves[0].container.querySelector('.xterm-screen') ?? leaves[0].container;
    screen.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 20, clientY: 20 }));
    expect(shown()).toBe(false);
    // Not stopped in the pane: the document's guard (context-menu.ts) keeps the engine's menu off.
    expect(reached).toHaveBeenCalledTimes(1);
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

  it("the pane's gear opens its Pane Settings, not the menu", () => {
    shiftRight(leaves[1]);
    leaves[1].header.gear.click();
    expect(config.opened).toBe(1);
    expect(shown()).toBe(false);
  });

  it('opens at the menu key, as before: the context menu event that follows it in the pane', () => {
    const textarea = leaves[0].container.querySelector('textarea')!;
    textarea.dispatchEvent(new KeyboardEvent('keydown', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    textarea.dispatchEvent(new KeyboardEvent('keyup', { key: 'ContextMenu', bubbles: true, cancelable: true }));
    const e = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 0 });
    const pane = leaves[0].container;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this === pane) return new DOMRect(0, 0, 500, 600);
      return this.classList.contains('split-context-menu') ? new DOMRect(0, 0, 160, 200) : new DOMRect(0, 0, 0, 0);
    });
    vi.stubGlobal('innerWidth', 1000);
    vi.stubGlobal('innerHeight', 600);
    textarea.dispatchEvent(e);
    expect(shown()).toBe(true);
    expect(e.defaultPrevented).toBe(true);
    // Centred in the pane: the key has no pointer.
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

  it('a press on the gear takes no keyboard and does not reach the pane', () => {
    const reached = vi.fn();
    leaves[0].container.addEventListener('mousedown', reached);
    const e = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
    leaves[0].header.gear.dispatchEvent(e);
    expect(e.defaultPrevented).toBe(true);
    expect(reached).not.toHaveBeenCalled();
  });

  it("offers at a Shift+right click every item the right click's menu did, and each does its work", async () => {
    const leaf = leaves[0];
    shiftRight(leaf);
    expect(items()).toEqual(['Copy', 'Paste', 'Select All', 'New H Split', 'New V Split', 'Remove Pane', 'Mute Window Audio',
      'Pane Settings…', 'Save Tab as Template…', 'Save Window as Preset…']);
    const clipboard = { readText: vi.fn(async () => 'pasted'), writeText: vi.fn(async () => {}) };
    vi.stubGlobal('navigator', { ...navigator, clipboard });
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
    expect(clipboard.writeText).toHaveBeenCalledWith('text');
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
    // The last pane has no Remove Pane.
    shiftRight(tree.getAllLeaves()[0]);
    expect(items()).not.toContain('Remove Pane');
  });
});
