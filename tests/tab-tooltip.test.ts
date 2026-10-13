import { describe, it, expect, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(), listen: vi.fn() }));
vi.mock('@tauri-apps/api/window', () => ({ getCurrentWindow: vi.fn() }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn() }));

import { tabTooltipRows } from '../src/tab-manager';

describe('tabTooltipRows', () => {
  it('lists shell, path and both titles in full', () => {
    expect(tabTooltipRows({
      shell: 'Bash',
      cwd: '/home/sean/projects/a-very-long-directory-name',
      tabTitle: 'vim notes.md',
      windowTitle: 'sean@host: ~/projects',
    })).toEqual([
      ['Shell', 'Bash'],
      ['Path', '/home/sean/projects/a-very-long-directory-name'],
      ['Tab title', 'vim notes.md'],
      ['Window title', 'sean@host: ~/projects'],
    ]);
  });

  it('leaves out an unknown path and a window title equal to the tab title', () => {
    expect(tabTooltipRows({ shell: 'Windows PowerShell', cwd: null, tabTitle: 'build', windowTitle: 'build' }))
      .toEqual([['Shell', 'Windows PowerShell'], ['Tab title', 'build']]);
  });

  it('shows only the shell when nothing else is known', () => {
    expect(tabTooltipRows({ shell: 'cmd.exe', cwd: null, tabTitle: null, windowTitle: null }))
      .toEqual([['Shell', 'cmd.exe']]);
  });
});
