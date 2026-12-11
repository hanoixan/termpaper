// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...a: unknown[]) => invoke(...a) }));

import { log } from '../src/log';
import { addDefaultTerminal, type DefaultTerminalState } from '../src/settings-sections/default-terminal';

const state = (s: Partial<DefaultTerminalState>): DefaultTerminalState =>
  ({ supported: true, available: true, reason: null, on: false, ...s });

/** Lets the row's promises settle. */
const settle = () => new Promise((r) => setTimeout(r, 0));

function build(): { row: HTMLElement; input: HTMLInputElement; hint: HTMLElement } {
  const parent = document.createElement('div');
  const row = addDefaultTerminal(parent);
  return {
    row,
    input: row.querySelector('input')!,
    hint: parent.querySelector<HTMLElement>('.settings-default-terminal-hint')!,
  };
}

beforeEach(() => invoke.mockReset());

describe('Settings > Startup > Default terminal', () => {
  it('is hidden where the system has no way for it', async () => {
    invoke.mockResolvedValue(state({ supported: false, available: false, reason: 'Not here.' }));
    const { row, hint } = build();
    await settle();
    expect(row.hidden).toBe(true);
    expect(hint.hidden).toBe(true);
  });

  it('shows the system\'s state', async () => {
    invoke.mockResolvedValue(state({ on: true }));
    const { row, input } = build();
    await settle();
    expect(row.hidden).toBe(false);
    expect(input.checked).toBe(true);
    expect(input.disabled).toBe(false);
  });

  it('is disabled with the reason when something is missing', async () => {
    invoke.mockResolvedValue(state({ available: false, reason: 'Needs Windows Terminal.' }));
    const { input, hint } = build();
    await settle();
    expect(input.disabled).toBe(true);
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe('Needs Windows Terminal.');
  });

  it('turns it on through the app, and shows what the app says after', async () => {
    invoke.mockImplementation(async (cmd: string) => (
      cmd === 'set_default_terminal' ? state({ on: true }) : cmd === 'default_terminal_state' ? state({}) : undefined));
    const { input } = build();
    await settle();
    input.checked = true;
    input.dispatchEvent(new Event('change'));
    expect(input.disabled).toBe(true);
    await settle();
    expect(invoke).toHaveBeenLastCalledWith('set_default_terminal', { on: true });
    expect(input.checked).toBe(true);
    expect(input.disabled).toBe(false);
  });

  it('goes back to the system\'s state and says why when the change fails', async () => {
    // By command: the warning's log line goes through invoke too.
    invoke.mockImplementation(async (cmd: string) => {
      if (cmd === 'set_default_terminal') throw 'the registry said no';
      return cmd === 'default_terminal_state' ? state({}) : undefined;
    });
    const warn = vi.spyOn(log, 'warn').mockImplementation(() => {});
    const { input, hint } = build();
    await settle();
    input.checked = true;
    input.dispatchEvent(new Event('change'));
    await settle();
    await settle();
    expect(warn).toHaveBeenCalledWith('settings', 'Could not change the default terminal:', 'the registry said no');
    expect(input.checked).toBe(false);
    expect(input.disabled).toBe(false);
    expect(hint.hidden).toBe(false);
    expect(hint.textContent).toBe('the registry said no');
  });
});
