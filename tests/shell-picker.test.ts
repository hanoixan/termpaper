import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));

import { pickShell, pickerEntries, ShellInfo } from '../src/shell-picker';

const SHELLS: ShellInfo[] = [
  { name: 'Windows PowerShell', path: 'powershell.exe' },
  { name: 'Command Prompt', path: 'cmd.exe' },
  { name: 'Bash', path: 'bash.exe' },
];

function key(el: Element, k: string) {
  el.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
}

function focusedLabel(host: HTMLElement): string | undefined {
  return host.querySelector('.dropdown-item-focused')?.textContent ?? undefined;
}

describe('pickerEntries', () => {
  it('preselects the current shell, ignoring case', () => {
    expect(pickerEntries(SHELLS, 'CMD.exe').selected).toBe(1);
  });

  it('preselects the default (first) shell when the current one is unknown', () => {
    expect(pickerEntries(SHELLS, null)).toEqual({ entries: SHELLS, selected: 0 });
  });

  it('adds an unlisted current shell at the top', () => {
    const { entries, selected } = pickerEntries(SHELLS, 'C:\\tools\\nu.exe');
    expect(entries[0]).toEqual({ name: 'nu.exe', path: 'C:\\tools\\nu.exe' });
    expect(entries).toHaveLength(4);
    expect(selected).toBe(0);
  });
});

describe('pickShell', () => {
  let host: HTMLElement;
  beforeEach(() => {
    document.body.innerHTML = '';
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  it('Enter accepts the current shell', async () => {
    const result = pickShell(host, SHELLS, 'bash.exe', 'New pane');
    const picker = host.querySelector('.shell-picker')!;
    expect(focusedLabel(host)).toBe('Bash');
    key(picker, 'Enter');
    expect(await result).toEqual(SHELLS[2]);
    expect(host.querySelector('.shell-picker')).toBeNull();
  });

  it('arrow keys move the selection and wrap', async () => {
    const result = pickShell(host, SHELLS, 'bash.exe', 'New pane');
    const picker = host.querySelector('.shell-picker')!;
    key(picker, 'ArrowDown');
    expect(focusedLabel(host)).toBe('Windows PowerShell');
    key(picker, 'ArrowUp');
    key(picker, 'ArrowUp');
    expect(focusedLabel(host)).toBe('Command Prompt');
    key(picker, 'Enter');
    expect(await result).toEqual(SHELLS[1]);
  });

  it('Escape cancels', async () => {
    const result = pickShell(host, SHELLS, null, 'New pane');
    key(host.querySelector('.shell-picker')!, 'Escape');
    expect(await result).toBeNull();
    expect(host.querySelector('.shell-picker')).toBeNull();
  });

  it('a click outside cancels', async () => {
    const result = pickShell(host, SHELLS, null, 'New pane');
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    expect(await result).toBeNull();
  });

  it('clicking an entry picks it', async () => {
    const result = pickShell(host, SHELLS, null, 'New pane');
    const items = host.querySelectorAll<HTMLButtonElement>('.dropdown-item');
    items[2].dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    items[2].click();
    expect(await result).toEqual(SHELLS[2]);
  });

  it('keys do not reach the terminal underneath', () => {
    const outer = vi.fn();
    host.addEventListener('keydown', outer);
    void pickShell(host, SHELLS, null, 'New pane');
    key(host.querySelector('.shell-picker')!, 'a');
    expect(outer).not.toHaveBeenCalled();
  });
});
