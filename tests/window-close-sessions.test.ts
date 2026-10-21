import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
let lastWindow = true;
const invoke = vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
  calls.push({ cmd, args });
  if (cmd === 'window_closing') return lastWindow;
  return undefined;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));

let closeHandlers: (() => Promise<void>)[] = [];
const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: (h: () => Promise<void>) => closeHandlers.push(h),
    scaleFactor: async () => 1,
    outerPosition: async () => logical(0, 0),
    outerSize: async () => logical(800, 600),
    isMaximized: async () => false,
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

  it('that is not the last saves, ends its shells, and has its layout discarded', async () => {
    lastWindow = false;
    const t = tabs(1);
    await closeWindow(t);
    const cmds = calls.map((c) => c.cmd);
    // Saved first, so windows closed together (shutting down) all come back.
    expect(cmds.indexOf('write_config')).toBeGreaterThan(cmds.indexOf('window_closing'));
    expect(calls.find((c) => c.cmd === 'discard_window_session_later')?.args).toEqual({ windowId: 'w1' });
    expect(t.endSessions).toHaveBeenCalledOnce();
    expect(cmds.indexOf('(end sessions)')).toBeGreaterThan(cmds.indexOf('write_config'));
  });

  it('that is the last keeps its layout and ends its shells', async () => {
    lastWindow = true;
    const t = tabs(1);
    await closeWindow(t);
    expect(calls.some((c) => c.cmd === 'write_config' && c.args?.path === 'session/w1.json')).toBe(true);
    expect(calls.some((c) => c.cmd === 'discard_window_session_later' || c.cmd === 'delete_config')).toBe(false);
    expect(t.endSessions).toHaveBeenCalledOnce();
  });

  it('with no tab left discards its layout at once', async () => {
    lastWindow = false;
    await closeWindow(tabs(0));
    expect(calls.filter((c) => c.cmd === 'delete_config').map((c) => c.args?.path))
      .toEqual(['session/w1.json', 'session/w1.scrollback.json']);
    expect(calls.some((c) => c.cmd === 'write_config')).toBe(false);
  });
});
