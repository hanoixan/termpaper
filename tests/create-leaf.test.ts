/**
 * A pane being made: callbacks that take its leaf, were one called before
 * the leaf exists, do nothing (as the old leafRef guards did), and a pane
 * carried with its consent and buffer is made whole.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ViewLeaf, SplitViewCallbacks } from '../src/split-view';

let nextSession = 0;
vi.mock('@tauri-apps/api/core', () => ({
  invoke: vi.fn(async (cmd: string) => (cmd === 'create_session' ? { session_id: `s${++nextSession}` } : null)),
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));

/** What the terminal's own callbacks answered when called at once, while the pane was being made. */
const early = vi.hoisted(() => ({ accelerator: [] as boolean[] }));
vi.mock('../src/terminal', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/terminal')>();
  return {
    ...real,
    createTerminal: (...args: Parameters<typeof real.createTerminal>) => {
      const made = real.createTerminal(...args);
      const [, onAccelerator] = args;
      early.accelerator.push(onAccelerator!(new KeyboardEvent('keydown', { key: '`', altKey: true })));
      return made;
    },
  };
});

import { SplitViewTree } from '../src/split-view';

class FakeResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const callbacks = (): SplitViewCallbacks => ({
  onLeafCreated: () => {}, onLeafRemoved: () => {}, onLeafTitleChanged: () => {}, onFocusedLeafChanged: () => {},
  onLeafActivity: () => {}, onLeafBell: () => {}, onLeafHeld: () => {}, onLeafExit: () => {},
});

describe('createLeaf', () => {
  beforeEach(() => {
    early.accelerator.length = 0;
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  });

  it('does nothing for a callback called before its leaf is made', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const tree = new SplitViewTree(root, callbacks());
    let leaf: ViewLeaf | null = null;
    expect(() => { leaf = tree.createLeaf('s0', root, null); }).not.toThrow();
    expect(early).toEqual({ accelerator: [false] });
    expect(tree.getAllLeaves()).toEqual([leaf]);
    tree.dispose();
    root.remove();
  });

  it('makes a pane carried with its consent, buffer and size whole', async () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const tree = new SplitViewTree(root, callbacks());
    const leaf = tree.createLeaf('s1', root, null, {
      consent: 'y', carriedScrollback: 'carried line\r\n', carriedSize: { cols: 100, rows: 30 }, cwd: 'C:\\work',
    });
    expect(leaf.protocol.userConsent()).toBe('y');
    expect(leaf.disposables.length).toBeGreaterThan(10);
    expect(tree.getAllLeaves()).toEqual([leaf]);
    // xterm's timers for the carried buffer's parse and resize run first (in jsdom it has no renderer).
    await new Promise((r) => setTimeout(r, 200));
    tree.dispose();
    root.remove();
  });
});

describe('a restored pane', () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    // No rendering: jsdom has only xterm's DOM renderer, which fails on the restored divider's dim text.
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  });

  it('starts its output with the cursor under its history, once xterm has parsed it', async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    const calls = vi.mocked(invoke).mock.calls;
    calls.length = 0;
    const root = document.createElement('div');
    document.body.appendChild(root);
    const tree = new SplitViewTree(root, callbacks());
    const lines = Array.from({ length: 5 }, (_, i) => `history ${i}`).join('\r\n');
    tree.createLeaf('s9', root, null, { scrollback: lines });
    // Not at once: the history is not parsed yet, and the cursor would be the empty terminal's top row.
    expect(calls.filter(([cmd]) => cmd === 'start_session_output')).toEqual([]);
    await vi.waitFor(() => expect(calls.some(([cmd]) => cmd === 'start_session_output')).toBe(true));
    const [, args] = calls.find(([cmd]) => cmd === 'start_session_output')!;
    const cursor = (args as { cursor: { row: number; col: number } }).cursor;
    // Five lines of history and the "restored" divider come first.
    expect(cursor.row).toBeGreaterThan(5);
    tree.dispose();
    root.remove();
  });
});

describe("a pane's keyboard modes (keys/)", () => {
  beforeEach(() => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('requestAnimationFrame', () => 0);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  });

  /** What the pane wrote to its PTY, as text. */
  const written = (calls: unknown[][]) => calls.filter(([cmd]) => cmd === 'write_to_pty').map(([, data]) => new TextDecoder().decode(data as Uint8Array)).join('');

  it('answers the kitty query and sends Shift+Enter as its program asked (Ctrl+Enter as LF), through the terminal; carried with a torn-off pane', async () => {
    const { invoke } = await import('@tauri-apps/api/core');
    const calls = vi.mocked(invoke).mock.calls;
    calls.length = 0;
    // The PTY takes what it is given.
    let accepted = 0;
    vi.mocked(invoke).mockImplementation(async (cmd: string, data?: unknown) => {
      if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
      if (cmd === 'write_to_pty') {
        accepted += (data as Uint8Array).length;
        return { accepted, done: accepted };
      }
      return cmd === 'pty_input_progress' ? { accepted, done: accepted } : null;
    });
    const root = document.createElement('div');
    document.body.appendChild(root);
    const tree = new SplitViewTree(root, callbacks());
    const leaf = tree.createLeaf('s20', root, null);
    await new Promise<void>((resolve) => leaf.terminal.write('\x1b[>1u\x1b[?u', resolve));
    const textarea = leaf.container.querySelector<HTMLTextAreaElement>('.xterm-helper-textarea')!;
    const shiftEnter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', shiftKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(shiftEnter, 'keyCode', { get: () => 13 });
    textarea.dispatchEvent(shiftEnter);
    await vi.waitFor(() => expect(written(calls)).toBe('\x1b[?1u\x1b[13;2u'));
    expect(shiftEnter.defaultPrevented).toBe(true);
    // Ctrl+Enter is Ctrl+J, LF, in every mode (keys/default-bindings.ts).
    calls.length = 0;
    const ctrlEnter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', ctrlKey: true, bubbles: true, cancelable: true });
    Object.defineProperty(ctrlEnter, 'keyCode', { get: () => 13 });
    textarea.dispatchEvent(ctrlEnter);
    await vi.waitFor(() => expect(written(calls)).toBe('\n'));
    expect(ctrlEnter.defaultPrevented).toBe(true);
    // A pane made from the carried modes has them.
    const carried = tree.createLeaf('s21', root, null, { carriedKeys: leaf.keyModes.state() });
    expect(carried.keyModes.kitty).toBe(1);

    // A release goes through the terminal's key handler too (flag 2), after its press.
    calls.length = 0;
    await new Promise<void>((resolve) => leaf.terminal.write('\x1b[=3u', resolve));
    for (const type of ['keydown', 'keyup'] as const) {
      const esc = new KeyboardEvent(type, { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true });
      Object.defineProperty(esc, 'keyCode', { get: () => 27 });
      textarea.dispatchEvent(esc);
    }
    await vi.waitFor(() => expect(written(calls)).toBe('\x1b[27u\x1b[27;1:3u'));
    // The shell's prompt mark: what the program left on goes.
    await new Promise<void>((resolve) => leaf.terminal.write('\x1b]133;A\x07', resolve));
    expect(leaf.keyModes.kitty).toBe(0);
    tree.dispose();
    root.remove();
  });
});
