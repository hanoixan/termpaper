import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Call } from './fixtures/tab-harness';

const calls: Call[] = [];
let nextSession = 0;
const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  calls.push({ cmd, args });
  if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { installFakeTree, made, rowLayout, setUpPage } from './fixtures/tab-harness';

describe('a tab', () => {
  let tabs: TabManager;
  beforeEach(() => {
    calls.length = 0;
    installFakeTree();
    const { root, bar } = setUpPage();
    tabs = new TabManager(root, bar);
  });

  const tabEls = () => Array.from(document.querySelectorAll<HTMLElement>('.titlebar-tab'));

  it('has its own id, not one of its panes\' session ids', async () => {
    await tabs.createTab(null, 'cmd');
    await tabs.restoreTabs([{ shellName: 'pwsh', focusedPane: null, root: rowLayout(2) }], 0, {}, false);
    const ids = tabEls().map((el) => el.dataset.tabId);
    const sessions = made.map((leaf) => leaf.sessionId);
    expect(ids).toHaveLength(2);
    expect(new Set(ids).size).toBe(2);
    for (const id of ids) {
      expect(id).toBeTruthy();
      expect(sessions).not.toContain(id);
    }
    expect(tabEls().every((el) => el.dataset.sessionId === undefined)).toBe(true);
  });

  it('is still closed by its button once the pane it opened with is gone', async () => {
    await tabs.restoreTabs([{ shellName: 'pwsh', focusedPane: null, root: rowLayout(2) }], 0, {}, false);
    const [first, second] = made;
    // The first pane goes (closed by the user, or its process exited 0).
    (tabs as unknown as { tabs: Map<string, { viewTree: { _root: unknown } }> }).tabs.values().next().value!.viewTree._root = second;
    first.container.remove();
    tabEls()[0].querySelector<HTMLButtonElement>('.tab-close')!.click();
    await vi.waitFor(() => expect(tabs.tabCount).toBe(0));
    expect(calls.filter((c) => c.cmd === 'close_session').map((c) => c.args?.sessionId)).toContain(second.sessionId);
  });
});
