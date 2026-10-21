import { describe, it, expect, vi, beforeEach } from 'vitest';

const files: Record<string, string> = {};
const invoke = vi.fn(async (cmd: string, args?: { path?: string; dir?: string }) => {
  if (cmd === 'list_config') return Object.keys(files).map((p) => p.replace(/^session\//, '').replace(/\.json$/, ''));
  if (cmd === 'read_config') return files[args!.path!] ?? null;
  return undefined;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: { path?: string }) => invoke(cmd, args) }));

const logical = (a: number, b: number) => ({ toLogical: () => ({ x: a, y: b, width: a, height: b }) });
vi.mock('@tauri-apps/api/window', () => ({
  getCurrentWindow: () => ({
    onCloseRequested: () => {},
    scaleFactor: async () => 1,
    outerPosition: async () => logical(0, 0),
    outerSize: async () => logical(800, 600),
    isMaximized: async () => false,
    setSize: async () => {},
    setPosition: async () => {},
    maximize: async () => {},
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

function save(id: string, activeAt: number): void {
  files[`session/${id}.json`] = JSON.stringify({
    version: 1, id, savedAt: activeAt, activeTab: 0, bounds: null,
    tabs: [{ shellName: 'cmd', focusedPane: null, root: { type: 'pane', id: `p-${id}`, shell: 'cmd.exe', startCwd: null, cwd: null, command: null } }],
  });
}

function tabs(restore: () => Promise<void>) {
  return { restoreTabs: vi.fn(restore), tabCount: 0 } as unknown as TabManager;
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
