import { describe, it, expect, vi, beforeEach } from 'vitest';

/** Spawns the test settles itself, as slow ones would. */
const spawning: { resolve: (v: unknown) => void; paneId: string }[] = [];
let nextSession = 0;
const invoke = vi.fn((cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  if (cmd === 'create_session') return new Promise((resolve) => spawning.push({ resolve, paneId: args!.paneId as string }));
  return Promise.resolve(null);
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w1', close: vi.fn() }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { installFakeTree, made, rowLayout, setUpPage } from './fixtures/tab-harness';
import type { LayoutNode } from '../src/layout';

/** rowLayout with its own pane ids. */
function panes(prefix: string, n: number): LayoutNode {
  const layout = JSON.parse(JSON.stringify(rowLayout(n)).replace(/"p(\d)"/g, `"${prefix}$1"`));
  return layout;
}

const settle = (count: number) => {
  for (const s of spawning.splice(0, count)) s.resolve({ session_id: `s${++nextSession}` });
};

/**
 * ConPTY holds a shell's output for up to about a second until its first
 * query is answered, which only the pane's terminal does: a restored pane's
 * output must start soon after its shell, not after every other pane's.
 */
describe('restoring a window', () => {
  beforeEach(() => {
    spawning.length = 0;
    installFakeTree();
  });

  it("spawns a tab's panes all at once, and builds the tab as soon as they are up", async () => {
    const { root, bar } = setUpPage();
    const tabs = new TabManager(root, bar);
    const restoring = tabs.restoreTabs([
      { shellName: 'a', focusedPane: null, root: panes('a', 4) },
      { shellName: 'b', focusedPane: null, root: panes('b', 3) },
    ], 0, {}, false);
    await vi.waitFor(() => expect(spawning.length).toBe(4));
    expect(spawning.map((s) => s.paneId)).toEqual(['a1', 'a2', 'a3', 'a4']);
    expect(made).toEqual([]);
    settle(4);
    // The first tab's panes exist (their output starting) while the second tab's shells spawn.
    await vi.waitFor(() => expect(made.length).toBe(4));
    await vi.waitFor(() => expect(spawning.length).toBe(3));
    settle(3);
    await restoring;
    expect(made.length).toBe(7);
  });
});
