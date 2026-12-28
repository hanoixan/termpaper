// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';

const calls: [string, unknown][] = [];
vi.mock('../src/invoke', () => ({
  invoke: (cmd: string, args: unknown) => {
    calls.push([cmd, args]);
    if (cmd === 'list_shells') {
      return Promise.resolve([
        { id: 'pwsh', name: 'PowerShell', path: 'pwsh.exe' },
        { id: 'ssh-web', name: 'web', path: 'ssh#ssh-web', group: 'SSH', sshHost: 'web', sshMarks: null, sshTmux: false },
        { id: 'ssh-db', name: 'db', path: 'ssh#ssh-db', group: 'SSH', sshHost: 'db', sshMarks: true, sshTmux: false },
      ]);
    }
    return Promise.resolve(null);
  },
}));

import { freezeExperimental, resetExperimentalForTests } from '../src/experimental';
import { shellsChanged } from '../src/shell-picker';
import { sshPaneExited, sshPaneStarted, sshShellOf } from '../src/ssh/ssh-pane';

const flush = () => new Promise((r) => setTimeout(r, 0));

function pane(shellPath: string) {
  document.body.innerHTML = '<div class="c"><div class="pane-header"></div></div>';
  return { container: document.querySelector<HTMLElement>('.c')!, shellPath };
}

describe('SSH hosts in a pane', () => {
  beforeEach(() => {
    calls.length = 0;
    resetExperimentalForTests();
    freezeExperimental({ sshHosts: true });
    shellsChanged();
  });

  it('knows a pane\'s host only while the flag is on', async () => {
    expect((await sshShellOf('ssh#ssh-web'))?.sshHost).toBe('web');
    expect(await sshShellOf('pwsh.exe')).toBeNull();
    resetExperimentalForTests();
    freezeExperimental({ sshHosts: false });
    expect(await sshShellOf('ssh#ssh-web')).toBeNull();
  });

  it('asks once about prompt marks, and keeps the answer', async () => {
    const asked = pane('ssh#ssh-web');
    sshPaneStarted(asked);
    await flush();
    const bar = asked.container.querySelector('.ssh-marks-bar')!;
    expect(bar.textContent).toContain('on web?');
    [...bar.querySelectorAll('button')].find((b) => b.textContent === 'Yes')!.click();
    await flush();
    expect(calls).toContainEqual(['set_ssh_host_option', { id: 'ssh-web', key: 'sshMarks', value: true }]);
    expect(asked.container.querySelector('.ssh-marks-bar')).toBeNull();

    const known = pane('ssh#ssh-db');
    sshPaneStarted(known);
    await flush();
    expect(known.container.querySelector('.ssh-marks-bar')).toBeNull();
  });

  it('offers Reconnect when ssh exits with 255, and only then', async () => {
    const p = pane('ssh#ssh-db');
    const reconnect = vi.fn();
    sshPaneExited(p, 1, reconnect);
    await flush();
    expect(p.container.querySelector('.ssh-reconnect-bar')).toBeNull();
    sshPaneExited(p, 255, reconnect);
    await flush();
    const button = p.container.querySelector<HTMLButtonElement>('.ssh-reconnect-bar button')!;
    expect(button.textContent).toBe('Reconnect');
    button.click();
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(p.container.querySelector('.ssh-reconnect-bar')).toBeNull();

    // Windows' ssh exits with -1 when the link drops, read as a u32 (portable-pty).
    for (const code of [4294967295, -1]) {
      const w = pane('ssh#ssh-db');
      sshPaneExited(w, code, reconnect);
      await flush();
      expect(w.container.querySelector('.ssh-reconnect-bar')).not.toBeNull();
    }

    const local = pane('pwsh.exe');
    sshPaneExited(local, 255, reconnect);
    await flush();
    expect(local.container.querySelector('.ssh-reconnect-bar')).toBeNull();
  });
});
