import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { log } from '../src/log';
import { logLine } from './fixtures/console';

const calls: { cmd: string; args?: Record<string, unknown> }[] = [];
/** write_config calls waiting for the disk, in order. */
const pendingWrites: { path: string; done: () => void }[] = [];
let nextSession = 0;
const invoke = vi.fn((cmd: string, args?: Record<string, unknown>): Promise<unknown> => {
  if (cmd === 'window_is_maximized') return Promise.resolve(false);
  calls.push({ cmd, args });
  if (cmd === 'create_session') return Promise.resolve({ session_id: `s${++nextSession}` });
  if (cmd === 'write_config') return new Promise<void>((done) => pendingWrites.push({ path: args!.path as string, done }));
  return Promise.resolve(null);
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
const closeHandlers: (() => Promise<void>)[] = [];
const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'w1',
    close: vi.fn(),
    onCloseRequested: async (h: (event: { preventDefault(): void }) => Promise<void>) => { closeHandlers.push(() => h({ preventDefault: () => {} })); return () => {}; },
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
import { installFakeTree, made, rowLayout, setUpPage } from './fixtures/tab-harness';

async function threePanes(): Promise<TabManager> {
  const { root, bar } = setUpPage();
  const tabs = new TabManager(root, bar);
  await tabs.restoreTabs([{ shellName: 'cmd', focusedPane: null, root: rowLayout(3) }], 0, {}, false);
  return tabs;
}

describe('saving history', () => {
  beforeEach(() => {
    calls.length = 0;
    pendingWrites.length = 0;
    installFakeTree();
  });

  it('serializes again only the panes with output since the last save', async () => {
    const tabs = await threePanes();
    const serialize = made.map((leaf) => vi.spyOn(leaf.serializer, 'serialize'));
    expect(tabs.collectScrollback(true)).toEqual({ p1: 'history of s1', p2: 'history of s2', p3: 'history of s3' });
    expect(serialize.map((s) => s.mock.calls.length)).toEqual([1, 1, 1]);

    expect(tabs.collectScrollback(true)).toBeNull();
    made[1].outputSinceSnapshot = true;
    made[1].history = 'more';
    expect(tabs.collectScrollback(true)).toEqual({ p1: 'history of s1', p2: 'more', p3: 'history of s3' });
    expect(serialize.map((s) => s.mock.calls.length)).toEqual([1, 2, 1]);

    // The final save on close takes every pane, still serializing only the changed ones.
    expect(tabs.collectScrollback(false)).toEqual({ p1: 'history of s1', p2: 'more', p3: 'history of s3' });
    expect(serialize.map((s) => s.mock.calls.length)).toEqual([1, 2, 1]);
  });

  it('forgets a closed pane', async () => {
    const tabs = await threePanes();
    await tabs.restoreTabs([{ shellName: 'cmd', focusedPane: null, root: { type: 'pane', id: 'q1', shell: null, startCwd: null, cwd: null, command: null } }], 0, {}, false);
    expect(Object.keys(tabs.collectScrollback(true)!)).toEqual(['p1', 'p2', 'p3', 'q1']);
    const ids = Array.from(document.querySelectorAll<HTMLElement>('.titlebar-tab')).map((el) => el.dataset.tabId!);
    await tabs.closeTab(ids[1]);
    expect(Object.keys(tabs.collectScrollback(false)!)).toEqual(['p1', 'p2', 'p3']);
  });
});

describe('a restored session', () => {
  beforeEach(() => {
    calls.length = 0;
    installFakeTree();
  });

  it('starts a pane with a starting folder there, and one without in its last folder', async () => {
    const { root, bar } = setUpPage();
    const tabs = new TabManager(root, bar);
    const pane = (id: string, startCwd: string | null, cwd: string) => ({ type: 'pane' as const, id, shell: null, startCwd, cwd, command: null });
    await tabs.restoreTabs([{
      shellName: 'cmd', focusedPane: null,
      root: { type: 'split', direction: 'vertical', sizes: [0.5, 0.5], children: [pane('r1', 'C:\\start', 'C:\\last'), pane('r2', null, 'C:\\last2')] },
    }], 0, {}, true);
    const folders = calls.filter((c) => c.cmd === 'create_session').map((c) => [c.args!.paneId, c.args!.cwd]);
    expect(folders).toEqual([['r1', 'C:\\start'], ['r2', 'C:\\last2']]);
  });
});

describe('saving a window', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    calls.length = 0;
    pendingWrites.length = 0;
    closeHandlers.length = 0;
    installFakeTree();
  });
  afterEach(() => vi.useRealTimers());

  it('writes the save on close after one under way, so the last written is the last made', async () => {
    const tabs = await threePanes();
    const session = new WindowSession(tabs, 'w-id');
    session.start();
    await vi.advanceTimersByTimeAsync(2000);
    // A periodic save is writing the layout, slowly.
    expect(pendingWrites.map((w) => w.path)).toEqual(['session/w-id.json']);
    const closing = closeHandlers[0]();
    await vi.advanceTimersByTimeAsync(100);
    expect(pendingWrites.length).toBe(1);
    pendingWrites[0].done();
    await vi.advanceTimersByTimeAsync(0);
    // Then the close's own: the layout (stamped closed), then the history.
    await vi.waitFor(() => expect(pendingWrites.length).toBe(2));
    expect(JSON.parse(calls.filter((c) => c.cmd === 'write_config')[1].args!.data as string).closedAt).toBeTypeOf('number');
    pendingWrites[1].done();
    await vi.waitFor(() => expect(pendingWrites.length).toBe(3));
    expect(pendingWrites[2].path).toBe('session/w-id.scrollback.json');
    pendingWrites[2].done();
    await closing;
  });
});

describe('what counts as changed for the next save', () => {
  beforeEach(() => {
    calls.length = 0;
    installFakeTree();
  });

  it('a pane whose serialization fails stops counting as changed, and says so once', async () => {
    const tabs = await threePanes();
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    vi.spyOn(made[0].serializer, 'serialize').mockImplementation(() => { throw new Error('broken buffer'); });
    expect(Object.keys(tabs.collectScrollback(true)!)).toEqual(['p2', 'p3']);
    expect(tabs.collectScrollback(true)).toBeNull();
    made[0].outputSinceSnapshot = true;
    tabs.collectScrollback(true);
    expect(warn.mock.calls.filter((c) => logLine(...c).includes('serialize')).length).toBe(1);
    warn.mockRestore();
  });

  it('output counts once xterm has parsed it, not as it arrives', async () => {
    const { markingParsed } = await import('../src/output-flow');
    const changed = vi.fn();
    const parsing: (() => void)[] = [];
    const sink = markingParsed({
      output: () => {},
      whenParsed: (fn) => parsing.push(fn),
      foreground: () => {},
      held: () => {},
      exit: () => {},
    }, changed);
    const acked = vi.fn();
    sink.output(new Uint8Array(3));
    sink.whenParsed(acked);
    expect(changed).not.toHaveBeenCalled();
    parsing.splice(0).forEach((fn) => fn());
    expect(changed).toHaveBeenCalledTimes(1);
    expect(acked).toHaveBeenCalledTimes(1);
  });
});
