// @vitest-environment node
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => (cmd === 'clipboard_read_text' ? 'from the system' : null));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { copySelection, copyText, pasteClipboard, readClipboard, useClipboardForChecks } from '../src/clipboard';
import { log } from '../src/log';

/** The engine's clipboard API, which must never be called: its read asks in the engine's own prompt. */
const webApi = { readText: vi.fn(), writeText: vi.fn(), read: vi.fn(), write: vi.fn() };
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('the system clipboard, through Termpaper', () => {
  beforeEach(() => {
    invoke.mockClear();
    Object.values(webApi).forEach((f) => f.mockClear());
    Object.defineProperty(navigator, 'clipboard', { value: webApi, configurable: true });
  });
  afterEach(() => {
    for (const f of Object.values(webApi)) expect(f).not.toHaveBeenCalled();
  });

  it('reads through clipboard_read_text', async () => {
    expect(await readClipboard()).toBe('from the system');
    expect(invoke).toHaveBeenCalledWith('clipboard_read_text', undefined);
  });

  it('writes through clipboard_write_text', async () => {
    copyText('copied');
    await settle();
    expect(invoke).toHaveBeenCalledWith('clipboard_write_text', { text: 'copied' });
  });

  it('pastes into a pane through its paste (bracketed, its input and progress), as typed', async () => {
    const terminal = { paste: vi.fn(), modes: { bracketedPasteMode: false } };
    await pasteClipboard(terminal);
    expect(terminal.paste).toHaveBeenCalledWith('from the system');
  });

  it('pastes nothing from an empty clipboard, or one that could not be read', async () => {
    const terminal = { paste: vi.fn(), modes: { bracketedPasteMode: false } };
    invoke.mockResolvedValueOnce(null);
    await pasteClipboard(terminal);
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    invoke.mockRejectedValueOnce(new Error('held by another program'));
    await pasteClipboard(terminal);
    expect(terminal.paste).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith('clipboard', 'Could not paste:', expect.any(Error));
    warn.mockRestore();
  });

  it('tells the pane when the clipboard could not be read (held, too big), for its strip', async () => {
    const terminal = { paste: vi.fn(), modes: { bracketedPasteMode: false } };
    const notice = vi.fn();
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    invoke.mockRejectedValueOnce(new Error('the clipboard is held by another program'));
    await pasteClipboard(terminal, notice);
    expect(notice).toHaveBeenCalledWith('Not pasted: the clipboard is held by another program');
    expect(terminal.paste).not.toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe('copySelection', () => {
  const write = vi.fn(async (_text: string) => {});
  beforeEach(() => {
    write.mockClear();
    useClipboardForChecks({ read: async () => null, write });
  });
  afterEach(() => useClipboardForChecks(null));
  const terminal = (selection: string | null) => ({
    hasSelection: () => selection !== null,
    getSelection: () => selection ?? '',
    clearSelection: vi.fn(),
  });

  it('copies the rectangle selection first, leaving the terminal\'s', () => {
    const t = terminal('line');
    expect(copySelection('rect', t)).toBe(true);
    expect(write).toHaveBeenCalledWith('rect');
    expect(t.clearSelection).not.toHaveBeenCalled();
  });

  it('copies the terminal\'s selection, then clears it', () => {
    const t = terminal('line');
    expect(copySelection(null, t)).toBe(true);
    expect(write).toHaveBeenCalledWith('line');
    expect(t.clearSelection).toHaveBeenCalledTimes(1);
  });

  it('copies nothing without a selection (Ctrl+C goes to the program)', () => {
    const t = terminal(null);
    expect(copySelection(null, t)).toBe(false);
    expect(write).not.toHaveBeenCalled();
  });
});
