/**
 * The copy and paste keys in a macOS pane: Cmd+C copies, Cmd+V pastes, Cmd+A selects all; Ctrl+C and Ctrl+V are
 * always the program's, a selection or not (no copy-if-selected rule on the Mac). The program hears nothing of
 * the Cmd keys under kitty's report-every-key flags.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

let nextSession = 0;
let accepted = 0;
const invoke = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({
  invoke,
  Channel: class { onmessage: ((m: unknown) => void) | null = null; },
}));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: vi.fn(), getCurrentWebviewWindow: () => ({ label: 'w1' }) }));
vi.mock('../src/frame', async (importOriginal) => {
  const real = await importOriginal<typeof import('../src/frame')>();
  return { ...real, frameNow: () => ({ ...real.frameNow(), platform: 'macos' }) };
});

import { SplitViewTree } from '../src/split-view';
import { getSettings } from '../src/settings';
import { useClipboardForChecks } from '../src/clipboard';
import { makePane, settle, stubPage } from './fixtures/font-key-pane';

let copies: string[];

beforeEach(() => {
  stubPage();
  invoke.mockImplementation(async (cmd: string, data?: unknown) => {
    if (cmd === 'create_session') return { session_id: `s${++nextSession}` };
    if (cmd === 'write_to_pty') {
      accepted += (data as Uint8Array).length;
      return { accepted, done: accepted };
    }
    return cmd === 'pty_input_progress' ? { accepted, done: accepted } : null;
  });
  copies = [];
  useClipboardForChecks({ read: async () => 'pasted', write: async (t) => { copies.push(t); } });
});

afterEach(() => {
  useClipboardForChecks(null);
  getSettings().keyBindingLists = {};
});

describe('the copy and paste keys on the Mac', () => {
  it('Cmd+A selects all, Cmd+C copies, Cmd+V pastes; kitty flags 11 hear none of them', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('\x1b[>11umac text');
    await settle();
    pane.written();
    pane.press('a', 'KeyA', { meta: true });
    expect(pane.leaf.terminal.hasSelection()).toBe(true);
    pane.press('c', 'KeyC', { meta: true });
    await settle();
    expect(copies).toEqual([expect.stringContaining('mac text')]);
    pane.press('v', 'KeyV', { meta: true });
    await settle();
    expect(pane.written()).toBe('pasted');
    // Ctrl+Shift+V pastes too.
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    await settle();
    expect(pane.written()).toBe('pasted');
    pane.dispose();
  });

  it("Ctrl+C and Ctrl+V are the program's, with a selection too", async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('words');
    await settle();
    pane.written();
    pane.leaf.terminal.selectAll();
    pane.press('c', 'KeyC', { ctrl: true });
    pane.press('v', 'KeyV', { ctrl: true });
    await settle();
    expect(copies).toEqual([]);
    expect(pane.written()).toBe('\x03\x16');
    pane.dispose();
  });
});
