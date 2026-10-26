/**
 * A pane's shell switched or restarted from its Pane settings (`restartPane`):
 * the chosen shell starts in the pane's place, in its starting folder, with its
 * initial command, its history cleared (a switch) or kept (a restart); the old
 * session ends. If the new shell cannot start, the pane keeps its own.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { SplitNode, SplitViewCallbacks, ViewLeaf } from '../src/split-view';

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

  it('saves a pane whose starting folder was just set without its last folder, so it next starts there', async () => {
    first.startCwdChanged = true;
    const layout = tree.captureLayout()!;
    expect(layout).toMatchObject({ children: [{ startCwd: 'C:\\start', cwd: null }, {}] });
    first.startCwdChanged = false;
    expect(tree.captureLayout()).toMatchObject({ children: [{ cwd: 'C:\\elsewhere' }, {}] });
  });

  it('the new pane shows the folder the pane was in until its shell reports one', async () => {
    const made = (await tree.restartPane(first, PWSH, false))!;
    expect(made.cwd).toBe('C:\\elsewhere');
    expect(made.startCwdChanged).toBe(false);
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
