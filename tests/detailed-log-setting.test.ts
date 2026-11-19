import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { parseSettings } from '../src/settings';
import { SettingsPanel } from '../src/settings-panel';

describe('Detailed log (for bug reports)', () => {
  it('is off by default, and read only as a boolean', () => {
    expect(parseSettings('{}').detailedLog).toBe(false);
    expect(parseSettings('{"detailedLog":true}').detailedLog).toBe(true);
    expect(parseSettings('{"detailedLog":"yes"}').detailedLog).toBe(false);
  });

  it('is a checkbox in the panel that saves a change and shows the saved value', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    const box = panel.element.querySelector<HTMLInputElement>('input[data-setting="detailedLog"]')!;
    expect(box.type).toBe('checkbox');
    expect(box.parentElement!.textContent).toContain('Detailed log (for bug reports)');
    expect(box.parentElement!.nextElementSibling!.textContent).toContain('Applies at once');
    box.checked = true;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledWith('detailedLog', true);
    panel.loadValues({ ...parseSettings('{}'), detailedLog: true });
    expect(box.checked).toBe(true);
    panel.loadValues(parseSettings('{}'));
    expect(box.checked).toBe(false);
  });
});
