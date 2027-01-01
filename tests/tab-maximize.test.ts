import { describe, it, expect, vi, beforeEach } from 'vitest';

let nextSession = 0;
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'create_session' ? { session_id: `s${++nextSession}` } : null)),
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { asNewTab } from '../src/tab-session';
import { SplitViewTree } from '../src/split-view';
import { updateSetting } from '../src/settings';
import { installFakeTree, rowLayout, setUpPage } from './fixtures/tab-harness';

/** Maximize Focused Pane is each tab's own (Settings' This Tab), a new tab taking Maximize Focused Pane by Default. */
describe("a tab's Maximize Focused Pane", () => {
  let tabs: TabManager;
  beforeEach(() => {
    installFakeTree();
    // The mode's layout needs a real page: here only whether it is on.
    vi.spyOn(SplitViewTree.prototype, 'setMaximizeFocused').mockImplementation(function (this: SplitViewTree, on: boolean) {
      (this as unknown as { _maximize: boolean })._maximize = on;
    });
    updateSetting('maximizeFocusedPaneByDefault', false);
    const { root, bar } = setUpPage();
    tabs = new TabManager(root, bar);
  });

  const trees = () => tabs.tabIds().map((id) => tabs.treeOf(id)!);
  const one = { shellName: 'pwsh', focusedPane: null, root: rowLayout(1) };

  it('is off in a new tab, or on where Maximize Focused Pane by Default is', async () => {
    await tabs.createTab(null, 'cmd');
    updateSetting('maximizeFocusedPaneByDefault', true);
    await tabs.createTab(null, 'cmd');
    expect(trees().map((t) => t.maximizeFocused)).toEqual([false, true]);
  });

  it("is set for the selected tab only, which is what it reads", async () => {
    await tabs.createTab(null, 'cmd');
    await tabs.createTab(null, 'cmd');
    tabs.setMaximizeFocusedPane(true);
    expect(trees().map((t) => t.maximizeFocused)).toEqual([false, true]);
    expect(tabs.maximizeFocusedPane).toBe(true);
    tabs.switchTab(tabs.tabIds()[0]!);
    expect(tabs.maximizeFocusedPane).toBe(false);
  });

  it('is saved with each tab, only while on', async () => {
    await tabs.createTab(null, 'cmd');
    await tabs.createTab(null, 'cmd');
    tabs.setMaximizeFocusedPane(true);
    expect(tabs.captureTabs().tabs.map((t) => 'maximizeFocusedPane' in t ? t.maximizeFocusedPane : 'absent')).toEqual(['absent', true]);
  });

  it('comes back as each tab was saved, whatever the default', async () => {
    updateSetting('maximizeFocusedPaneByDefault', true);
    await tabs.restoreTabs([{ ...one, maximizeFocusedPane: true }, one], 0, {}, false);
    expect(trees().map((t) => t.maximizeFocused)).toEqual([true, false]);
  });

  it('goes with a tab carried to another window, whatever the default', () => {
    const carrier = (tabs as unknown as { carrier: { openCarriedTab(p: unknown): void } }).carrier;
    carrier.openCarriedTab({ version: 1, tab: { ...one, maximizeFocusedPane: true }, panes: { s9: { paneId: 'p1', scrollback: '', content: [], consent: null } } });
    expect(trees().map((t) => t.maximizeFocused)).toEqual([true]);
  });

  it('on in every tab at once, for a parked window saved before it was each tab\'s', async () => {
    await tabs.createTab(null, 'cmd');
    await tabs.createTab(null, 'cmd');
    tabs.setMaximizeFocusedPaneInEvery(true);
    expect(trees().map((t) => t.maximizeFocused)).toEqual([true, true]);
  });

  it('tells its listeners when the selected tab changes', async () => {
    const heard = vi.fn();
    tabs.onTabSwitch(heard);
    await tabs.createTab(null, 'cmd');
    await tabs.createTab(null, 'cmd');
    heard.mockClear();
    tabs.switchTab(tabs.tabIds()[0]!);
    expect(heard).toHaveBeenCalled();
  });
});

describe('a pane dragged out into a tab of its own', () => {
  it('takes Maximize Focused Pane by Default, being a new tab', () => {
    const base = { shellName: 'pwsh', title: 't', focusedPane: 'p1', root: rowLayout(1) };
    updateSetting('maximizeFocusedPaneByDefault', true);
    expect(asNewTab(base).maximizeFocusedPane).toBe(true);
    updateSetting('maximizeFocusedPaneByDefault', false);
    expect('maximizeFocusedPane' in asNewTab(base)).toBe(false);
  });
});
