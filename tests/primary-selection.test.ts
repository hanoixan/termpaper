import { afterEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (cmd: string, _args?: unknown): Promise<unknown> => (cmd === 'primary_selection_read' ? 'from another app' : null));
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { setPrimarySelection, wirePrimarySelection } from '../src/primary-selection';
import type { Terminal } from '@xterm/xterm';

/** The parts of a terminal the wiring uses. */
function fakeTerminal(mouseTrackingMode = 'none') {
  let onSelection: (() => void) | null = null;
  const t = {
    selection: '',
    modes: { mouseTrackingMode },
    paste: vi.fn(),
    getSelection: () => t.selection,
    onSelectionChange: (fn: () => void) => {
      onSelection = fn;
      return { dispose: () => { onSelection = null; } };
    },
    select: (text: string) => { t.selection = text; onSelection?.(); },
  };
  return t;
}

const middleUp = (el: HTMLElement, shiftKey = false) => {
  const e = new MouseEvent('mouseup', { button: 1, bubbles: true, cancelable: true, shiftKey });
  el.dispatchEvent(e);
  return e;
};
const settle = () => new Promise((r) => setTimeout(r, 0));

describe("Linux's primary selection in a pane", () => {
  afterEach(() => {
    invoke.mockClear();
    setPrimarySelection(false);
  });

  it('pastes it on a middle click through the pane (xterm paste), never WebKit\'s own', async () => {
    setPrimarySelection(true);
    const t = fakeTerminal();
    const el = document.createElement('div');
    wirePrimarySelection(t as unknown as Terminal, el, new AbortController().signal);
    const e = middleUp(el);
    expect(e.defaultPrevented).toBe(true);
    await settle();
    expect(t.paste).toHaveBeenCalledWith('from another app');
  });

  it('becomes what is selected in the terminal', () => {
    setPrimarySelection(true);
    const t = fakeTerminal();
    wirePrimarySelection(t as unknown as Terminal, document.createElement('div'), new AbortController().signal);
    t.select('ls -la');
    expect(invoke).toHaveBeenCalledWith('primary_selection_write', { text: 'ls -la' });
  });

  it('leaves a middle click to a program that takes mouse reports, but pastes with Shift', async () => {
    setPrimarySelection(true);
    const t = fakeTerminal('any');
    const el = document.createElement('div');
    wirePrimarySelection(t as unknown as Terminal, el, new AbortController().signal);
    expect(middleUp(el).defaultPrevented).toBe(true);
    await settle();
    expect(t.paste).not.toHaveBeenCalled();
    middleUp(el, true);
    await settle();
    expect(t.paste).toHaveBeenCalledWith('from another app');
  });

  it('is not there where the system has none (Windows, macOS)', async () => {
    const t = fakeTerminal();
    const el = document.createElement('div');
    wirePrimarySelection(t as unknown as Terminal, el, new AbortController().signal);
    expect(middleUp(el).defaultPrevented).toBe(false);
    t.select('x');
    await settle();
    expect(invoke).not.toHaveBeenCalled();
    expect(t.paste).not.toHaveBeenCalled();
  });
});
