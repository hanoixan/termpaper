import { describe, it, expect, vi, beforeEach } from 'vitest';

let nextSession = 0;
const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { installFakeTree, made, setUpPage } from './fixtures/tab-harness';
import type { ViewLeaf } from '../src/split-view';

type Bell = { callbacks: { onLeafBell(leaf: ViewLeaf): void } };

const bells = () => Array.from(document.querySelectorAll<HTMLElement>('.tab-bell'));
const ring = (tabs: TabManager, tabId: string) => (tabs.treeOf(tabId) as unknown as Bell).callbacks.onLeafBell(made[0]);
// Shown: its icon there and not hidden (the icon is made once, and hidden while quiet).
const shown = (bell: HTMLElement) => bell.querySelector('svg') !== null && !bell.classList.contains('tab-bell-quiet');

describe("a tab's bell", () => {
  let tabs: TabManager;
  beforeEach(() => {
    installFakeTree();
    const { root, bar } = setUpPage();
    tabs = new TabManager(root, bar);
  });

  it('rings as an SVG icon of its own, with no text for a font to draw, and fades', async () => {
    await tabs.createTab(null, 'a');
    const bell = bells()[0];
    expect(shown(bell)).toBe(false);

    ring(tabs, tabs.activeTab!);
    expect(shown(bell)).toBe(true);
    expect(bell.textContent!.trim()).toBe('');
    expect(bell.classList.contains('tab-bell-fade')).toBe(true);
    // Named for assistive technology while it rings.
    expect(bell.getAttribute('aria-label')).toBe('Bell');
    // Faded out: blank again, and unnamed.
    bell.dispatchEvent(new Event('animationend'));
    expect(shown(bell)).toBe(false);
    expect(bell.getAttribute('aria-label')).toBeNull();
    expect(bell.classList.contains('tab-bell-fade')).toBe(false);
  });

  it('stays in a background tab until that tab is shown, then fades', async () => {
    await tabs.createTab(null, 'a');
    const first = tabs.activeTab!;
    await tabs.createTab(null, 'b');
    const bell = bells()[0];
    ring(tabs, first);
    expect(shown(bell)).toBe(true);
    expect(bell.classList.contains('tab-bell-fade')).toBe(false);
    tabs.switchTab(first);
    expect(bell.classList.contains('tab-bell-fade')).toBe(true);
  });
});
