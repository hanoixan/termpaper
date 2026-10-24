// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const files: Record<string, string> = {};
const invoke = vi.fn(async (cmd: string, args?: { path?: string; dir?: string }) => {
  if (cmd === 'window_is_maximized') return false;
  if (cmd === 'list_config') return Object.keys(files).map((p) => p.replace(/^session\//, '').replace(/\.json$/, ''));
  if (cmd === 'read_config') return files[args!.path!] ?? null;
  if (cmd === 'delete_config') delete files[args!.path!];
  return undefined;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { path?: string }) => invoke(cmd, args) }));

const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: async () => () => {},
    scaleFactor: async () => 1,
    outerPosition: async () => logical(0, 0),
    outerSize: async () => logical(800, 600),
    setSize: async () => {},
    setPosition: async () => {},
    // No maximize, isMaximized or unmaximize: on macOS Tauri's own take the keyboard (window_is_maximized in lib.rs).
  }),
  availableMonitors: async () => [],
  LogicalPosition: class {},
  LogicalSize: class {},
}));
const opened: string[] = [];
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  WebviewWindow: class { constructor(_label: string, opts: { url: string }) { opened.push(opts.url); } },
}));
vi.mock('../src/restore-dialog', () => ({
  chooseStart: async () => 'restore',
  chooseWindowsToRestore: async (saved: { layout: { id: string } }[]) => new Set(saved.map((s) => s.layout.id)),
}));

import { WindowSession } from '../src/window-session';
import type { TabManager } from '../src/tab-manager';

/**
 * A saved window, last saved by the run (app start) `runId`; `closedAt`
 * unset for one still open when that run ended (a crash, say).
 */
function save(id: string, activeAt: number, closedAt?: number, runId = 2): void {
  files[`session/${id}.json`] = JSON.stringify({
    version: 1, id, runId, savedAt: activeAt, ...(closedAt ? { closedAt } : {}), activeTab: 0, bounds: null,
    tabs: [{ shellName: 'cmd', focusedPane: null, root: { type: 'pane', id: `p-${id}`, shell: 'cmd.exe', startCwd: null, cwd: null, command: null } }],
  });
}

/** A tab manager whose restore runs `restore`, then has `built` tabs (0: every tab failed to build). */
function tabs(restore: () => Promise<void>, built = 1) {
  const t = { tabCount: 0, restoreTabs: vi.fn(async () => { await restore(); t.tabCount = built; }) };
  return t as unknown as TabManager;
}

describe('restoring saved windows', () => {
  beforeEach(() => {
    for (const k of Object.keys(files)) delete files[k];
    opened.length = 0;
    save('newest', 200);
    save('older', 100);
  });

  it('opens the other saved windows even if this one fails to restore, and keeps its own id', async () => {
    const session = new WindowSession(tabs(async () => { throw new Error('spawn failed'); }), 'fresh-id');
    await expect(session.restoreAll()).rejects.toThrow('spawn failed');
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
    expect(await session.restoreAll()).toBe('restored');
    expect(invoke).toHaveBeenCalledWith('window_set_maximized', { maximized: true });
  });

  it('takes the saved window\'s id once it is restored', async () => {
    let idDuringRestore = '';
    const session: WindowSession = new WindowSession(tabs(async () => { idDuringRestore = session.id; }), 'fresh-id');
    expect(await session.restoreAll()).toBe('restored');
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
});

describe('a restore in which no tab could be built', () => {
  beforeEach(() => {
    for (const k of Object.keys(files)) delete files[k];
    opened.length = 0;
    save('newest', 200);
    save('older', 100);
  });

  it('does not take the saved id, so the new tab opened instead does not save over the layout', async () => {
    const session = new WindowSession(tabs(async () => {}, 0), 'fresh-id');
    expect(await session.restoreAll()).toBe('fresh');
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


describe('which saved windows come back', () => {
  beforeEach(() => {
    for (const k of Object.keys(files)) delete files[k];
    opened.length = 0;
  });

  const restore = () => new WindowSession(tabs(async () => {}), 'fresh-id').restoreAll();
  const others = () => [...opened].sort();

  it('windows closed together as the app quit all come back', async () => {
    save('last', 200, 1_000_000);
    save('second', 100, 999_000);
    expect(await restore()).toBe('restored');
    expect(others()).toEqual(['index.html?restore=second']);
  });

  it('a window closed well before the last one is dropped', async () => {
    save('last', 200, 1_000_000);
    save('early', 100, 940_000);
    files['session/early.scrollback.json'] = '{}';
    expect(await restore()).toBe('restored');
    expect(opened).toEqual([]);
    expect(files['session/early.json']).toBeUndefined();
    expect(files['session/early.scrollback.json']).toBeUndefined();
    expect(files['session/last.json']).toBeDefined();
  });

  it('after a crash, with no window closed, all come back', async () => {
    save('a', 200);
    save('b', 100);
    expect(await restore()).toBe('restored');
    expect(others()).toEqual(['index.html?restore=b']);
  });

  it('after a crash, a window closed while the app ran on is dropped, and the open ones come back', async () => {
    save('closed-a', 300, 1_000_000);
    save('open-b', 200);
    save('open-c', 100);
    expect(await restore()).toBe('restored');
    expect(files['session/closed-a.json']).toBeUndefined();
    expect(others()).toEqual(['index.html?restore=open-c']);
  });

  it('windows an earlier run kept ("New" at the start dialog) come back untouched', async () => {
    // Run 1 quit; at run 2's start the user chose "New" (without clearing), and run 2 quit later.
    save('old-1', 50, 500_000, 1);
    save('old-2', 40, 100_000, 1);
    save('new', 300, 5_000_000, 2);
    expect(await restore()).toBe('restored');
    expect(others()).toEqual(['index.html?restore=old-1', 'index.html?restore=old-2']);
  });

  it('a layout kept when none of its tabs could be built survives the next run\'s closes', async () => {
    save('kept', 50, 1_000, 1);
    save('closed-early', 100, 4_000_000, 2);
    save('closed-last', 200, 5_000_000, 2);
    expect(await restore()).toBe('restored');
    expect(files['session/kept.json']).toBeDefined();
    expect(files['session/closed-early.json']).toBeUndefined();
    expect(others()).toEqual(['index.html?restore=kept']);
  });
});

describe('a window the app destroyed after its page kept crashing', () => {
  beforeEach(() => {
    for (const k of Object.keys(files)) delete files[k];
    opened.length = 0;
  });

  const restore = () => new WindowSession(tabs(async () => {}), 'fresh-id').restoreAll();

  it('left behind unclosed, would make the later quit look like a crash and drop the windows closed at it', async () => {
    save('crashed', 50);
    save('quit-a', 200, 5_000_000);
    save('quit-b', 100, 4_999_000);
    await restore();
    expect(files['session/quit-a.json']).toBeUndefined();
  });

  it('with its files dropped (as the app does), the windows closed at the quit come back', async () => {
    save('quit-a', 200, 5_000_000);
    save('quit-b', 100, 4_999_000);
    expect(await restore()).toBe('restored');
    expect(opened).toEqual(['index.html?restore=quit-b']);
  });
});
