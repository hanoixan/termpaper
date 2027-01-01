// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const files: Record<string, string> = {};
const invoke = vi.fn(async (cmd: string, args?: { path?: string; dir?: string; name?: string; window?: unknown }) => {
  if (cmd === 'window_is_maximized') return false;
  if (cmd === 'list_config') {
    const dir = `${args!.dir}/`;
    return Object.keys(files).filter((p) => p.startsWith(dir) && p.endsWith('.json')).map((p) => p.slice(dir.length).replace(/\.json$/, ''));
  }
  if (cmd === 'read_config') return files[args!.path!] ?? null;
  if (cmd === 'delete_config') delete files[args!.path!];
  if (cmd === 'window_set_fields') return true;
  if (cmd === 'set_aside_config') {
    // As config.rs's: renamed, out of the folder's listing, never deleted.
    const path = args!.path!;
    if (!(path in files)) return null;
    files[`${path}.unreadable`] = files[path]!;
    delete files[path];
    return `${path}.unreadable`;
  }
  return undefined;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { path?: string }) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), emitTo: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));

const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    label: 'main',
    onCloseRequested: async () => () => {},
    scaleFactor: async () => 1,
    outerPosition: async () => logical(0, 0),
    innerSize: async () => logical(800, 600),
    setSize: async () => {},
    setPosition: async () => {},
    // No maximize, isMaximized or unmaximize: on macOS Tauri's own take the keyboard (window_is_maximized in lib.rs).
  }),
  availableMonitors: async () => [],
  LogicalPosition: class {},
  LogicalSize: class {},
}));
const opened: string[] = [];
/** The labels the windows opened were made with. */
const openedLabels: string[] = [];
/** The windows given a set in the app's register, in order (window_sets_assign). */
const assigned: [string, unknown][] = [];
/** Each set's load as the app was asked to claim it. */
const claims: { name: string; ids: string[]; here: boolean }[] = [];
/** The windows open besides this one (a roll call hears them): label, and membership. */
const others: { label: string; set: { name: string; member: string } | null }[] = [];
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class {
    constructor(label: string, opts: { url: string }) { opened.push(opts.url); openedLabels.push(label); }
    static getByLabel = async () => null;
  },
  getCurrentWebviewWindow: () => ({ label: 'main' }),
  getAllWebviewWindows: async () => [{ label: 'main' }, ...others.map((o) => ({ label: o.label }))],
}));
vi.mock('../src/window-sets', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/window-sets')>();
  return {
    ...real,
    assignSet: async (label: string, set: unknown) => { assigned.push([label, set]); },
    // As window_sets.rs `Members::claim`: the members open are focused, the first other one is here's.
    claimSet: async (name: string, ids: string[], here: boolean) => {
      claims.push({ name, ids, here });
      const claim = { focus: [] as string[], here: null as string | null, open: [] as { member: string; label: string }[] };
      ids.forEach((member, i) => {
        const open = others.find((o) => o.set?.name === name && o.set.member === member);
        if (open) claim.focus.push(open.label);
        else if (here && claim.here === null) claim.here = member;
        else claim.open.push({ member, label: `termpaper-set-x-${i}` });
      });
      return claim;
    },
  };
});

import { WindowSession, correctedPosition, openingPlace, parseKwinAt, restoreSteps } from '../src/window-session';
import type { TabManager } from '../src/tab-manager';
import type { TabLayout } from '../src/layout';
import { log } from '../src/log';

const tab = (paneId: string, extra: Record<string, unknown> = {}) =>
  ({ shellName: 'cmd', focusedPane: null, root: { type: 'pane', id: paneId, shell: 'cmd.exe', startCwd: null, cwd: null, command: null, ...extra } });

/**
 * A saved window, last saved by the run (app start) `runId`; `closedAt`
 * unset for one still open when that run ended (a crash, say).
 */
function save(id: string, activeAt: number, closedAt?: number, runId = 2, extra: Record<string, unknown> = {}): void {
  files[`session/${id}.json`] = JSON.stringify({
    version: 1, id, runId, savedAt: activeAt, ...(closedAt ? { closedAt } : {}), activeTab: 0, bounds: null,
    tabs: [tab(`p-${id}`)], ...extra,
  });
}

/** A window set's file. */
function saveSet(name: string, windows: { member: string; tabs: unknown[]; scrollback?: Record<string, string> }[], autoUpdate = true): void {
  files[`window-sets/${name}.json`] = JSON.stringify({
    version: 1, name, autoUpdate, lastLoaded: 1,
    windows: windows.map((w) => ({ member: w.member, layout: { version: 1, id: w.member, bounds: null, activeTab: 0, tabs: w.tabs }, scrollback: w.scrollback ?? {} })),
  });
}

/** A tab manager whose restore runs `restore`, then has `built` tabs (0: every tab failed to build). */
function tabs(restore: () => Promise<void>, built = 1) {
  const t = {
    tabCount: 0,
    claimParked: async () => null,
    checkpointWindow: async () => true,
    restoreTabs: vi.fn(async (_tabs: TabLayout[], _active: number, _scrollback: Record<string, string>) => { await restore(); t.tabCount = built; }),
    maximizeFocusedPane: false,
    setMaximizeFocusedPaneInEvery: vi.fn((on: boolean) => { t.maximizeFocusedPane = on; }),
    openParked: vi.fn(() => { t.tabCount = built; }),
  };
  return t as unknown as TabManager & {
    restoreTabs: typeof t.restoreTabs; setMaximizeFocusedPaneInEvery: typeof t.setMaximizeFocusedPaneInEvery; claimParked: () => Promise<unknown>;
  };
}

const restoreLast = async (session: WindowSession) => session.restoreLastState((await WindowSession.lastState()).windows);

beforeEach(() => {
  for (const k of Object.keys(files)) delete files[k];
  opened.length = 0;
  openedLabels.length = 0;
  others.length = 0;
  assigned.length = 0;
  claims.length = 0;
});

describe("a torn-off tab's place under KWin", () => {
  it('is read from its kwinAt, two whole numbers, and nothing else', () => {
    expect(parseKwinAt('1460,688')).toEqual({ x: 1460, y: 688 });
    expect(parseKwinAt('-20,5')).toEqual({ x: -20, y: 5 });
    expect(parseKwinAt(null)).toBeNull();
    expect(parseKwinAt('1460')).toBeNull();
    expect(parseKwinAt('1.5,2')).toBeNull();
    expect(parseKwinAt('1,2,3')).toBeNull();
  });
});

describe('restoring the last state', () => {
  beforeEach(() => {
    save('newest', 200);
    save('older', 100);
  });

  it('opens the other saved windows even if this one fails to restore, and keeps its own id', async () => {
    const session = new WindowSession(tabs(async () => { throw new Error('spawn failed'); }), 'fresh-id');
    await expect(restoreLast(session)).rejects.toThrow('spawn failed');
    expect(opened).toEqual(['index.html?restore=older']);
    // Not the saved window's id: what this window saves now must not overwrite it.
    expect(session.id).toBe('fresh-id');
    expect(files['session/newest.json']).toBeDefined();
  });

  it('maximizes a window saved maximized through window_set_maximized, never the window\'s own maximize', async () => {
    const saved = JSON.parse(files['session/newest.json']);
    saved.bounds = { x: 0, y: 0, width: 800, height: 600, maximized: true };
    files['session/newest.json'] = JSON.stringify(saved);
    const session = new WindowSession(tabs(async () => {}), 'fresh-id');
    expect(await restoreLast(session)).toBe(true);
    expect(invoke).toHaveBeenCalledWith('window_set_maximized', { maximized: true });
  });

  it('takes the saved window\'s id once it is restored', async () => {
    let idDuringRestore = '';
    const session: WindowSession = new WindowSession(tabs(async () => { idDuringRestore = session.id; }), 'fresh-id');
    expect(await restoreLast(session)).toBe(true);
    expect(idDuringRestore).toBe('fresh-id');
    expect(session.id).toBe('newest');
    expect(opened).toEqual(['index.html?restore=older']);
  });

  it('a window opened to restore one keeps a fresh id until it has', async () => {
    const failing = new WindowSession(tabs(async () => { throw new Error('spawn failed'); }), 'fresh-id');
    await expect(failing.restoreOwn('older')).rejects.toThrow('spawn failed');
    expect(failing.id).toBe('fresh-id');

    const ok = new WindowSession(tabs(async () => {}), 'fresh-id');
    expect(await ok.restoreOwn('older')).toBe(true);
    expect(ok.id).toBe('older');
  });

  it("a window saved with Maximize Focused Pane on (before it was each tab's) restores each tab with it on", async () => {
    save('newest', 300, undefined, 2, { maximizeFocusedPane: true });
    const t = tabs(async () => {});
    expect(await restoreLast(new WindowSession(t, 'fresh-id'))).toBe(true);
    expect(t.restoreTabs.mock.calls[0]![0].every((tab) => tab.maximizeFocusedPane === true)).toBe(true);
  });

  it('a window saved without it restores its tabs with it off', async () => {
    const t = tabs(async () => {});
    expect(await restoreLast(new WindowSession(t, 'fresh-id'))).toBe(true);
    expect(t.restoreTabs.mock.calls[0]![0].some((tab) => tab.maximizeFocusedPane)).toBe(false);
    expect(t.setMaximizeFocusedPaneInEvery).not.toHaveBeenCalled();
  });

  it("a parked window saved with the window's Maximize Focused Pane on comes back with it on in every tab", async () => {
    save('newest', 300, undefined, 2, { maximizeFocusedPane: true });
    const t = tabs(async () => {});
    t.claimParked = async () => ({ version: 1, tabs: [], activeTab: 0 });
    expect(await restoreLast(new WindowSession(t, 'fresh-id'))).toBe(true);
    expect(t.setMaximizeFocusedPaneInEvery).toHaveBeenCalledWith(true);
  });

  it('with no window saved, restores nothing', async () => {
    for (const k of Object.keys(files)) delete files[k];
    expect(await WindowSession.lastState()).toEqual({ windows: [], drop: [] });
    expect(await new WindowSession(tabs(async () => {}), 'fresh-id').restoreLastState([])).toBe(false);
  });
});

describe('a restore in which no tab could be built', () => {
  beforeEach(() => {
    save('newest', 200);
    save('older', 100);
  });

  it('does not take the saved id, so the new tab opened instead does not save over the layout', async () => {
    const session = new WindowSession(tabs(async () => {}, 0), 'fresh-id');
    expect(await restoreLast(session)).toBe(false);
    expect(session.id).toBe('fresh-id');
    expect(files['session/newest.json']).toBeDefined();
    expect(opened).toEqual(['index.html?restore=older']);
  });

  it('in a window opened to restore one, reports nothing restored', async () => {
    const session = new WindowSession(tabs(async () => {}, 0), 'fresh-id');
    expect(await session.restoreOwn('older')).toBe(false);
    expect(session.id).toBe('fresh-id');
  });
});

describe('which saved windows are the last state', () => {
  /** The last state's windows, once a choice is made in the launch window (the rest discarded then). */
  const ids = async () => {
    const state = await WindowSession.lastState();
    await WindowSession.discardFiles(state.drop);
    return state.windows.map((w) => w.layout.id);
  };

  it('nothing is deleted before a choice is made (the first start after an upgrade too)', async () => {
    save('old', 50, 500_000, 1);
    save('new', 300, 5_000_000, 2);
    const state = await WindowSession.lastState();
    expect(state.windows.map((w) => w.layout.id)).toEqual(['new']);
    expect(Object.keys(files).sort()).toEqual(['session/new.json', 'session/old.json']);
    expect(state.drop).toEqual(expect.arrayContaining(['session/old.json']));
  });

  it("never deletes a file it cannot read (damaged, or a later build's): it is set aside, kept and said", async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    save('new', 300, 5_000_000, 2);
    files['session/bad.json'] = '{"tabs": 7';
    save('later', 200, 5_000_000, 2, { version: 2 });
    files['session/later.scrollback.json'] = '{}';
    const state = await WindowSession.lastState();
    await WindowSession.discardFiles(state.drop);
    expect(state.windows.map((w) => w.layout.id)).toEqual(['new']);
    expect(Object.keys(files).sort()).toEqual([
      'session/bad.json.unreadable', 'session/later.json.unreadable', 'session/later.scrollback.json.unreadable', 'session/new.json',
    ]);
    expect(warn.mock.calls.some((c) => String(c[1]).includes('kept as session/later.json.unreadable'))).toBe(true);
    warn.mockRestore();
  });

  it('keeps a window of a set that cannot be read in its set, as it was saved', async () => {
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    files['window-sets/dev.json'] = JSON.stringify({ version: 2, windows: [] });
    save('s1', 200, 1000, 2, { set: { name: 'dev', member: 'm1' }, tabs: [tab('own')] });
    const [w] = (await WindowSession.lastState()).windows;
    expect(w!.set).toEqual({ name: 'dev', member: 'm1' });
    expect(w!.layout.tabs[0]!.root).toMatchObject({ id: 'own' });
    warn.mockRestore();
  });

  it('with no launch window, the files that are not the last state go at start, and the last state stays', async () => {
    save('old', 50, 500_000, 1);
    save('new', 300, 5_000_000, 2);
    await WindowSession.pruneAtStart();
    expect(Object.keys(files)).toEqual(['session/new.json']);
  });

  it('windows closed together as the app quit all come back, the most recently active first', async () => {
    save('second', 100, 999_000);
    save('last', 200, 1_000_000);
    expect(await ids()).toEqual(['last', 'second']);
  });

  it('a window closed well before the last one is dropped', async () => {
    save('last', 200, 1_000_000);
    save('early', 100, 940_000);
    files['session/early.scrollback.json'] = '{}';
    expect(await ids()).toEqual(['last']);
    expect(files['session/early.json']).toBeUndefined();
    expect(files['session/early.scrollback.json']).toBeUndefined();
    expect(files['session/last.json']).toBeDefined();
  });

  it('after a crash, with no window closed, all come back', async () => {
    save('a', 200);
    save('b', 100);
    expect(await ids()).toEqual(['a', 'b']);
  });

  it('after a crash, a window closed while the app ran on is dropped, and the open ones come back', async () => {
    save('closed-a', 300, 1_000_000);
    save('open-b', 200);
    save('open-c', 100);
    expect(await ids()).toEqual(['open-b', 'open-c']);
    expect(files['session/closed-a.json']).toBeUndefined();
  });

  it('windows of an earlier run (the next one started with a new window or a set) are not, and go', async () => {
    save('old-1', 50, 500_000, 1);
    save('old-2', 40, 100_000, 1);
    save('new', 300, 5_000_000, 2);
    expect(await ids()).toEqual(['new']);
    expect(files['session/old-1.json']).toBeUndefined();
    expect(files['session/old-2.json']).toBeUndefined();
  });
});

describe('a window the app destroyed after its page kept crashing', () => {
  it('left behind unclosed, would make the later quit look like a crash and drop the windows closed at it', async () => {
    save('crashed', 50);
    save('quit-a', 200, 5_000_000);
    save('quit-b', 100, 4_999_000);
    await WindowSession.pruneAtStart();
    expect(files['session/quit-a.json']).toBeUndefined();
  });

  it('with its files dropped (as the app does), the windows closed at the quit come back', async () => {
    save('quit-a', 200, 5_000_000);
    save('quit-b', 100, 4_999_000);
    expect(await restoreLast(new WindowSession(tabs(async () => {}), 'fresh-id'))).toBe(true);
    expect(opened).toEqual(['index.html?restore=quit-b']);
  });
});

describe("a set window's last state", () => {
  it("is its set's layout, with its own history and last commands", async () => {
    saveSet('casement 1', [{ member: 'm1', tabs: [tab('p1', { lastCommand: 'old' }), tab('p2')], scrollback: { p1: 'set history' } }]);
    save('s1', 200, 1000, 2, { set: { name: 'casement 1', member: 'm1' }, tabs: [tab('p1', { lastCommand: 'dir' }), tab('p9')] });
    files['session/s1.scrollback.json'] = JSON.stringify({ p1: 'own history' });
    const t = tabs(async () => {});
    const session = new WindowSession(t, 'fresh-id');
    expect(await session.restoreOwn('s1')).toBe(true);
    const [built, , scrollback] = t.restoreTabs.mock.calls[0]!;
    // The set's two tabs, not the window's own; the pane in both, with its own last command.
    expect(built.map((b) => b.root.type === 'pane' && b.root.id)).toEqual(['p1', 'p2']);
    expect(built[0]!.root).toMatchObject({ lastCommand: 'dir' });
    expect(scrollback).toEqual({ p1: 'own history' });
    expect(session.membership).toEqual({ name: 'casement 1', member: 'm1' });
  });

  it('with its set gone, is its own, as a free window', async () => {
    save('s1', 200, 1000, 2, { set: { name: 'deleted', member: 'm1' }, tabs: [tab('own')] });
    const t = tabs(async () => {});
    const session = new WindowSession(t, 'fresh-id');
    expect(await session.restoreOwn('s1')).toBe(true);
    expect(t.restoreTabs.mock.calls[0]![0].map((b) => b.root.type === 'pane' && b.root.id)).toEqual(['own']);
    expect(session.membership).toBeNull();
  });

  it('comes back once, should two saved windows be the same window of a set', async () => {
    saveSet('s', [{ member: 'm1', tabs: [tab('p1')] }]);
    save('a', 200, undefined, 2, { set: { name: 's', member: 'm1' } });
    save('b', 100, undefined, 2, { set: { name: 's', member: 'm1' } });
    expect((await WindowSession.lastState()).windows.map((w) => w.layout.id)).toEqual(['a']);
  });
});

describe('loading a window set', () => {
  beforeEach(() => {
    saveSet('dev', [
      { member: 'm1', tabs: [tab('p1')], scrollback: { p1: 'history 1' } },
      { member: 'm2', tabs: [tab('p2')] },
      { member: 'm3', tabs: [tab('p3')] },
    ]);
  });

  it('at start builds its first window here and opens the others, stamping it as loaded', async () => {
    const t = tabs(async () => {});
    const session = new WindowSession(t, 'fresh-id');
    expect(await session.loadSet('dev', true)).toBe(true);
    expect(t.restoreTabs.mock.calls[0]![2]).toEqual({ p1: 'history 1' });
    expect(session.membership).toEqual({ name: 'dev', member: 'm1' });
    // Its own session: not the set's window id.
    expect(session.id).toBe('fresh-id');
    expect(opened).toEqual(['index.html?set=dev&member=m2', 'index.html?set=dev&member=m3']);
    expect(invoke).toHaveBeenCalledWith('window_set_fields', { name: 'dev', loaded: true });
  });

  it('again, opens only its windows not open now', async () => {
    others.push({ label: 'w-a', set: { name: 'dev', member: 'm1' } }, { label: 'w-b', set: { name: 'other', member: 'm2' } });
    const t = tabs(async () => {});
    expect(await new WindowSession(t, 'fresh-id').loadSet('dev', false)).toBe(false);
    expect(t.restoreTabs).not.toHaveBeenCalled();
    // m2 of another set is not this set's m2.
    expect(opened).toEqual(['index.html?set=dev&member=m2', 'index.html?set=dev&member=m3']);
  });

  it('asks the app to claim its windows at once, and opens each under the label the app gave it', async () => {
    const t = tabs(async () => {});
    await new WindowSession(t, 'fresh-id').loadSet('dev', true);
    expect(claims).toEqual([{ name: 'dev', ids: ['m1', 'm2', 'm3'], here: true }]);
    expect(opened).toEqual(['index.html?set=dev&member=m2', 'index.html?set=dev&member=m3']);
    expect(openedLabels).toEqual(['termpaper-set-x-1', 'termpaper-set-x-2']);
  });

  it('in a window opened for one of its windows, builds that one', async () => {
    const t = tabs(async () => {});
    const session = new WindowSession(t, 'fresh-id');
    expect(await session.restoreSetWindow('dev', 'm3')).toBe(true);
    expect(t.restoreTabs.mock.calls[0]![0][0]!.root).toMatchObject({ id: 'p3' });
    expect(session.membership).toEqual({ name: 'dev', member: 'm3' });
    expect(await new WindowSession(tabs(async () => {}), 'x').restoreSetWindow('dev', 'gone')).toBe(false);
  });
});

describe("putting a restored window back at its place", () => {
  const b = { x: 120, y: 90, width: 820, height: 520, maximized: false };

  it('sets its size and place where the window can take them, and maximizes it last', () => {
    expect(restoreSteps(b, false, true)).toEqual(['size', 'position']);
    expect(restoreSteps({ ...b, maximized: true }, false, true)).toEqual(['size', 'position', 'maximize']);
    // Off every screen: neither, as before.
    expect(restoreSteps(b, false, false)).toEqual([]);
  });

  it('under KWin (KDE on Wayland) never sets a place of its own: KWin is asked, and is the last word', () => {
    // KWin's script sets the size with the place: no size of the window's own beside it.
    expect(restoreSteps(b, true, true)).toEqual(['kwin']);
    for (const placed of [true, false]) {
      for (const onScreen of [true, false]) {
        const bounds = placed ? b : { ...b, x: 0, y: 0, placed: false as const };
        expect(restoreSteps(bounds, true, onScreen)).not.toContain('position');
      }
    }
  });

  it('asks nobody to put a window at a place never known (Wayland read 0, 0): its size only', () => {
    expect(restoreSteps({ ...b, x: 0, y: 0, placed: false }, true, true)).toEqual(['size']);
    expect(restoreSteps({ ...b, x: 0, y: 0, placed: false }, false, true)).toEqual(['size']);
  });
});

describe('a window put somewhere other than asked', () => {
  it("is asked again, offset the other way, once (WSLg's window manager counts its frame's 32 px shadow)", () => {
    expect(correctedPosition({ x: 88, y: 58 }, { x: 56, y: 26 })).toEqual({ x: 120, y: 90 });
    expect(correctedPosition({ x: 88, y: 58 }, { x: 88.4, y: 57.6 })).toBeNull();
  });

  it('is left where the window manager put it when that is further off than a frame (kept on screen)', () => {
    // Saved past the bottom edge, moved up 300 px by the window manager: asking 300 px further down would
    // land it further off.
    expect(correctedPosition({ x: 100, y: 900 }, { x: 100, y: 600 })).toBeNull();
    expect(correctedPosition({ x: 2000, y: 90 }, { x: 1500, y: 90 })).toBeNull();
  });
});

describe('a window made for a saved one', () => {
  const b = { x: 2400, y: 90, width: 820, height: 520, maximized: false };

  it('is made at its saved place when that is on a screen and the window can take it', () => {
    expect(openingPlace(b, false, true)).toEqual({ x: 2400, y: 90 });
  });

  it('is placed by the system when its saved place is off every screen, under KWin, or never known', () => {
    expect(openingPlace(b, false, false)).toEqual({});
    expect(openingPlace(b, true, true)).toEqual({});
    expect(openingPlace({ ...b, placed: false }, false, true)).toEqual({});
    expect(openingPlace(null, false, true)).toEqual({});
  });
});
