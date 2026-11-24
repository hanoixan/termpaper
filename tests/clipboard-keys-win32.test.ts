/**
 * The copy and paste keys in a Windows pane under win32-input-mode (DECSET 9001, which ConPTY asks for): Ctrl+V
 * pastes by default, and ConPTY gets no record of any copy or paste key, press or release; with the setting off,
 * Ctrl+V goes to the program as its records.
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
vi.mock('../src/collapse', async (importOriginal) => ({ ...(await importOriginal<typeof import('../src/collapse')>()), ON_WINDOWS: true }));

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
  delete getSettings().ctrlVPastes;
});

describe('the copy and paste keys under win32-input-mode', () => {
  it('paste and copy, and ConPTY gets no record of the keys; Ctrl+V pastes by default', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('\x1b[?9001htext');
    expect(pane.leaf.keyModes.win32).toBe(true);
    await settle();
    pane.written();
    pane.press('v', 'KeyV', { ctrl: true });
    await settle();
    expect(pane.written()).toBe('pasted');
    pane.press('V', 'KeyV', { ctrl: true, shift: true });
    pane.press('Insert', 'Insert', { shift: true });
    await settle();
    expect(pane.written()).toBe('pastedpasted');
    pane.leaf.terminal.selectAll();
    pane.press('c', 'KeyC', { ctrl: true });
    pane.leaf.terminal.selectAll();
    pane.press('C', 'KeyC', { ctrl: true, shift: true });
    pane.leaf.terminal.selectAll();
    pane.press('Insert', 'Insert', { ctrl: true });
    await settle();
    expect(copies).toHaveLength(3);
    expect(pane.written()).toBe('');
    // Ctrl+C with nothing selected goes as its records: VK 67, the character 3, Ctrl's state.
    pane.press('c', 'KeyC', { ctrl: true });
    await settle();
    expect(pane.written()).toMatch(/^\x1b\[67;\d+;3;1;8;1_\x1b\[67;\d+;3;0;8;1_$/);
    pane.dispose();
  });

  it('with the setting off, Ctrl+V is the program\'s: its records', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('\x1b[?9001h');
    await settle();
    pane.written();
    getSettings().ctrlVPastes = false;
    pane.press('v', 'KeyV', { ctrl: true });
    await settle();
    expect(pane.written()).toMatch(/^\x1b\[86;\d+;22;1;8;1_\x1b\[86;\d+;22;0;8;1_$/);
    pane.dispose();
  });
});
