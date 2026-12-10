// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

const calls: { cmd: string; path?: string }[] = [];
/** Each write_config waits until released, as a slow disk would. */
const pendingWrites: (() => void)[] = [];
const invoke = vi.fn((cmd: string, args?: { path?: string }) => {
  if (cmd === 'window_is_maximized') return Promise.resolve(false);
  calls.push({ cmd, path: args?.path });
  if (cmd === 'write_config') return new Promise<void>((resolve) => pendingWrites.push(resolve));
  return Promise.resolve(undefined);
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { path?: string }) => invoke(cmd, args) }));

const closeHandlers: (() => Promise<void>)[] = [];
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

describe('WindowSession close', () => {
  it('keeps the saved layout when its last tab closes during the close', async () => {
    const tabs = {
      tabCount: 1,
      captureTabs: () => ({
        tabs: [{ shellName: 'cmd', focusedPane: null, root: { kind: 'leaf' } }],
        activeTab: 0,
      }),
      claimParked: async () => null,
      checkpointWindow: async () => true,
      collectScrollback: () => null,
      endSessions: () => {},
    };
    const session = new WindowSession(tabs as unknown as TabManager, 'w1');
    session.start();
    const [onClose] = closeHandlers;

    // The user closes the window: its layout is being written...
    const first = onClose();
    await vi.waitFor(() => expect(pendingWrites.length).toBe(1));
    // ...when a shell exits 0, its pane, tab and window close (close requested again).
    tabs.tabCount = 0;
    const second = onClose();
    pendingWrites.forEach((release) => release());
    await Promise.all([first, second]);

    expect(calls.filter((c) => c.cmd === 'delete_config')).toEqual([]);
    expect(calls.some((c) => c.cmd === 'write_config' && c.path === 'session/w1.json')).toBe(true);
  });

  it('a window opened for a termpaper -w request saves nothing, and still ends its shells on close', async () => {
    calls.length = 0;
    closeHandlers.length = 0;
    const endSessions = vi.fn();
    const tabs = {
      tabCount: 1,
      captureTabs: () => ({ tabs: [{ shellName: 'top', focusedPane: null, root: { kind: 'leaf' } }], activeTab: 0 }),
      claimParked: async () => null,
      checkpointWindow: async () => true,
      collectScrollback: () => 'history',
      endSessions,
    };
    const session = new WindowSession(tabs as unknown as TabManager, 'w2');
    session.start({ persist: false });
    await closeHandlers[0]();
    expect(calls.filter((c) => c.cmd === 'write_config')).toEqual([]);
    expect(endSessions).toHaveBeenCalled();
  });

  it('a termpaper -w window that takes a tab from elsewhere is saved from then on', async () => {
    calls.length = 0;
    closeHandlers.length = 0;
    const tabs = {
      tabCount: 1,
      captureTabs: () => ({ tabs: [{ shellName: 'cmd', focusedPane: null, root: { kind: 'leaf' } }], activeTab: 0 }),
      claimParked: async () => null,
      checkpointWindow: async () => true,
      collectScrollback: () => null,
      endSessions: () => {},
    };
    pendingWrites.length = 0;
    const session = new WindowSession(tabs as unknown as TabManager, 'w3');
    session.start({ persist: false });
    session.keep();
    const closing = closeHandlers[0]();
    await vi.waitFor(() => expect(pendingWrites.length).toBeGreaterThan(0));
    pendingWrites.forEach((release) => release());
    await closing;
    expect(calls.some((c) => c.cmd === 'write_config' && c.path === 'session/w3.json')).toBe(true);
  });
});
