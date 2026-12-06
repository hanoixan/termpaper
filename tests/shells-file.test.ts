/** The shells from the shells files (reference/designs/shell-config.md) in the menus, the pickers and Settings. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import {
  GENERIC_SHELL_ICON, pickShell, shellIcon, shellIconUrl, defaultShellOf, findShell, listShells, onShellsChanged, pickerEntries, shellCommandOf, shellsChanged, shellsFileStatus, type ShellInfo,
} from '../src/shell-picker';
import { newDropdownItems, renderShellItems, SHELLS_NOTICE } from '../src/new-dropdown-menu';
import { shellKind } from '../src/collapse';
import { log } from '../src/log';

/** The shipped Windows shells with a user file over them: cmd given arguments, pwsh hidden, Ubuntu added. */
const MERGED: ShellInfo[] = [
  { id: 'windows-powershell', name: 'Windows PowerShell', path: 'powershell.exe', command: 'powershell.exe' },
  { id: 'cmd', name: 'cmd', path: 'cmd.exe#cmd', command: 'cmd.exe' },
  { id: 'bash', name: 'Bash', path: 'C:\\Windows\\System32\\bash.exe', command: 'C:\\Windows\\System32\\bash.exe' },
  { id: 'wsl-ubuntu', name: 'Ubuntu', path: 'wsl.exe#wsl-ubuntu', command: 'wsl.exe' },
];

describe('shell references', () => {
  it("are a plain command, or a shells file's command#id", () => {
    expect(shellCommandOf('cmd.exe')).toBe('cmd.exe');
    expect(shellCommandOf('wsl.exe#wsl-ubuntu')).toBe('wsl.exe');
    expect(shellCommandOf('/opt/c# tools/sh')).toBe('/opt/c# tools/sh');
  });

  it('find their shell by reference, and a plain path stored before by its program', () => {
    expect(findShell(MERGED, 'WSL.EXE#wsl-ubuntu')?.name).toBe('Ubuntu');
    // A pane or a Default shell saved with plain cmd.exe, before cmd was changed in a shells file.
    expect(findShell(MERGED, 'cmd.exe')?.name).toBe('cmd');
    expect(findShell(MERGED, 'cmd.exe#gone')).toBeUndefined();
    expect(findShell(MERGED, 'pwsh.exe')).toBeUndefined();
  });

  it('pick the Default shell and the picker entry by them', () => {
    expect(defaultShellOf(MERGED, 'cmd.exe')?.name).toBe('cmd');
    expect(defaultShellOf(MERGED, 'wsl.exe#wsl-ubuntu')?.name).toBe('Ubuntu');
    expect(defaultShellOf(MERGED, 'pwsh.exe')?.name).toBe('Windows PowerShell');
    expect(pickerEntries(MERGED, 'cmd.exe')).toEqual({ entries: MERGED, selected: 1 });
    // A shell no longer listed stays, at the top, by its program's name.
    const gone = pickerEntries(MERGED, 'C:\\tools\\nu.exe#nu');
    expect(gone.entries[0]).toEqual({ name: 'nu.exe', path: 'C:\\tools\\nu.exe#nu' });
  });

  it("collapse by their program's kind", () => {
    expect(shellKind('wsl.exe#wsl-ubuntu', true)).toBe('wsl');
    expect(shellKind('cmd.exe#cmd', true)).toBe('cmd');
  });
});

describe('the shells list', () => {
  beforeEach(() => invoke.mockReset());

  it('is asked once, and again after the shells files change, telling the listeners', async () => {
    invoke.mockResolvedValue(MERGED);
    shellsChanged();
    expect(await listShells()).toEqual(MERGED);
    await listShells();
    expect(invoke.mock.calls.filter(([c]) => c === 'list_shells')).toHaveLength(1);
    const told = vi.fn();
    const stop = onShellsChanged(told);
    shellsChanged();
    expect(told).toHaveBeenCalledTimes(1);
    await listShells();
    expect(invoke.mock.calls.filter(([c]) => c === 'list_shells')).toHaveLength(2);
    stop();
    shellsChanged();
    expect(told).toHaveBeenCalledTimes(1);
  });

  it("gives the shells files' state, or null when it cannot be asked", async () => {
    const status = { userFile: 'C:\\cfg\\shells.json', userFileExists: true, shippedFile: null, problems: ['x'] };
    invoke.mockResolvedValueOnce(status);
    expect(await shellsFileStatus()).toEqual(status);
    invoke.mockResolvedValueOnce(null);
    expect(await shellsFileStatus()).toBeNull();
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    invoke.mockRejectedValueOnce(new Error('gone'));
    expect(await shellsFileStatus()).toBeNull();
    expect(warn).toHaveBeenCalledWith('shell', "Could not read the shells files' state:", expect.any(Error));
    warn.mockRestore();
  });
});

describe('+ and [+] with the merged shells', () => {
  it('list every shell, and the notice while the shells files have problems', () => {
    const names = MERGED.map((s) => s.name);
    expect(newDropdownItems('tab', names, [], []).map((i) => i.label)).toEqual(['Windows PowerShell', 'cmd', 'Bash', 'Ubuntu']);
    const noticed = newDropdownItems('tab', names, [], [], true);
    expect(noticed[4]).toEqual({ label: SHELLS_NOTICE, enabled: false });
    expect(noticed.slice(0, 4).map((i) => i.id)).toEqual(['shell:Windows PowerShell', 'shell:cmd', 'shell:Bash', 'shell:Ubuntu']);
  });

  it('as HTML: the shells at the top, made afresh, before the saved items', () => {
    const dropdown = document.createElement('div');
    const template = document.createElement('div');
    template.className = 'dropdown-section saved-template';
    dropdown.appendChild(template);
    const chosen: string[] = [];
    renderShellItems(dropdown, MERGED.slice(0, 2), [], (s) => chosen.push(s.path));
    renderShellItems(dropdown, MERGED, ['shells.json: not valid JSON'], (s) => chosen.push(s.path));
    const texts = [...dropdown.children].map((el) => el.textContent);
    expect(texts).toEqual(['Windows PowerShell', 'cmd', 'Bash', 'Ubuntu', SHELLS_NOTICE, '']);
    expect(dropdown.querySelector<HTMLElement>('.shells-notice')!.title).toBe('shells.json: not valid JSON');
    (dropdown.children[3] as HTMLElement).click();
    expect(chosen).toEqual(['wsl.exe#wsl-ubuntu']);
    renderShellItems(dropdown, MERGED, [], () => {});
    expect(dropdown.querySelector('.shells-notice')).toBeNull();
  });
});

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const SVG = 'data:image/svg+xml;base64,PHN2Zy8+';

describe('shell icons', () => {
  it("are the shell's own data: URL, else the generic icon", () => {
    expect(shellIconUrl({ name: 'a', path: 'a', iconUrl: PNG })).toBe(PNG);
    expect(shellIconUrl({ name: 'a', path: 'a', iconUrl: SVG })).toBe(SVG);
    expect(shellIconUrl({ name: 'a', path: 'a' })).toBe(GENERIC_SHELL_ICON);
    expect(shellIconUrl({ name: 'a', path: 'a', iconUrl: null })).toBe(GENERIC_SHELL_ICON);
    expect(shellIconUrl(null)).toBe(GENERIC_SHELL_ICON);
    // Never a path or another kind of address: only what the app read and checked.
    for (const other of ['file:///C:/x.svg', 'C:\\x.svg', 'https://example.com/x.png', 'data:text/html,<b>x</b>', 'javascript:alert(1)']) {
      expect(shellIconUrl({ name: 'a', path: 'a', iconUrl: other })).toBe(GENERIC_SHELL_ICON);
    }
    expect(GENERIC_SHELL_ICON.startsWith('data:image/svg+xml;charset=utf-8,%3Csvg')).toBe(true);
  });

  it('fall back to the generic icon when the image does not load', () => {
    const img = shellIcon({ name: 'a', path: 'a', iconUrl: PNG });
    expect(img.alt).toBe('');
    expect(img.className).toBe('shell-icon');
    img.dispatchEvent(new Event('error'));
    expect(img.src).toBe(GENERIC_SHELL_ICON);
  });

  it('show before each shell in + and [+], and in the shell picker', async () => {
    const dropdown = document.createElement('div');
    const shells = [{ ...MERGED[0]!, iconUrl: PNG }, MERGED[3]!];
    renderShellItems(dropdown, shells, [], () => {});
    const items = [...dropdown.querySelectorAll('.shell-item')];
    expect(items.map((i) => [i.querySelector('img.shell-icon')?.getAttribute('src'), i.textContent])).toEqual([
      [PNG, 'Windows PowerShell'], [GENERIC_SHELL_ICON, 'Ubuntu'],
    ]);
    const host = document.createElement('div');
    document.body.appendChild(host);
    const picked = pickShell(host, shells, null, 'Shell');
    const rows = [...host.querySelectorAll('.dropdown-item')];
    expect(rows.map((r) => r.querySelector('img')?.getAttribute('src'))).toEqual([PNG, GENERIC_SHELL_ICON]);
    expect(rows.map((r) => r.textContent)).toEqual(['Windows PowerShell', 'Ubuntu']);
    host.querySelector<HTMLElement>('.shell-picker')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await picked).toBeNull();
    host.remove();
  });
});

describe('the shipped shells files', () => {
  it("are installed with each platform's packages as shells/shells.json", () => {
    for (const platform of ['windows', 'linux', 'macos']) {
      const conf = JSON.parse(readFileSync(join(__dirname, '..', 'src-tauri', `tauri.${platform}.conf.json`), 'utf8'));
      expect(conf.bundle.resources[`shells/${platform}.json`]).toBe('shells/shells.json');
      expect(existsSync(join(__dirname, '..', 'src-tauri', 'shells', `${platform}.json`))).toBe(true);
      expect(conf.bundle.resources['shells/icons/*.svg']).toBe('shells/icons/');
    }
  });

  it('name an icon of their own for every shell, shipped beside them', () => {
    for (const platform of ['windows', 'linux', 'macos']) {
      const file = JSON.parse(readFileSync(join(__dirname, '..', 'src-tauri', 'shells', `${platform}.json`), 'utf8'));
      for (const shell of file.shells) {
        expect(shell.icon, `${platform}: ${shell.id}`).toMatch(/^icons\/[a-z-]+\.svg$/);
        const svg = readFileSync(join(__dirname, '..', 'src-tauri', 'shells', shell.icon), 'utf8');
        expect(svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"')).toBe(true);
        // A picture only: nothing that runs, nothing fetched.
        expect(svg).not.toMatch(/<script|href=|url\(|on[a-z]+=/i);
      }
    }
  });
});
