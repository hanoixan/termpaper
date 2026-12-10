import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Call } from './fixtures/tab-harness';

const calls: Call[] = [];
let nextSession = 0;
/** What the next create_session gives: a session (with a notice), or an error. */
let next: { notice?: string; error?: string } = {};
const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  calls.push({ cmd, args });
  if (cmd === 'create_session') {
    const { notice, error } = next;
    next = {};
    if (error) throw new Error(error);
    return { session_id: `s${++nextSession}`, ...(notice ? { notice } : {}) };
  }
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

  it('shows what the app had to say of the request (its folder gone, say) in the pane', async () => {
    next = { notice: 'termpaper: the folder /gone no longer exists: running in /home/u' };
    await tabs.createTab('/bin/zsh', 'top', { spawn: 'tok' });
    expect(made[made.length - 1].written.join('')).toContain('the folder /gone no longer exists');
    // On a line of its own: the shell's prompt after it starts at column 1, not where the notice ended.
    expect(made[made.length - 1].written.join('')).toMatch(/running in \/home\/u\x1b\[0m\r\n$/);
  });

  it('a request that could not start shows why, never a default shell', async () => {
    next = { error: 'no such shell /gone/zsh' };
    await tabs.createTab('/gone/zsh', 'top', { spawn: 'tok' });
    expect(sessions()).toHaveLength(1);
    const leaf = made[made.length - 1];
    expect(leaf.opts.failed).toEqual({ shell: '/gone/zsh', error: 'no such shell /gone/zsh' });
  });

  it('a plain tab that cannot start still fails as before', async () => {
    next = { error: 'nope' };
    await expect(tabs.createTab(null, 'cmd')).rejects.toThrow('nope');
  });

  it('a plain tab carries no token', async () => {
    await tabs.createTab(null, 'cmd');
    expect(sessions()).toEqual([expect.objectContaining({ shell: null, spawn: null })]);
  });
});
