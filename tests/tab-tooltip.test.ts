// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { folderName, shellTitle, tabLabel, tabTooltipRows } from '../src/titles';

const CMD_DEFAULT = 'C:\\Windows\\system32\\cmd.exe';

describe('shellTitle', () => {
  it('treats the console default (the program path) as unset', () => {
    expect(shellTitle(CMD_DEFAULT)).toBeNull();
    expect(shellTitle('C:\\Program Files\\PowerShell\\7\\pwsh.exe')).toBeNull();
    expect(shellTitle('Administrator: C:\\Windows\\system32\\cmd.exe')).toBeNull();
    expect(shellTitle('')).toBeNull();
    expect(shellTitle(null)).toBeNull();
  });

  it('keeps titles the shell chose', () => {
    expect(shellTitle('C:\\Windows\\system32\\cmd.exe - python')).toBe('C:\\Windows\\system32\\cmd.exe - python');
    expect(shellTitle('vim notes.md')).toBe('vim notes.md');
  });
});

describe('folderName', () => {
  it('gives the last folder, or the root itself', () => {
    expect(folderName('C:\\Users\\Sean')).toBe('Sean');
    expect(folderName('C:\\Users\\Sean\\')).toBe('Sean');
    expect(folderName('/home/sean/src')).toBe('src');
    expect(folderName('C:\\')).toBe('C:\\');
    expect(folderName('D:')).toBe('D:\\');
    expect(folderName('/')).toBe('/');
  });
});

describe('tabLabel', () => {
  it('prefers a title the shell set', () => {
    expect(tabLabel({ shell: 'Bash', cwd: '/home/sean', tabTitle: 'vim notes.md', windowTitle: null })).toBe('vim notes.md');
    expect(tabLabel({ shell: 'Bash', cwd: '/home/sean', tabTitle: null, windowTitle: 'htop' })).toBe('htop');
  });

  it('falls back to the current folder when no title was set', () => {
    expect(tabLabel({ shell: 'Command Prompt', cwd: 'C:\\Windows', tabTitle: CMD_DEFAULT, windowTitle: CMD_DEFAULT })).toBe('Windows');
  });

  it('falls back to the shell name when nothing is known', () => {
    expect(tabLabel({ shell: 'Command Prompt', cwd: null, tabTitle: CMD_DEFAULT, windowTitle: null })).toBe('Command Prompt');
  });
});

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

  it('leaves out the console default title and titles equal to the path', () => {
    expect(tabTooltipRows({ shell: 'Command Prompt', cwd: 'C:\\Windows', tabTitle: CMD_DEFAULT, windowTitle: CMD_DEFAULT }))
      .toEqual([['Shell', 'Command Prompt'], ['Path', 'C:\\Windows']]);
    expect(tabTooltipRows({ shell: 'Bash', cwd: '/home/sean', tabTitle: '/home/sean/', windowTitle: null }))
      .toEqual([['Shell', 'Bash'], ['Path', '/home/sean']]);
  });

  it('shows only the shell when nothing else is known', () => {
    expect(tabTooltipRows({ shell: 'cmd.exe', cwd: null, tabTitle: null, windowTitle: null }))
      .toEqual([['Shell', 'cmd.exe']]);
  });
});
