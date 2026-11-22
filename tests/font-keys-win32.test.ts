/**
 * The font size keys in a Windows pane under win32-input-mode (DECSET 9001, which ConPTY asks for): ConPTY
 * would get Ctrl+= and its siblings as key records, press and release; taken as font size keys, it gets
 * neither, and the keys after them go as records still.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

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
import { makePane, settle, stubPage } from './fixtures/font-key-pane';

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
});

describe('the font size keys under win32-input-mode', () => {
  it('zoom the pane, and ConPTY gets no record of them, press or release', async () => {
    const pane = await makePane(invoke, SplitViewTree);
    await pane.output('\x1b[?9001h');
    expect(pane.leaf.keyModes.win32).toBe(true);
    await settle();
    pane.written();
    const base = getSettings().fontSize;
    pane.press('=', 'Equal', { ctrl: true });
    pane.press('+', 'Equal', { ctrl: true, shift: true });
    pane.press('+', 'NumpadAdd', { ctrl: true });
    expect(pane.leaf.terminal.options.fontSize).toBe(base + 3);
    pane.press('-', 'Minus', { ctrl: true });
    expect(pane.leaf.terminal.options.fontSize).toBe(base + 2);
    pane.press('0', 'Numpad0', { ctrl: true });
    expect(pane.leaf.terminal.options.fontSize).toBe(base);
    await settle();
    expect(pane.written()).toBe('');
    // Ctrl+A still goes as its records: VK 65, the character 1, Ctrl's state (8), down then up.
    pane.press('a', 'KeyA', { ctrl: true });
    await settle();
    expect(pane.written()).toMatch(/^\x1b\[65;\d+;1;1;8;1_\x1b\[65;\d+;1;0;8;1_$/);
    pane.dispose();
  });
});
