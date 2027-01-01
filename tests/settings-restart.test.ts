import { beforeEach, describe, expect, it, vi } from 'vitest';

const invoke = vi.fn(async (_cmd: string, _args?: unknown): Promise<unknown> => []);
vi.mock('@tauri-apps/api/core', () => ({ invoke: (cmd: string, args?: unknown) => invoke(cmd, args) }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';

const settings = () => parseSettings('{}');

function panel(opts: Partial<ConstructorParameters<typeof SettingsPanel>[1]> = {}): SettingsPanel {
  const p = new SettingsPanel(vi.fn(), { windowOpacity: true, ...opts });
  document.body.appendChild(p.element);
  p.loadValues(settings());
  return p;
}

function startupGroup(p: SettingsPanel): HTMLElement {
  return p.element.querySelector<HTMLElement>('.settings-group[data-section="startup"]')!;
}

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async () => []);
  document.body.innerHTML = '';
});

describe('Restart Termpaper', () => {
  it('ends Settings > Startup with a Restart Termpaper button', () => {
    const p = panel();
    const button = p.element.querySelector<HTMLButtonElement>('#settings-restart-button');
    expect(button?.textContent).toBe('Restart Termpaper');
    const rows = [...startupGroup(p).querySelectorAll('.settings-row')];
    expect(rows[rows.length - 1]!.contains(button)).toBe(true);
  });

  it('invokes app_restart, and is disabled until a failure, whose reason it shows', async () => {
    let fail!: (why: string) => void;
    invoke.mockImplementation((cmd: string) => (cmd === 'app_restart' ? new Promise((_, reject) => { fail = reject; }) : Promise.resolve([])));
    const p = panel();
    const button = p.element.querySelector<HTMLButtonElement>('#settings-restart-button')!;
    button.click();
    expect(invoke).toHaveBeenCalledWith('app_restart', undefined);
    expect(button.disabled).toBe(true);
    fail('boom');
    await vi.waitFor(() => expect(button.disabled).toBe(false));
    expect(p.element.querySelector('#settings-restart-row')!.textContent).toContain('boom');
  });

  it('is linked from Window frame\'s next-start note, which reveals it without pressing it', () => {
    const p = panel({ systemFrame: false });
    p.loadValues({ ...settings(), windowFrame: 'system' });
    const link = [...p.element.querySelectorAll<HTMLButtonElement>('.settings-link')].find((b) => b.textContent === 'Restart Termpaper');
    expect(link).toBeDefined();
    link!.click();
    expect(document.activeElement?.id).toBe('settings-restart-button');
    expect(invoke).not.toHaveBeenCalledWith('app_restart', undefined);
  });
});

describe('Focused pane min width and height', () => {
  it('are gone from Settings', () => {
    const p = panel();
    expect(p.element.textContent).not.toContain('Focused pane min');
  });

  it('a settings file that has them still loads, without them', () => {
    const loaded = parseSettings('{"focusMinWidth": 30, "focusMinHeight": 40, "fontSize": 15}') as unknown as Record<string, unknown>;
    expect(loaded.fontSize).toBe(15);
    expect('focusMinWidth' in loaded).toBe(false);
    expect('focusMinHeight' in loaded).toBe(false);
  });
});
