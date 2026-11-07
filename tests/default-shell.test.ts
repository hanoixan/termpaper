// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: Record<string, unknown>) => ({ session_id: 's1' }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));

import { spawnSession } from '../src/session';
import { getSettings } from '../src/settings';

const shellAsked = () => invoke.mock.calls[invoke.mock.calls.length - 1]![1]!.shell;

describe("Settings' Default shell", () => {
  beforeEach(() => {
    invoke.mockClear();
    getSettings().defaultShell = 'C:\\Program Files\\PowerShell\\7\\pwsh.exe';
  });

  it('starts a pane with no shell of its own', async () => {
    await spawnSession(null, { paneId: 'p1' });
    expect(shellAsked()).toBe('C:\\Program Files\\PowerShell\\7\\pwsh.exe');
  });

  it("leaves a pane's own shell, a termpaper -w request's, and the app's own default as they are", async () => {
    await spawnSession('cmd.exe', { paneId: 'p1' });
    expect(shellAsked()).toBe('cmd.exe');
    await spawnSession(null, { paneId: 'p1', spawn: 'token' });
    expect(shellAsked()).toBeNull();
    await spawnSession(null, { paneId: 'p1', appDefault: true });
    expect(shellAsked()).toBeNull();
  });

  it("unset, is the app's own default", async () => {
    getSettings().defaultShell = '';
    await spawnSession(null, { paneId: 'p1' });
    expect(shellAsked()).toBeNull();
  });
});
