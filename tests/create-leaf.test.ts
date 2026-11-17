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
const early = vi.hoisted(() => ({ accelerator: [] as boolean[], rectText: [] as (string | null)[] }));
vi.mock('../src/terminal', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/terminal')>();
  return {
    ...real,
    createTerminal: (...args: Parameters<typeof real.createTerminal>) => {
      const made = real.createTerminal(...args);
      const [, onAccelerator, getRectText] = args;
      early.accelerator.push(onAccelerator!(new KeyboardEvent('keydown', { key: '`', altKey: true })));
      early.rectText.push(getRectText!());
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
    early.rectText.length = 0;
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {} }));
  });

  it('does nothing for a callback called before its leaf is made', () => {
    const root = document.createElement('div');
    document.body.appendChild(root);
    const tree = new SplitViewTree(root, callbacks());
    let leaf: ViewLeaf | null = null;
    expect(() => { leaf = tree.createLeaf('s0', root, null); }).not.toThrow();
    expect(early).toEqual({ accelerator: [false], rectText: [null] });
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
