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
import { installFakeTree, made, rowLayout, setUpPage } from './fixtures/tab-harness';
import type { FakeLeaf } from './fixtures/tab-harness';

/** What a pane's renderer was last told: released (hidden) or restored (shown). */
const lastCall = (leaf: FakeLeaf): 'release' | 'restore' | null => {
  const r = leaf.renderer as unknown as { release: { mock: { invocationCallOrder: number[] } }; restore: { mock: { invocationCallOrder: number[] } } };
  const rel = Math.max(0, ...r.release.mock.invocationCallOrder);
  const res = Math.max(0, ...r.restore.mock.invocationCallOrder);
  if (!rel && !res) return null;
  return rel > res ? 'release' : 'restore';
};

describe('panes in hidden tabs', () => {
  let tabs: TabManager;
  beforeEach(() => {
    installFakeTree();
    const { root, bar } = setUpPage();
    tabs = new TabManager(root, bar);
  });

  it('give their WebGL context back while their tab is hidden, and get it again when it is shown', async () => {
    await tabs.restoreTabs([
      { shellName: 'a', focusedPane: null, root: rowLayout(2) },
      { shellName: 'b', focusedPane: null, root: rowLayout(1) },
    ], 1, {}, false);
    const [a1, a2, b1] = made;
    expect([lastCall(a1), lastCall(a2)]).toEqual(['release', 'release']);
    expect(lastCall(b1)).not.toBe('release');

    const ids = Array.from(document.querySelectorAll<HTMLElement>('.titlebar-tab')).map((el) => el.dataset.tabId!);
    tabs.switchTab(ids[0]);
    expect([lastCall(a1), lastCall(a2)]).toEqual(['restore', 'restore']);
    expect(lastCall(b1)).toBe('release');
  });

  it('made in a tab that is not shown start released', async () => {
    await tabs.createTab(null, 'a');
    const first = made[0];
    await tabs.createTab(null, 'b');
    expect(lastCall(first)).toBe('release');
    expect(lastCall(made[1])).not.toBe('release');
  });
});
