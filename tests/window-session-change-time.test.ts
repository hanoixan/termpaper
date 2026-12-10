// @vitest-environment node
import { describe, it, expect, vi } from 'vitest';

const writes: string[] = [];
const invoke = vi.fn((cmd: string, args?: { path?: string }) => {
  if (cmd === 'window_is_maximized') return Promise.resolve(false);
  if (cmd === 'write_config') writes.push(args!.path!);
  return Promise.resolve(undefined);
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { path?: string }) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: async () => {}, emitTo: async () => {}, listen: async () => () => {} }));
const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async () => () => {},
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

describe('WindowSession saves', () => {
  it("a pane's change time alone does not rewrite the session file; a real change does", async () => {
    vi.useFakeTimers();
    let changedAt = 1_000;
    let title = 'bash';
    const tabs = {
      tabCount: 1,
      // A pane getting bytes all along: its change time moves at every save.
      captureTabs: () => ({
        tabs: [{ shellName: 'bash', title, focusedPane: null, root: { kind: 'leaf', changedAt: changedAt++ } }],
        activeTab: 0,
      }),
      claimParked: async () => null,
      checkpointWindow: async () => true,
      collectScrollback: () => null,
      endSessions: () => {},
    };
    const session = new WindowSession(tabs as unknown as TabManager, 'w1');
    session.start();
    const layoutWrites = () => writes.filter((p) => p === 'session/w1.json').length;
    await vi.advanceTimersByTimeAsync(2000);
    expect(layoutWrites()).toBe(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(layoutWrites()).toBe(1);
    title = 'vim';
    await vi.advanceTimersByTimeAsync(2000);
    expect(layoutWrites()).toBe(2);
    vi.useRealTimers();
  });
});
