/**
 * Pane settings: the shell switches the running one, after a warning
 * (choosing the pane's own offers to restart it, its history kept); the
 * starting folder and initial command apply at the pane's next start; the pane
 * bar's height is Settings' alone.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';

const SHELLS = [{ name: 'Command Prompt', path: 'cmd.exe' }, { name: 'PowerShell', path: 'pwsh.exe' }];
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async (cmd: string) => (cmd === 'list_shells' ? SHELLS : null)) }));

import { openPaneConfig } from '../src/pane-config';

function pane(shellPath: string | null = 'cmd.exe') {
  const container = document.createElement('div');
  document.body.appendChild(container);
  return { shellPath, startCwd: null as string | null, initialCommand: null as string | null, container, terminal: { focus: vi.fn() } };
}

const panel = () => document.querySelector<HTMLElement>('.pane-config')!;
const shellButton = () => panel().querySelector<HTMLButtonElement>('.pane-config-shell')!;

/** Opens the shell list from the Shell row and chooses `name`; the warning that comes up. */
async function choose(name: string): Promise<HTMLElement> {
  shellButton().click();
  const picker = await vi.waitFor(() => {
    const el = panel().querySelector<HTMLElement>('.shell-picker');
    if (!el) throw new Error('no shell list');
    return el;
  });
  [...picker.querySelectorAll<HTMLElement>('.dropdown-item')].find((el) => el.textContent === name)!.click();
  return vi.waitFor(() => {
    const el = panel().querySelector<HTMLElement>('.pane-config-confirm');
    if (!el) throw new Error('no warning');
    return el;
  });
}

const button = (box: HTMLElement, text: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === text)!;

afterEach(() => {
  document.body.replaceChildren();
});

describe('Pane settings', () => {
  it('has no pane bar height (Settings sets it, for every pane), and says what applies at the next start', async () => {
    await openPaneConfig(pane(), { restart: vi.fn() });
    expect(panel().textContent).not.toMatch(/Pane bar height/);
    expect(panel().querySelector('input[type="number"]')).toBeNull();
    expect(panel().querySelector('.pane-config-note')!.textContent).toBe('Starting folder and initial command apply the next time this pane starts.');
    expect(shellButton().textContent).toBe('Command Prompt');
  });

  it('switches the shell after a warning that programs and history go', async () => {
    const restart = vi.fn(async () => ({}));
    const leaf = pane();
    await openPaneConfig(leaf, { restart });
    const warning = await choose('PowerShell');
    expect(warning.textContent).toMatch(/PowerShell/);
    expect(warning.textContent).toMatch(/running programs/i);
    expect(warning.textContent).toMatch(/history/i);
    expect(restart).not.toHaveBeenCalled();
    button(warning, 'Switch').click();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledWith('pwsh.exe', false));
    // Done: the panel goes, and the new shell's pane takes the keyboard (not the old terminal).
    expect(document.querySelector('.pane-config:not(.pane-config-closing)')).toBeNull();
    expect(leaf.terminal.focus).not.toHaveBeenCalled();
  });

  it('switches nothing when the warning is cancelled (its button, or Esc)', async () => {
    const restart = vi.fn(async () => ({}));
    await openPaneConfig(pane(), { restart });
    button(await choose('PowerShell'), 'Cancel').click();
    expect(panel().querySelector('.pane-config-confirm')).toBeNull();
    expect(shellButton().textContent).toBe('Command Prompt');
    const warning = await choose('PowerShell');
    const esc = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
    warning.dispatchEvent(esc);
    expect(panel().querySelector('.pane-config-confirm')).toBeNull();
    // The Esc was the warning's: Pane settings stay open.
    expect(document.querySelector('.pane-config')).not.toBeNull();
    expect(restart).not.toHaveBeenCalled();
  });

  it('offers to restart the pane\'s own shell, keeping its history', async () => {
    const restart = vi.fn(async () => ({}));
    await openPaneConfig(pane(), { restart });
    const warning = await choose('Command Prompt');
    expect(warning.textContent).toMatch(/Restart Command Prompt/);
    expect(warning.textContent).toMatch(/history is kept/i);
    button(warning, 'Restart').click();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledWith('cmd.exe', true));
  });

  it('counts the default shell as the first listed, for a pane with none set', async () => {
    const restart = vi.fn(async () => ({}));
    await openPaneConfig(pane(null), { restart });
    expect(shellButton().textContent).toBe('Command Prompt');
    button(await choose('Command Prompt'), 'Restart').click();
    await vi.waitFor(() => expect(restart).toHaveBeenCalledWith('cmd.exe', true));
  });

  it('keeps the starting folder and initial command it is given, for the next start', async () => {
    const leaf = pane();
    await openPaneConfig(leaf, { restart: vi.fn() });
    const [folder, command] = [...panel().querySelectorAll<HTMLInputElement>('input[type="text"]')];
    folder!.value = ' C:\\work ';
    folder!.dispatchEvent(new Event('change'));
    command!.value = 'dir';
    command!.dispatchEvent(new Event('change'));
    expect(leaf.startCwd).toBe('C:\\work');
    expect(leaf.initialCommand).toBe('dir');
  });

  it('warns, at a switch, that the starting folder and initial command set go to the new shell', async () => {
    const cases: [string | null, string | null, string | null][] = [
      ['C:\\x', 'npm run dev', 'This pane\'s starting folder (C:\\x) and initial command (npm run dev) will be used by the new shell'],
      ['C:\\x', null, 'This pane\'s starting folder (C:\\x) will be used by the new shell'],
      [null, 'npm run dev', 'This pane\'s initial command (npm run dev) will be used by the new shell'],
      [null, null, null],
    ];
    for (const [startCwd, initialCommand, said] of cases) {
      document.body.replaceChildren();
      await openPaneConfig({ ...pane(), startCwd, initialCommand }, { restart: vi.fn(async () => ({})) });
      const warning = await choose('PowerShell');
      const text = warning.querySelector('.pane-config-confirm-text')!.textContent!;
      // The warning of before stays.
      expect(text).toMatch(/^Running programs in this pane end, and its history is cleared\./);
      const extra = warning.querySelector('.pane-config-confirm-carried');
      if (said === null) {
        expect(extra).toBeNull();
      } else {
        expect(extra!.textContent).toContain(said);
        expect(extra!.textContent).toMatch(/clear (it|them) first/);
      }
    }
  });

  it('does not warn of them at a restart of the pane\'s own shell', async () => {
    await openPaneConfig({ ...pane(), startCwd: 'C:\\x', initialCommand: 'dir' }, { restart: vi.fn(async () => ({})) });
    const warning = await choose('Command Prompt');
    expect(warning.querySelector('.pane-config-confirm-carried')).toBeNull();
  });

  it('refocuses the pane when its shell could not be switched', async () => {
    const leaf = pane();
    await openPaneConfig(leaf, { restart: vi.fn(async () => null) });
    button(await choose('PowerShell'), 'Switch').click();
    await vi.waitFor(() => expect(leaf.terminal.focus).toHaveBeenCalled());
  });
});
