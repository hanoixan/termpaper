/**
 * Tab focus mode (Alt+Up past a tab's top pane): Alt+Left and Alt+Right move
 * along the tabs and on to the + and [+] buttons, Enter opens a button's
 * shell list, the arrows and Enter choose in it, Escape closes it, and
 * Alt+Down leaves the mode.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let nextSession = 0;
const invoke = vi.fn(async (cmd: string): Promise<unknown> => (cmd === 'create_session' ? { session_id: `s${++nextSession}` } : null));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { installFakeTree } from './fixtures/tab-harness';

describe('tab focus mode', () => {
  let tabs: TabManager;
  let chosen: string[];

  beforeEach(async () => {
    installFakeTree();
    document.body.innerHTML = `
      <div id="tabs"></div>
      <div id="titlebar-new-tab-wrapper">
        <button id="titlebar-new-tab">+</button>
        <button id="titlebar-new-window">[+]</button>
        <div id="titlebar-new-dropdown"></div>
      </div>
      <div id="root"></div>`;
    // jsdom lays nothing out: every item in the list counts as shown.
    vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
    chosen = [];
    const dropdown = document.getElementById('titlebar-new-dropdown')!;
    for (const name of ['pwsh', 'cmd', 'bash']) {
      const item = document.createElement('button');
      item.className = 'dropdown-item';
      item.textContent = name;
      item.addEventListener('click', () => chosen.push(`${dropdown.dataset.mode} ${name}`));
      dropdown.appendChild(item);
    }
    tabs = new TabManager(document.getElementById('root')!, document.getElementById('tabs')!);
    await tabs.createTab(null, 'one');
    await tabs.createTab(null, 'two');
  });

  afterEach(() => {
    tabs.exitTabFocusMode();
    vi.restoreAllMocks();
  });

  const key = (k: string, altKey = false) => document.dispatchEvent(new KeyboardEvent('keydown', { key: k, altKey, bubbles: true, cancelable: true }));
  /** What has the mode's mark: a tab (by id) or a button (by element id). */
  const focused = () => Array.from(document.querySelectorAll<HTMLElement>('.tab-focused')).map((el) => el.dataset.tabId ?? el.id);
  const tabNames = () => Array.from(document.querySelectorAll<HTMLElement>('.titlebar-tab')).map((el) => el.dataset.tabId);
  const dropdown = () => document.getElementById('titlebar-new-dropdown')!;
  const highlighted = () => Array.from(dropdown().querySelectorAll('.dropdown-item-focused')).map((el) => el.textContent);

  it('moves along the tabs and on to the + and [+] buttons, and back', () => {
    const [first, second] = tabNames();
    tabs.enterTabFocusMode();
    expect(tabs.activeTab).toBe(second);
    expect(focused()).toEqual([second]);
    key('ArrowLeft', true);
    expect(tabs.activeTab).toBe(first);
    expect(focused()).toEqual([first]);
    key('ArrowLeft', true);
    expect(tabs.activeTab).toBe(first);
    key('ArrowRight', true);
    expect(tabs.activeTab).toBe(second);
    key('ArrowRight', true);
    expect(focused()).toEqual(['titlebar-new-tab']);
    key('ArrowRight', true);
    expect(focused()).toEqual(['titlebar-new-window']);
    key('ArrowRight', true);
    expect(focused()).toEqual(['titlebar-new-window']);
    key('ArrowLeft', true);
    expect(focused()).toEqual(['titlebar-new-tab']);
    key('ArrowLeft', true);
    expect(tabs.activeTab).toBe(second);
    expect(focused()).toEqual([second]);
    // The plain arrows move too (the keyboard is the mode's: no pane has it).
    key('ArrowLeft');
    expect(tabs.activeTab).toBe(first);
    // With Ctrl, they are not the mode's.
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', ctrlKey: true, bubbles: true, cancelable: true }));
    expect(tabs.activeTab).toBe(first);
  });

  it('opens a button\'s shell list on Enter, and chooses in it', () => {
    tabs.enterTabFocusMode();
    key('ArrowRight', true);
    key('ArrowRight', true);
    key('Enter');
    expect(dropdown().classList.contains('open')).toBe(true);
    expect(dropdown().dataset.mode).toBe('window');
    expect(highlighted()).toEqual(['pwsh']);
    key('ArrowUp');
    expect(highlighted()).toEqual(['bash']);
    key('ArrowDown');
    key('ArrowDown');
    expect(highlighted()).toEqual(['cmd']);
    key('Enter');
    expect(chosen).toEqual(['window cmd']);
    expect(dropdown().classList.contains('open')).toBe(false);
    expect(highlighted()).toEqual([]);
    // Choosing leaves the mode.
    expect(document.querySelectorAll('.tab-focused')).toHaveLength(0);
    key('ArrowLeft', true);
    expect(document.querySelectorAll('.tab-focused')).toHaveLength(0);
  });

  it('closes the list on Escape and stays in the mode', () => {
    tabs.enterTabFocusMode();
    key('ArrowRight', true);
    key('Enter');
    expect(dropdown().dataset.mode).toBe('tab');
    key('Escape');
    expect(dropdown().classList.contains('open')).toBe(false);
    expect(focused()).toEqual(['titlebar-new-tab']);
    expect(chosen).toEqual([]);
  });

  it('is left with Alt+Down', () => {
    tabs.enterTabFocusMode();
    key('ArrowDown', true);
    expect(document.querySelectorAll('.tab-focused')).toHaveLength(0);
    tabs.enterTabFocusMode();
    expect(document.querySelectorAll('.tab-focused')).toHaveLength(1);
    tabs.exitTabFocusMode();
    expect(document.querySelectorAll('.tab-focused')).toHaveLength(0);
  });
});
