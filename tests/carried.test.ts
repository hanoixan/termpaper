import { describe, it, expect, vi, beforeEach } from 'vitest';

const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => {
  if (cmd === 'adopt_session') throw 'Session not found: s1';
  return null;
});
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: () => ({ label: 'w2' }) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { sweepCarried, takeCarriedContent } from '../src/carried';
import { TabManager } from '../src/tab-manager';

const content = JSON.stringify([{ rows: 2, still: '' }]);

describe('content carried with a torn-off tab', () => {
  beforeEach(() => localStorage.clear());

  it('is taken once', () => {
    localStorage.setItem('iframe-state-s1', content);
    expect(takeCarriedContent(localStorage, 's1')).toEqual([{ rows: 2, still: '' }]);
    expect(localStorage.getItem('iframe-state-s1')).toBeNull();
    expect(takeCarriedContent(localStorage, 's1')).toBeNull();
  });

  it('that cannot be read is dropped', () => {
    localStorage.setItem('iframe-state-s1', '{not json');
    expect(takeCarriedContent(localStorage, 's1')).toBeNull();
    expect(localStorage.getItem('iframe-state-s1')).toBeNull();
  });

  it('is swept at start when its session no longer exists', () => {
    localStorage.setItem('iframe-state-gone', content);
    localStorage.setItem('pane-consent-gone', 'y');
    localStorage.setItem('iframe-state-live', content);
    localStorage.setItem('pane-consent-live', 'n');
    localStorage.setItem('other-setting', 'kept');
    sweepCarried(localStorage, new Set(['live']));
    expect(localStorage.getItem('iframe-state-gone')).toBeNull();
    expect(localStorage.getItem('pane-consent-gone')).toBeNull();
    expect(localStorage.getItem('iframe-state-live')).toBe(content);
    expect(localStorage.getItem('pane-consent-live')).toBe('n');
    expect(localStorage.getItem('other-setting')).toBe('kept');
  });

  it('does not stay behind when the adopt fails', async () => {
    document.body.innerHTML = '<div id="root"></div><div id="tabs"></div>';
    const tabs = new TabManager(document.getElementById('root')!, document.getElementById('tabs')!);
    localStorage.setItem('iframe-state-s1', content);
    localStorage.setItem('pane-consent-s1', 'y');
    await expect(tabs.adoptSession('s1', 'cmd')).rejects.toBe('Session not found: s1');
    expect(localStorage.getItem('iframe-state-s1')).toBeNull();
    expect(localStorage.getItem('pane-consent-s1')).toBeNull();
    expect(tabs.tabCount).toBe(0);
  });
});
