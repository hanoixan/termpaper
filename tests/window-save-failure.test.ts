import { describe, it, expect, vi, afterEach } from 'vitest';

const invoke = vi.fn(async (cmd: string): Promise<unknown> => {
  if (cmd === 'window_is_maximized') return false;
  if (cmd === 'create_session') return { session_id: 's1' };
  if (cmd === 'write_config') throw new Error('There is not enough space on the disk. (os error 112)');
  if (cmd === 'run_id') return 1;
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string) => invoke(cmd) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'w1',
    close: vi.fn(),
    onCloseRequested: async () => () => {},
    scaleFactor: async () => 1,
    outerPosition: async () => logical(0, 0),
    innerSize: async () => logical(800, 600),
  }),
  availableMonitors: async () => [],
  LogicalPosition: class {},
  LogicalSize: class {},
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { TabManager } from '../src/tab-manager';
import { WindowSession } from '../src/window-session';
import { log } from '../src/log';
import { installFakeTree, rowLayout, setUpPage } from './fixtures/tab-harness';

describe('a window save that keeps failing', () => {
  afterEach(() => vi.useRealTimers());

  it('is logged once a minute, not at every try', async () => {
    installFakeTree();
    const { root, bar } = setUpPage();
    const tabs = new TabManager(root, bar);
    await tabs.restoreTabs([{ shellName: 'cmd', focusedPane: null, root: rowLayout(1) }], 0, {}, false);
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    vi.useFakeTimers();
    const session = new WindowSession(tabs);
    session.start();
    // The layout is tried every 2 s: 50 s of a full disk.
    for (let i = 0; i < 25; i++) await vi.advanceTimersByTimeAsync(2000);
    const saves = warn.mock.calls.filter((c) => c[0] === 'session' && String(c[1]).startsWith('Could not save the window'));
    expect(invoke.mock.calls.filter(([cmd]) => cmd === 'write_config').length).toBeGreaterThan(10);
    expect(saves).toEqual([['session', 'Could not save the window:', new Error('There is not enough space on the disk. (os error 112)')]]);
  });
});
