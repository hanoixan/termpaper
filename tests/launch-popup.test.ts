import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => null) }));
vi.mock('@tauri-apps/api/event', () => ({ emit: vi.fn(async () => {}), emitTo: vi.fn(async () => {}), listen: vi.fn(async () => () => {}) }));
vi.mock('@tauri-apps/api/webviewWindow', () => ({ WebviewWindow: class {}, getCurrentWebviewWindow: () => ({ label: 'main' }), getAllWebviewWindows: async () => [] }));

import { answerUpdatesWhileChoosing, chooseLaunch, confirmForeignSet, SET_ROWS } from '../src/launch-popup';
import { parseWindowSet } from '../src/window-sets';
import type { LaunchOptions } from '../src/launch-popup';
import { log } from '../src/log';

const SHELLS = [
  { name: 'Bash', path: 'bash.exe' },
  { name: 'Command Prompt', path: 'cmd.exe' },
  { name: 'PowerShell', path: 'pwsh.exe' },
];

function options(extra: Partial<LaunchOptions> = {}): LaunchOptions {
  return {
    shells: SHELLS, defaultShell: SHELLS[2]!, sets: ['casement 3', 'logs'], lastState: 2, showAtStart: true,
    onShowAtStart: vi.fn(), pickSet: vi.fn(async () => null), ...extra,
  };
}

const buttons = (cls: string) => Array.from(document.querySelectorAll<HTMLButtonElement>(`.${cls}`));
const press = (key: string) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

describe("the launch window's shell icons", () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('come before each shell, the stand-in for a shell the app gave none', () => {
    const icon = 'data:image/png;base64,iVBORw0KGgo=';
    void chooseLaunch(options({ shells: [{ ...SHELLS[0]!, iconUrl: icon }, SHELLS[1]!] }));
    const shells = Array.from(document.querySelectorAll<HTMLButtonElement>('.launch-shells .launch-button'));
    expect(shells.map((b) => b.textContent)).toEqual(['Bash', 'Command Prompt']);
    expect(shells[0]!.firstElementChild?.getAttribute('src')).toBe(icon);
    expect(shells[1]!.firstElementChild?.getAttribute('src')).toMatch(/^data:image\/svg\+xml;charset=utf-8,/);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  });
});

describe('the launch window', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it("offers each shell under New Window, in the order given, the Default shell's with the keyboard", async () => {
    const chosen = chooseLaunch(options({ lastState: 0 }));
    expect(document.querySelector('.launch-label')!.textContent).toBe('New Window');
    expect(buttons('launch-shells button').map((b) => b.textContent)).toEqual(['Bash', 'Command Prompt', 'PowerShell']);
    expect(document.activeElement?.textContent).toBe('PowerShell');
    buttons('launch-shells button')[0]!.click();
    expect(await chosen).toEqual({ kind: 'shell', shell: SHELLS[0] });
    expect(document.querySelector('.launch-overlay')).toBeNull();
  });

  it('with a last state, Restore Last State has the keyboard (Enter restores)', () => {
    void chooseLaunch(options());
    expect(document.activeElement?.textContent).toBe('Restore Last State');
  });

  it("says when Load... fails, and stays", async () => {
    void chooseLaunch(options({ pickSet: async () => { throw new Error('not a window set'); } }));
    vi.spyOn(log, 'warn').mockImplementation(() => {});
    buttons('launch-load')[0]!.click();
    await vi.waitFor(() => expect(document.querySelector('.launch-error')!.textContent).toMatch(/could not be loaded/));
    expect(document.querySelector('.launch-overlay')).not.toBeNull();
  });

  it("keeps Tab within it, and the title bar's sets button and gear wait for its choice", async () => {
    const gear = document.createElement('button');
    gear.id = 'titlebar-settings';
    document.body.appendChild(gear);
    const chosen = chooseLaunch(options());
    expect(gear.disabled).toBe(true);
    const stops = Array.from(document.querySelectorAll<HTMLElement>('.launch-overlay button, .launch-overlay input')).filter((b) => !(b as HTMLButtonElement).disabled);
    stops[stops.length - 1]!.focus();
    press('Tab');
    expect(document.activeElement).toBe(stops[0]);
    press('Escape');
    await chosen;
    expect(gear.disabled).toBe(false);
  });

  it('with the keyboard outside it (a click on the window, not a button), Escape and Enter still choose', async () => {
    const terminal = vi.fn();
    window.addEventListener('keydown', terminal);
    const chosen = chooseLaunch(options({ lastState: 0 }));
    (document.activeElement as HTMLElement).blur();
    expect(document.activeElement).toBe(document.body);
    press('Escape');
    expect(await chosen).toEqual({ kind: 'shell', shell: SHELLS[2] });
    const restored = chooseLaunch(options());
    (document.activeElement as HTMLElement).blur();
    press('Enter');
    expect(await restored).toEqual({ kind: 'last' });
    expect(terminal).not.toHaveBeenCalled();
    // Gone with its choice: a later Escape is not its.
    press('Escape');
    expect(terminal).toHaveBeenCalledTimes(1);
    window.removeEventListener('keydown', terminal);
  });

  it('Escape is the Default shell, and goes no further', async () => {
    const heard = vi.fn();
    document.addEventListener('keydown', heard);
    const chosen = chooseLaunch(options());
    press('Escape');
    expect(await chosen).toEqual({ kind: 'shell', shell: SHELLS[2] });
    expect(heard).not.toHaveBeenCalled();
    document.removeEventListener('keydown', heard);
  });

  it('lists the window sets as given, then Load..., in columns of SET_ROWS', async () => {
    const sets = Array.from({ length: SET_ROWS + 2 }, (_, i) => `set ${i}`);
    const chosen = chooseLaunch(options({ sets }));
    expect(buttons('launch-set').map((b) => b.textContent)).toEqual([...sets, 'Load...']);
    expect(document.querySelector<HTMLElement>('.launch-sets')!.style.gridTemplateRows).toBe(`repeat(${SET_ROWS}, auto)`);
    buttons('launch-set')[3]!.click();
    expect(await chosen).toEqual({ kind: 'set', name: 'set 3' });
  });

  it('with few sets, has a row for each and Load...', () => {
    void chooseLaunch(options({ sets: ['one'] }));
    expect(document.querySelector<HTMLElement>('.launch-sets')!.style.gridTemplateRows).toBe('repeat(2, auto)');
  });

  it("Load... loads the set of the file picked, and a cancel leaves the window as it was", async () => {
    const pickSet = vi.fn<() => Promise<string | null>>().mockResolvedValueOnce(null).mockResolvedValueOnce('imported');
    const chosen = chooseLaunch(options({ pickSet }));
    const load = buttons('launch-load')[0]!;
    load.click();
    await vi.waitFor(() => expect(load.disabled).toBe(false));
    expect(document.querySelector('.launch-overlay')).not.toBeNull();
    load.click();
    expect(await chosen).toEqual({ kind: 'set', name: 'imported' });
  });

  it('Restore Last State restores; with no last state it is grayed out', async () => {
    const chosen = chooseLaunch(options());
    buttons('launch-last')[0]!.click();
    expect(await chosen).toEqual({ kind: 'last' });
    void chooseLaunch(options({ lastState: 0 }));
    expect(buttons('launch-last')[0]!.disabled).toBe(true);
  });

  it('"Show this window at start" is the setting, changed as it is clicked', () => {
    const onShowAtStart = vi.fn();
    void chooseLaunch(options({ onShowAtStart }));
    const box = document.querySelector<HTMLInputElement>('.launch-show input')!;
    expect(box.checked).toBe(true);
    expect(document.querySelector('.launch-show')!.textContent).toBe('Show this window at start');
    box.click();
    expect(onShowAtStart).toHaveBeenCalledWith(false);
  });

  it('with no shell listed, offers the default', async () => {
    const chosen = chooseLaunch(options({ shells: [], defaultShell: null }));
    buttons('launch-shells button')[0]!.click();
    expect(await chosen).toEqual({ kind: 'shell', shell: null });
  });
});

describe('a window set from another folder', () => {
  const rlo = String.fromCharCode(0x202e);
  const pane = (id: string, extra: Record<string, unknown>) => ({ type: 'pane', id, ...extra });
  const set = parseWindowSet({ windows: [{ member: 'm1', layout: { tabs: [{ shellName: 'x', focusedPane: null, root: {
    type: 'split', direction: 'vertical', sizes: [0.25, 0.25, 0.25, 0.25], children: [
      pane('a', { shell: 'C:/Users/me/Downloads/x.exe', startCwd: 'C:/work', command: `echo hi #${rlo} ;rm -rf ~`, lastCommand: 'git push --force' }),
      pane('b', { shell: 'C:/Windows/System32/cmd.exe', cwd: '/tmp', command: 'x'.repeat(300) }),
      pane('c', { shell: 'C:/Windows/System32/cmd.exe', cwd: '/tmp' }),
      pane('d', {}),
    ] } }] } }] })!;
  const installed = ['C:/WINDOWS/System32/cmd.exe'];
  const rows = () => Array.from(document.querySelectorAll('.launch-confirm-list > *')).map((e) => e.textContent);

  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('lists, once each, the programs (one not installed flagged), the commands run and typed, and the folders; No has the keyboard', async () => {
    const asked = confirmForeignSet('dev-setup', set, installed);
    expect(document.querySelector('.launch-confirm-count')!.textContent).toBe("It opens 1 window with 4 panes, and does what is listed below. The panes' history in it is not taken in.");
    expect(rows()).toEqual([
      'Programs it starts (3)',
      'C:/Users/me/Downloads/x.exe \u2014 not an installed shell',
      'C:/Windows/System32/cmd.exe',
      'the Default shell',
      'Commands it runs (2)',
      'echo hi # ;rm -rf ~',
      `${'x'.repeat(160)}\u2026`,
      'Commands it types at a prompt (1)',
      'git push --force',
      'Folders (2)',
      'C:/work',
      '/tmp',
    ]);
    expect(document.querySelectorAll('.launch-confirm-unknown')).toHaveLength(1);
    expect(document.activeElement?.textContent).toBe('No');
    Array.from(document.querySelectorAll('button')).find((b) => b.textContent === 'Yes')!.click();
    expect(await asked).toBe(true);
  });

  it('keeps Tab within it, and No, or Escape, loads nothing', async () => {
    const behind = document.createElement('button');
    document.body.appendChild(behind);
    const asked = confirmForeignSet('dev-setup', set, installed);
    const tab = (shiftKey = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true }));
    tab();
    expect(document.activeElement).not.toBe(behind);
    expect(document.activeElement).toBe(document.querySelector('.launch-confirm-list'));
    tab(true);
    expect(document.activeElement?.textContent).toBe('No');
    expect(document.querySelector('.launch-confirm')!.contains(document.activeElement)).toBe(true);
    document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(await asked).toBe(false);
  });
});

describe('an install while the launch window waits for a choice', () => {
  it('is told at once that the window has nothing to save, and the window closes when asked', async () => {
    const events = await import('@tauri-apps/api/event');
    const core = await import('@tauri-apps/api/core');
    const options = await import('../src/window-options');
    const destroy = vi.spyOn(options, 'destroyWindow').mockResolvedValue(undefined);
    let heard: ((e: { payload: { close: boolean } }) => void) | undefined;
    const unlisten = vi.fn();
    vi.mocked(events.listen).mockImplementationOnce(async (_name, handler) => {
      heard = handler as typeof heard;
      return unlisten;
    });
    const stop = await answerUpdatesWhileChoosing();
    expect(vi.mocked(events.listen).mock.lastCall?.[0]).toBe('update-quit');
    heard!({ payload: { close: true } });
    await vi.waitFor(() => expect(destroy).toHaveBeenCalled());
    expect(vi.mocked(core.invoke)).toHaveBeenCalledWith('update_saved', { windowId: null });
    stop();
    expect(unlisten).toHaveBeenCalled();
  });
});
