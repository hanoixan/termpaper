/**
 * On the Mac, a menu's Paste is a native paste (AppKit's paste:, src-tauri/src/clipboard.rs native_paste), which
 * macOS never asks about: the target gets the keyboard, and the clipboard is not read through a command.
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => null);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

describe('the Mac: Paste is a native paste', () => {
  let clipboard: typeof import('../src/clipboard');
  beforeAll(async () => {
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true });
    vi.resetModules();
    clipboard = await import('../src/clipboard');
  });

  it("puts the keyboard in the pane's xterm textarea, then sends AppKit's paste: (the pane's paste follows its paste event)", async () => {
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    const terminal = { paste: vi.fn(), textarea };
    await clipboard.pasteClipboard(terminal);
    expect(document.activeElement).toBe(textarea);
    expect(invoke.mock.calls.map(([c]) => c)).toEqual(['native_paste']);
    expect(terminal.paste).not.toHaveBeenCalled();
    textarea.remove();
  });

  it("a check's own clipboard is read as everywhere", async () => {
    invoke.mockClear();
    clipboard.useClipboardForChecks({ read: async () => 'own', write: async () => {} });
    const terminal = { paste: vi.fn(), textarea: document.createElement('textarea') };
    await clipboard.pasteClipboard(terminal);
    expect(terminal.paste).toHaveBeenCalledWith('own');
    expect(invoke).not.toHaveBeenCalled();
    clipboard.useClipboardForChecks(null);
  });
});
