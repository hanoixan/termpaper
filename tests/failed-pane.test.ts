// @vitest-environment node
import { describe, it, expect } from 'vitest';
import { failedPaneNotice, isEnter, spawnPanes } from '../src/failed-pane';
import type { PaneLayout } from '../src/layout';

const pane = (id: string, shell: string | null): PaneLayout =>
  ({ type: 'pane', id, shell, startCwd: null, cwd: null, command: null });

describe('spawnPanes', () => {
  it('starts every pane, and a shell that fails to start leaves its pane failed, not the rest', async () => {
    const panes = [pane('a', 'cmd.exe'), pane('b', 'C:\\gone\\zsh.exe'), pane('c', null)];
    const sessions = await spawnPanes(panes, async (p) => {
      if (p.shell === 'C:\\gone\\zsh.exe') throw 'The system cannot find the file specified. (os error 2)';
      return { sessionId: `s-${p.id}` };
    });
    expect(sessions.get('a')).toEqual({ sessionId: 's-a' });
    expect(sessions.get('c')).toEqual({ sessionId: 's-c' });
    const b = sessions.get('b')!;
    expect(b.failed).toEqual({ shell: 'C:\\gone\\zsh.exe', error: 'The system cannot find the file specified. (os error 2)' });
    // Its own id, no session's: closing it closes nothing.
    expect(b.sessionId).not.toBe('s-b');
    expect(b.sessionId.startsWith('failed-')).toBe(true);
  });

  it('gives each failed pane an id of its own', async () => {
    const sessions = await spawnPanes([pane('a', 'x'), pane('b', 'x')], async () => { throw new Error('nope'); });
    expect(sessions.get('a')!.sessionId).not.toBe(sessions.get('b')!.sessionId);
    expect(sessions.get('a')!.failed?.error).toBe('nope');
  });
});

describe('failedPaneNotice', () => {
  it('says which shell failed, why, and what Enter does', () => {
    const text = failedPaneNotice('C:\\gone\\zsh.exe', 'os error 2');
    expect(text).toContain('C:\\gone\\zsh.exe');
    expect(text).toContain('os error 2');
    expect(text).toContain('Enter: start the default shell');
  });

  it('names the default shell when that is what failed', () => {
    expect(failedPaneNotice(null, 'no')).toContain('the default shell');
  });
});

describe('isEnter', () => {
  it('is Enter alone', () => {
    expect(isEnter('\r')).toBe(true);
    expect(isEnter('\n')).toBe(false);
    expect(isEnter('a')).toBe(false);
    expect(isEnter('\x1b[13;5u')).toBe(false);
  });
});
