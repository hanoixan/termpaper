/**
 * A pane's shell switched or restarted from its Pane settings (`restartPane`):
 * the chosen shell starts in the pane's place, in its starting folder, with its
 * initial command, its history cleared (a switch) or kept (a restart); the old
 * session ends. If the new shell cannot start, the pane keeps its own.
 * Also the pane menu's Restart Pane (`restorePane`), below.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { LeafOptions, SplitNode, SplitViewCallbacks, ViewLeaf } from '../src/split-view';
import type { LayoutNode, PaneLayout } from '../src/layout';

let nextSession = 0;
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));

import { SplitViewTree } from '../src/split-view';
import { nth } from '../src/bounds';
import { updateSetting } from '../src/settings';

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const SHELL = 'cmd.exe';
const PWSH = 'pwsh.exe';

/** The text in `leaf`'s buffer, once what was written to it is parsed. */
async function text(leaf: ViewLeaf): Promise<string> {
  await new Promise<void>((parsed) => leaf.terminal.write('', parsed));
  const buffer = leaf.terminal.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
  return lines.join('\n');
}

describe('a pane\'s shell switched or restarted', () => {
  let root: HTMLElement;
  let tree: SplitViewTree;
  let first: ViewLeaf;
  let second: ViewLeaf;
  const removed: ViewLeaf[] = [];
  const created: ViewLeaf[] = [];

  const calls = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a);

  beforeEach(async () => {
    removed.length = 0;
    created.length = 0;
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'create_session' ? { session_id: `s${++nextSession}` } : null));
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    root = document.createElement('div');
    document.body.appendChild(root);
    const callbacks: SplitViewCallbacks = {
      onLeafCreated: (leaf) => created.push(leaf), onLeafRemoved: (leaf) => removed.push(leaf), onLeafTitleChanged: () => {},
      onFocusedLeafChanged: () => {}, onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
    };
    tree = new SplitViewTree(root, callbacks);
    first = tree.createLeaf('s0', root, SHELL, { paneId: 'pane-1' });
    second = await tree.split(first, 'vertical');
    first.startCwd = 'C:\\start';
    first.cwd = 'C:\\elsewhere';
    first.initialCommand = 'echo hi';
    await new Promise<void>((parsed) => first.terminal.write('old history line\r\n', parsed));
    invoke.mockClear();
    created.length = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    tree.dispose();
    root.remove();
  });

  it('switched: the chosen shell in the pane\'s place, in its starting folder, its history cleared, the old session ended', async () => {
    const made = (await tree.restartPane(first, PWSH, false))!;
    expect(calls('create_session')).toEqual([expect.objectContaining({ shell: PWSH, cwd: 'C:\\start', paneId: 'pane-1' })]);
    expect(calls('close_session')).toEqual([{ sessionId: 's0' }]);
    const split = tree.root as SplitNode;
    expect(split.children).toEqual([made, second]);
    expect(made.container.nextElementSibling?.classList.contains('split-divider')).toBe(true);
    expect(made).toMatchObject({ paneId: 'pane-1', shellPath: PWSH, startCwd: 'C:\\start', initialCommand: 'echo hi', outputSinceSnapshot: true });
    expect(removed).toEqual([first]);
    expect(created).toEqual([made]);
    expect(first.container.isConnected).toBe(false);
    expect(await text(made)).not.toContain('old history line');
    expect(tree.focusedLeaf).toBe(made);
  });

  it('restarted: the same shell, its history kept', async () => {
    const made = (await tree.restartPane(first, SHELL, true))!;
    expect(calls('create_session')).toEqual([expect.objectContaining({ shell: SHELL, cwd: 'C:\\start' })]);
    expect(await text(made)).toContain('old history line');
    expect(made.shellPath).toBe(SHELL);
  });

  it('the new pane shows the folder the pane was in until its shell reports one', async () => {
    const made = (await tree.restartPane(first, PWSH, false))!;
    expect(made.cwd).toBe('C:\\elsewhere');
  });

  it('with no starting folder, starts in the folder the pane was last in', async () => {
    first.startCwd = null;
    await tree.restartPane(first, PWSH, false);
    expect(calls('create_session')).toEqual([expect.objectContaining({ cwd: 'C:\\elsewhere' })]);
  });

  it('keeps the pane\'s own shell when the new one cannot start, and says why', async () => {
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'create_session') throw new Error('no such shell');
      return null;
    });
    expect(await tree.restartPane(first, 'gone.exe', false)).toBeNull();
    expect(calls('close_session')).toEqual([]);
    expect(nth(tree.getAllLeaves(), 0)).toBe(first);
    expect(await text(first)).toMatch(/Could not start gone\.exe: no such shell/);
  });
});

/**
 * The pane menu's Restart Pane (`restorePane`): the pane's process ends, not asked, and its shell starts
 * again with what a restart of the app keeps of the pane, by the restore's own path: the same session
 * asked for and the same options as `buildLayout` gives a saved pane, its buffer kept above the prompt.
 */
describe('Restart Pane: the pane as a restart of the app would restore it', () => {
  let root: HTMLElement;
  let tree: SplitViewTree;
  let made: ViewLeaf[];

  const calls = (cmd: string) => invoke.mock.calls.filter(([c]) => c === cmd).map(([, a]) => a);
  const saved: PaneLayout = {
    type: 'pane', id: 'pane-r', shell: 'wsl.exe#Ubuntu', startCwd: null, cwd: '/home/me/project', command: 'echo started',
    lastCommand: 'make test', history: ['make test', 'ls -la'], background: { type: 'none', opacity: 40 }, changedAt: 1_700_000_000_000,
  };
  const layout: LayoutNode = {
    type: 'split', direction: 'vertical', sizes: [0.3, 0.7],
    children: [saved, { type: 'pane', id: 'pane-o', shell: null, startCwd: null, cwd: null, command: null }],
  };

  beforeEach(() => {
    invoke.mockReset();
    invoke.mockImplementation(async (cmd: string) => (cmd === 'create_session' ? { session_id: `s${++nextSession}` } : null));
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
    updateSetting('rememberCommands', true);
    root = document.createElement('div');
    document.body.appendChild(root);
    made = [];
    const callbacks: SplitViewCallbacks = {
      onLeafCreated: (leaf) => made.push(leaf), onLeafRemoved: () => {}, onLeafTitleChanged: () => {},
      onFocusedLeafChanged: () => {}, onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
    };
    tree = new SplitViewTree(root, callbacks);
  });
  afterEach(() => {
    updateSetting('rememberCommands', false);
    tree.dispose();
    root.remove();
  });

  /** The tree restored from `layout`, as a restart of the app makes it; the options each leaf was made with. */
  function restore(): { pane: ViewLeaf; options: LeafOptions[] } {
    const options: LeafOptions[] = [];
    const createLeaf = tree.createLeaf.bind(tree);
    vi.spyOn(tree, 'createLeaf').mockImplementation((sessionId, parentEl, shellPath, opts) => {
      options.push(opts ?? {});
      return createLeaf(sessionId, parentEl, shellPath, opts);
    });
    const sessions = new Map([['pane-r', { sessionId: 'old-r' }], ['pane-o', { sessionId: 'old-o' }]]);
    tree.buildLayout(layout, sessions, { 'pane-r': 'yesterday\'s output' }, true);
    return { pane: nth(tree.getAllLeaves(), 0), options };
  }

  it('keeps the pane\'s id, place, shell, folder, last command, previous commands, background and change time', async () => {
    const { pane, options } = restore();
    const before = tree.captureLayout();
    const restarted = (await tree.restorePane(pane))!;
    // The session a restore asks for (TabManager.restoreTabs): its shell from the shells file, in its folder.
    expect(calls('create_session')).toEqual([{ shell: 'wsl.exe#Ubuntu', cwd: '/home/me/project', paneId: 'pane-r', spawn: null }]);
    // Made with the options the restore made it with, but for its buffer: the one it has now.
    const [restored, again] = [nth(options, 0), nth(options, 2)];
    expect({ ...again, scrollback: null }).toEqual({ ...restored, scrollback: null });
    expect(again).toMatchObject({ runCommand: true, typeLastCommand: true, command: 'echo started', lastCommand: 'make test' });
    // Saved as it was: the window's file would hold the same pane, in the same split, the same size.
    expect(tree.captureLayout()).toEqual(before);
    expect((tree.root as SplitNode).children[0]).toBe(restarted);
    expect(restarted.paneId).toBe('pane-r');
    expect(restarted.commandHistory.commands).toEqual(['make test', 'ls -la']);
    expect(restarted.outputSinceSnapshot).toBe(true);
    expect(tree.focusedLeaf).toBe(restarted);
  });

  it('keeps its buffer above the new prompt, as a restore writes it', async () => {
    const { pane } = restore();
    await new Promise<void>((parsed) => pane.terminal.write('\r\ntoday\'s output\r\n', parsed));
    const restarted = (await tree.restorePane(pane))!;
    const shown = await text(restarted);
    expect(shown).toContain('yesterday\'s output');
    expect(shown).toContain('today\'s output');
  });

  it('ends a program running in it, not asked: its session closed, its screen not kept', async () => {
    const { pane } = restore();
    // A full-screen program, mid-run: its alternate screen is the program's, not the pane's history.
    await new Promise<void>((parsed) => pane.terminal.write('before the program\r\n\x1b[?1049hprogram screen', parsed));
    const confirm = vi.spyOn(window, 'confirm');
    const restarted = (await tree.restorePane(pane))!;
    expect(confirm).not.toHaveBeenCalled();
    expect(calls('close_session')).toEqual([{ sessionId: 'old-r' }]);
    expect(restarted.terminal.buffer.active.type).toBe('normal');
    const shown = await text(restarted);
    expect(shown).toContain('before the program');
    expect(shown).not.toContain('program screen');
  });

  it('forgets its previous commands while Remember previous commands is off, as a restore would', async () => {
    const { pane } = restore();
    updateSetting('rememberCommands', false);
    const restarted = (await tree.restorePane(pane))!;
    expect(restarted.commandHistory.commands).toEqual([]);
    expect(restarted.lastCommand.command).toBe('make test');
  });

  it('keeps its shell running and says why when the shell cannot start again', async () => {
    const { pane } = restore();
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'create_session') throw new Error('no such distribution');
      return null;
    });
    expect(await tree.restorePane(pane)).toBeNull();
    expect(calls('close_session')).toEqual([]);
    expect(nth(tree.getAllLeaves(), 0)).toBe(pane);
    expect(await text(pane)).toMatch(/Could not restart wsl\.exe#Ubuntu: no such distribution/);
  });

  it('a pane closed while its shell starts again gets none: the new session ends', async () => {
    const { pane } = restore();
    const restarting = tree.restorePane(pane);
    tree.removeLeaf(pane);
    expect(await restarting).toBeNull();
    expect(calls('close_session')).toContainEqual({ sessionId: `s${nextSession}` });
  });
});
