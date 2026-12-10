// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const calls: { cmd: string; args: Record<string, unknown> }[] = [];
/** What window_set_put_window answers: false once the set is gone. */
let setThere = true;
/** Where KWin has the window (KDE on Wayland, window_kwin_geometry), as the user last moved it. */
let kwinAt = { x: 0, y: 0 };
/** What read_config reads, by path. */
const files = new Map<string, string>();
const invoke = vi.fn(async (cmd: string, args: Record<string, unknown> = {}) => {
  if (cmd === 'window_is_maximized') return false;
  calls.push({ cmd, args });
  if (cmd === 'run_id') return 7;
  if (cmd === 'window_set_put_window') return setThere;
  if (cmd === 'window_kwin_geometry') return { ...kwinAt, width: 800, height: 600 };
  if (cmd === 'read_config') return files.get(args.path as string) ?? null;
  if (cmd === 'list_config') return [...files.keys()].filter((k) => k.startsWith('session/')).map((k) => k.slice('session/'.length, -'.json'.length));
  return undefined;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: Record<string, unknown>) => invoke(cmd, args) }));
/** The listeners of each event, to tell this window what another one said. */
const listeners = new Map<string, (e: { payload: unknown }) => void>();
vi.mock('@tauri-apps/api/event', () => ({
  emit: vi.fn(async () => {}),
  emitTo: vi.fn(async () => {}),
  listen: vi.fn(async (name: string, fn: (e: { payload: unknown }) => void) => { listeners.set(name, fn); return () => {}; }),
}));
const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'w1',
    onCloseRequested: async () => () => {},
    scaleFactor: async () => 1,
    outerPosition: async () => logical(0, 0),
    innerSize: async () => logical(800, 600),
  }),
  availableMonitors: async () => [],
  LogicalPosition: class {},
  LogicalSize: class {},
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: class {}, getCurrentWebviewWindow: () => ({ label: 'w1' }) }));

import { WindowSession, setKwinPlaces } from '../src/window-session';
import type { TabManager } from '../src/tab-manager';

/** A window's tabs: `title` is its first tab's label (a change of layout); `history` what its panes hold. */
function window() {
  const t = {
    tabCount: 1,
    title: 'one',
    history: { p1: 'history' } as Record<string, string> | null,
    captureTabs: () => ({ tabs: [{ shellName: 'cmd', title: t.title, focusedPane: null, root: { type: 'pane', id: 'p1', shell: null, startCwd: null, cwd: null, command: null } }], activeTab: 0 }),
    claimParked: async () => null,
    checkpointWindow: async () => true,
    collectScrollback: vi.fn((_changedOnly: boolean) => t.history),
    endSessions: () => {},
  };
  return t;
}

const puts = () => calls.filter((c) => c.cmd === 'window_set_put_window').map((c) => c.args);
const sessionFiles = () => calls.filter((c) => c.cmd === 'write_config' && c.args.path === 'session/w-id.json').map((c) => JSON.parse(c.args.data as string));
const tick = () => vi.advanceTimersByTimeAsync(2000);

describe('saving a window of a window set, and a free one', () => {
  let t: ReturnType<typeof window>;
  let session: WindowSession;

  beforeEach(async () => {
    calls.length = 0;
    listeners.clear();
    setThere = true;
    vi.useFakeTimers();
    t = window();
    session = new WindowSession(t as unknown as TabManager, 'w-id');
    session.start();
    await vi.advanceTimersByTimeAsync(0);
  });
  afterEach(() => vi.useRealTimers());

  it('a free window saves its whole layout to its last state, and nothing to a set', async () => {
    await tick();
    expect(sessionFiles()).toHaveLength(1);
    expect(sessionFiles()[0]).toMatchObject({ id: 'w-id', runId: 7, tabs: [{ title: 'one' }] });
    expect('set' in sessionFiles()[0]).toBe(false);
    expect(puts()).toEqual([]);
  });

  it('joining a set writes the whole window to it at once, its history in the last state too', async () => {
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1', other: 'm2' } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(puts()).toEqual([{ name: 'dev', window: { member: 'm1', layout: expect.objectContaining({ id: 'm1', tabs: [expect.objectContaining({ title: 'one' })] }), scrollback: { p1: 'history' } }, left: null }]);
    expect(t.collectScrollback).toHaveBeenCalledWith(false);
    expect(calls.some((c) => c.cmd === 'write_config' && c.args.path === 'session/w-id.scrollback.json')).toBe(true);
    expect(session.membership).toEqual({ name: 'dev', member: 'm1' });
    // Its last state says it is the set's window.
    await tick();
    expect(sessionFiles()[sessionFiles().length - 1]).toMatchObject({ set: { name: 'dev', member: 'm1' } });
  });

  it('joining another set takes it out of the one it was in, in the same write', async () => {
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
    await vi.advanceTimersByTimeAsync(0);
    listeners.get('window-set-join')!({ payload: { name: 'next', members: { w1: 'n1' } } });
    await vi.advanceTimersByTimeAsync(0);
    expect(puts().map((p) => [p.name, (p.window as { member: string }).member, p.left])).toEqual([
      ['dev', 'm1', null],
      ['next', 'n1', { name: 'dev', member: 'm1' }],
    ]);
    expect(session.membership).toEqual({ name: 'next', member: 'n1' });
  });

  it("with Auto-update on, each change goes to the set's file; off, only to its last state", async () => {
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
    await tick();
    calls.length = 0;
    t.title = 'two';
    await tick();
    // At most one write every 5 s: the change waits for it.
    expect(puts()).toEqual([]);
    t.title = 'three';
    await vi.advanceTimersByTimeAsync(4000);
    expect(puts()).toEqual([{ name: 'dev', window: { member: 'm1', layout: expect.objectContaining({ tabs: [expect.objectContaining({ title: 'three' })] }) }, left: null }]);

    listeners.get('window-set-changed')!({ payload: { name: 'dev', autoUpdate: false } });
    await tick();
    calls.length = 0;
    t.title = 'four';
    await vi.advanceTimersByTimeAsync(8000);
    expect(puts()).toEqual([]);
    expect(sessionFiles()).toHaveLength(1);
    // Update writes it all, history too.
    listeners.get('window-set-update')!({ payload: { name: 'dev' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(puts()).toEqual([{ name: 'dev', window: expect.objectContaining({ member: 'm1', scrollback: { p1: 'history' } }), left: null }]);
  });

  it("under KWin, each Auto-update write reads the window's place again: a window moved since its set was made keeps its new place", async () => {
    setKwinPlaces(true);
    try {
      kwinAt = { x: 100, y: 50 };
      listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
      await tick();
      // The user drags the window; Wayland tells the page nothing.
      kwinAt = { x: 700, y: 400 };
      calls.length = 0;
      t.title = 'moved';
      await vi.advanceTimersByTimeAsync(6000);
      const last = puts()[puts().length - 1]!;
      expect((last.window as { layout: { bounds: unknown } }).layout.bounds).toMatchObject({ x: 700, y: 400 });
    } finally {
      setKwinPlaces(false);
    }
  });

  it('before an install over it, a window writes itself to its set only with Auto-update on', async () => {
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
    await tick();
    calls.length = 0;
    t.title = 'changed';
    listeners.get('update-quit')!({ payload: { close: false } });
    await vi.advanceTimersByTimeAsync(0);
    expect(puts()).toEqual([{ name: 'dev', window: expect.objectContaining({ member: 'm1', layout: expect.objectContaining({ tabs: [expect.objectContaining({ title: 'changed' })] }), scrollback: { p1: 'history' } }), left: null }]);
    expect(calls.find((c) => c.cmd === 'update_saved')?.args).toEqual({ windowId: 'w-id' });
  });

  it('before an install over it, a window saved for no next start (termpaper -w) saves and says its id', async () => {
    const quiet = new WindowSession(window() as unknown as TabManager, 'q-id');
    quiet.start({ persist: false });
    const written = () => calls.filter((c) => c.cmd === 'write_config' && c.args.path === 'session/q-id.json');
    await tick();
    expect(written()).toEqual([]);
    calls.length = 0;
    listeners.get('update-quit')!({ payload: { close: false } });
    await vi.advanceTimersByTimeAsync(0);
    expect(written()).toHaveLength(1);
    expect(calls.some((c) => c.cmd === 'write_config' && c.args.path === 'session/q-id.scrollback.json')).toBe(true);
    expect(calls.find((c) => c.cmd === 'update_saved')?.args).toEqual({ windowId: 'q-id' });
  });

  it('before an install over it, a window with no tab (the launch window up) says it has none to bring back', async () => {
    t.tabCount = 0;
    calls.length = 0;
    listeners.get('update-quit')!({ payload: { close: false } });
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.find((c) => c.cmd === 'update_saved')?.args).toEqual({ windowId: null });
  });

  it('before an install over it, a set with Auto-update off stays as saved; the window still saves its own', async () => {
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
    listeners.get('window-set-changed')!({ payload: { name: 'dev', autoUpdate: false } });
    await tick();
    calls.length = 0;
    t.title = 'changed';
    listeners.get('update-quit')!({ payload: { close: false } });
    await vi.advanceTimersByTimeAsync(0);
    expect(puts()).toEqual([]);
    expect(sessionFiles()[sessionFiles().length - 1]).toMatchObject({ set: { name: 'dev', member: 'm1' }, tabs: [{ title: 'changed' }] });
    expect(calls.some((c) => c.cmd === 'update_saved')).toBe(true);
  });

  it('after an install, each window comes back as it was: a set window still in its set, not as the set was saved', async () => {
    const pane = (id: string) => ({ type: 'pane', id, shell: null, startCwd: null, cwd: null, command: null });
    const layout = (id: string, title: string, extra: object = {}) => ({ version: 1, id, bounds: null, activeTab: 0, tabs: [{ shellName: 'cmd', title, focusedPane: null, root: pane('p1') }], ...extra });
    files.clear();
    files.set('session/a.json', JSON.stringify(layout('a', 'as it was', { set: { name: 'dev', member: 'm1' }, savedAt: 5 })));
    files.set('session/b.json', JSON.stringify(layout('b', 'free', { savedAt: 9 })));
    files.set('window-sets/dev.json', JSON.stringify({ version: 1, name: 'dev', autoUpdate: false, windows: [{ member: 'm1', layout: layout('m1', 'as the set has it'), scrollback: {} }] }));
    const back = await WindowSession.asTheyWere(['a', 'gone', 'b']);
    expect(back.map((w) => [w.layout.id, w.layout.tabs[0]!.title, w.set, w.activeAt])).toEqual([
      ['a', 'as it was', { name: 'dev', member: 'm1' }, 5],
      ['b', 'free', null, 9],
    ]);
    // Restore Last State's own: as the set has it.
    const last = await WindowSession.lastState();
    expect(last.windows.find((w) => w.layout.id === 'a')?.layout.tabs[0]!.title).toBe('as the set has it');
  });

  it("another set's update or change is not this window's", async () => {
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
    await tick();
    calls.length = 0;
    listeners.get('window-set-update')!({ payload: { name: 'other' } });
    listeners.get('window-set-changed')!({ payload: { name: 'other', deleted: true } });
    await tick();
    expect(puts()).toEqual([]);
    expect(session.membership).toEqual({ name: 'dev', member: 'm1' });
  });

  it('its set deleted, it is a free window, and its last state says so', async () => {
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
    await tick();
    listeners.get('window-set-changed')!({ payload: { name: 'dev', deleted: true } });
    calls.length = 0;
    await tick();
    expect(session.membership).toBeNull();
    expect('set' in sessionFiles()[0]).toBe(false);
    expect(puts()).toEqual([]);
  });

  it('its set gone from the folder (deleted by hand), it is a free window at its next write', async () => {
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
    await tick();
    setThere = false;
    t.title = 'two';
    await vi.advanceTimersByTimeAsync(6000);
    expect(session.membership).toBeNull();
  });

  it("gives the app's register its set as it joins and leaves, and its tabs as they change", async () => {
    await tick();
    expect(calls.filter((c) => c.cmd === 'window_sets_titles').map((c) => c.args)).toEqual([{ titles: ['one'] }]);
    listeners.get('window-set-join')!({ payload: { name: 'dev', members: { w1: 'm1' } } });
    await tick();
    listeners.get('window-set-changed')!({ payload: { name: 'dev', deleted: true } });
    t.title = 'two';
    await tick();
    expect(calls.filter((c) => c.cmd === 'window_sets_assign').map((c) => c.args)).toEqual([
      { label: 'w1', name: 'dev', member: 'm1' },
      { label: 'w1', name: null, member: null },
    ]);
    expect(calls.filter((c) => c.cmd === 'window_sets_titles').map((c) => c.args)).toEqual([{ titles: ['one'] }, { titles: ['two'] }]);
  });
});
