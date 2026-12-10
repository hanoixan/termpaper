// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
  if (cmd === 'window_is_maximized') return false;
  calls.push({ cmd, args });
  if (cmd === 'run_id') return 42;
  return undefined;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));

let closeHandlers: (() => Promise<void>)[] = [];
// The window set events it listens for (window-session.ts listenForSets).
vi.mock('@tauri-apps/api/event', () => ({ emit: async () => {}, emitTo: async () => {}, listen: async () => () => {} }));
const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async (h: (event: { preventDefault(): void }) => Promise<void>) => { closeHandlers.push(() => h({ preventDefault: () => {} })); return () => {}; },
    scaleFactor: async () => 1,
    outerPosition: async () => logical(0, 0),
    innerSize: async () => logical(800, 600),
  }),
  availableMonitors: async () => [],
  LogicalPosition: class {},
  LogicalSize: class {},
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: class {} }));

import { WindowSession } from '../src/window-session';
import type { TabManager } from '../src/tab-manager';

function tabs(count: number) {
  return {
    tabCount: count,
    captureTabs: () => ({ tabs: [{ shellName: 'cmd', focusedPane: null, root: { kind: 'leaf' } }], activeTab: 0 }),
    claimParked: async () => null,
    checkpointWindow: async () => true,
    collectScrollback: () => null,
    endSessions: vi.fn(() => calls.push({ cmd: '(end sessions)' })),
  };
}

async function closeWindow(t: ReturnType<typeof tabs>): Promise<void> {
  const session = new WindowSession(t as unknown as TabManager, 'w1');
  session.start();
  await closeHandlers[0]();
}

describe('closing a window', () => {
  beforeEach(() => {
    calls.length = 0;
    closeHandlers = [];
  });

  it('saves it, stamped with when it closed, deletes nothing, then ends its shells', async () => {
    const t = tabs(1);
    await closeWindow(t);
    const write = calls.find((c) => c.cmd === 'write_config' && c.args?.path === 'session/w1.json');
    // The next start keeps the windows closed last, together, and drops the rest (restoreAll).
    const saved = JSON.parse(write!.args!.data as string);
    expect(saved.closedAt).toBeGreaterThan(0);
    // Which run (app start) saved it: the next start's rule applies to the newest run only.
    expect(saved.runId).toBe(42);
    expect(calls.some((c) => c.cmd === 'delete_config' || c.cmd.startsWith('discard'))).toBe(false);
    expect(t.endSessions).toHaveBeenCalledOnce();
    const cmds = calls.map((c) => c.cmd);
    expect(cmds.indexOf('(end sessions)')).toBeGreaterThan(cmds.indexOf('write_config'));
  });

  it('then asks the app to end the window (teardown.rs: its page closed first on macOS), not the default destroy', async () => {
    closeHandlers = [];
    const session = new WindowSession(tabs(1) as unknown as TabManager, 'w1');
    session.start();
    const handler = closeHandlers[0]!;
    closeHandlers = [];
    await handler();
    const cmds = calls.map((c) => c.cmd);
    expect(cmds[cmds.length - 1]).toBe('window_destroy');
    expect(cmds.indexOf('window_destroy')).toBeGreaterThan(cmds.indexOf('(end sessions)'));
  });

  it('tells the app its window id, so a window the app destroys can have its files dropped', async () => {
    const session = new WindowSession(tabs(1) as unknown as TabManager, 'w1');
    session.start();
    await vi.waitFor(() => expect(calls.find((c) => c.cmd === 'set_window_session')?.args).toEqual({ windowId: 'w1' }));
  });

  it('with no tab left discards its layout at once', async () => {
    await closeWindow(tabs(0));
    expect(calls.filter((c) => c.cmd === 'delete_config').map((c) => c.args?.path))
      .toEqual(['session/w1.json', 'session/w1.scrollback.json']);
    expect(calls.some((c) => c.cmd === 'write_config')).toBe(false);
  });
});
