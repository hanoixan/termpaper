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
import { installFakeTree, made, setUpPage } from './fixtures/tab-harness';

/** A window opened for `termpaper -w`/`-W` (index.html?spawn=<token>) runs the request in its first tab. */
describe('a tab for a termpaper -w request', () => {
  let tabs: TabManager;
  beforeEach(() => {
    calls.length = 0;
    installFakeTree();
    const { root, bar } = setUpPage();
    tabs = new TabManager(root, bar);
  });

  const sessions = () => calls.filter((c) => c.cmd === 'create_session').map((c) => c.args);

  it('starts its pane with the request token, and keeps the caller\'s shell for later splits', async () => {
    await tabs.createTab('/bin/zsh', 'top', { spawn: 'tok123' });
    expect(sessions()).toEqual([expect.objectContaining({ shell: '/bin/zsh', spawn: 'tok123' })]);
    expect(made[made.length - 1].shellPath).toBe('/bin/zsh');
    expect(document.querySelector('.titlebar-tab')?.textContent).toContain('top');
  });

  it('a plain tab carries no token', async () => {
    await tabs.createTab(null, 'cmd');
    expect(sessions()).toEqual([expect.objectContaining({ shell: null, spawn: null })]);
  });
});
