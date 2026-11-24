/**
 * On the Mac, a menu's Paste is a native paste (AppKit's paste:, src-tauri/src/clipboard.rs native_paste), which
 * macOS never asks about: the target gets the keyboard, and the clipboard is not read through a command.
 */
import { describe, it, expect, vi, beforeAll, afterEach } from 'vitest';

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
    const terminal = { paste: vi.fn(), textarea, modes: { bracketedPasteMode: false } };
    await clipboard.pasteClipboard(terminal);
    expect(document.activeElement).toBe(textarea);
    expect(invoke.mock.calls.map(([c]) => c)).toEqual(['native_paste']);
    expect(terminal.paste).not.toHaveBeenCalled();
    textarea.remove();
  });

  afterEach(() => { vi.useRealTimers(); invoke.mockClear(); });

  it('says "Not pasted" when the paste event has not reached the target in time (the keyboard moved, paste: not taken)', () => {
    vi.useFakeTimers();
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    const notice = vi.fn();
    expect(clipboard.pasteNatively(textarea, notice)).toBe(true);
    vi.advanceTimersByTime(1000);
    expect(notice).toHaveBeenCalledWith('Not pasted: the paste did not arrive');
    textarea.remove();
  });

  it('says nothing once the paste event has reached the target', () => {
    vi.useFakeTimers();
    const textarea = document.createElement('textarea');
    document.body.appendChild(textarea);
    const notice = vi.fn();
    clipboard.pasteNatively(textarea, notice);
    textarea.dispatchEvent(new Event('paste', { bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(1000);
    expect(notice).not.toHaveBeenCalled();
    textarea.remove();
  });

  it('sends nothing when the target cannot take the keyboard', () => {
    const detached = document.createElement('textarea');
    const notice = vi.fn();
    expect(clipboard.pasteNatively(detached, notice)).toBe(true);
    expect(invoke).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith('Not pasted: the keyboard could not be put where the paste goes');
  });

  it("a check's own clipboard is read as everywhere", async () => {
    invoke.mockClear();
    clipboard.useClipboardForChecks({ read: async () => 'own', write: async () => {} });
    const terminal = { paste: vi.fn(), textarea: document.createElement('textarea'), modes: { bracketedPasteMode: false } };
    await clipboard.pasteClipboard(terminal);
    expect(terminal.paste).toHaveBeenCalledWith('own');
    expect(invoke).not.toHaveBeenCalled();
    clipboard.useClipboardForChecks(null);
  });
});
