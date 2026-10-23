// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { collapseAllowed, shellKind } from '../../src/collapse';

describe('shellKind', () => {
  it('is posix off Windows, whatever the shell', () => {
    expect(shellKind('/bin/zsh', false)).toBe('posix');
    expect(shellKind(null, false)).toBe('posix');
  });

  it('tells where a Windows shell\'s line editor runs', () => {
    expect(shellKind('C:\\Windows\\System32\\wsl.exe', true)).toBe('wsl');
    expect(shellKind('wsl.exe', true)).toBe('wsl');
    expect(shellKind('C:\\Windows\\System32\\bash.exe', true)).toBe('wsl');
    expect(shellKind('c:/windows/system32/BASH.EXE', true)).toBe('wsl');
    expect(shellKind('C:\\Windows\\System32\\OpenSSH\\ssh.exe', true)).toBe('ssh');
    expect(shellKind('pwsh.exe', true)).toBe('powershell');
    expect(shellKind('C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', true)).toBe('powershell');
    expect(shellKind(null, true)).toBe('powershell'); // the backend's default: pwsh, powershell or cmd
    expect(shellKind('cmd.exe', true)).toBe('cmd');
    // list_shells (src-tauri/src/shell.rs) offers the bare name, unresolved: taken for Git Bash, the safe side.
    expect(shellKind('bash.exe', true)).toBe('git-bash');
    expect(shellKind('C:\\Program Files\\Git\\bin\\bash.exe', true)).toBe('git-bash');
    expect(shellKind('C:\\Program Files\\Git\\usr\\bin\\bash.exe', true)).toBe('git-bash');
    expect(shellKind('C:\\tools\\nu.exe', true)).toBe('other-windows');
  });
});

// ConPTY spike (reference/designs/page-lifetime-spikes.md): collapse only beyond ConPTY.
describe('collapseAllowed (spec 3.4)', () => {
  it('collapses where the line editor runs beyond ConPTY, or there is no ConPTY', () => {
    for (const kind of ['posix', 'wsl', 'ssh'] as const) expect([kind, collapseAllowed(kind)]).toEqual([kind, true]);
  });

  it('does not collapse where the line editor runs directly on ConPTY', () => {
    for (const kind of ['powershell', 'cmd', 'git-bash', 'other-windows'] as const) {
      expect([kind, collapseAllowed(kind)]).toEqual([kind, false]);
    }
  });
});
