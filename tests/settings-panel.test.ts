import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';

const settings = () => parseSettings('{}');
/** The nearest element around a setting's label that holds its control. */
function rowOf(panel: SettingsPanel, label: string): HTMLElement {
  let el = [...panel.element.querySelectorAll('span, div')].find((e) => e.children.length === 0 && e.textContent === label)!.parentElement!;
  while (!el.querySelector('input, select')) el = el.parentElement!;
  return el;
}

describe('the Settings panel', () => {
  it('shows each setting\'s value, drop-down lists included', () => {
    const panel = new SettingsPanel(vi.fn());
    panel.loadValues({ ...settings(), spawnBehavior: 'newTab', frozenContentCapture: 'screen', fontSize: 20, showTabActivity: false });
    expect(rowOf(panel, 'Spawn behavior').querySelector('select')!.value).toBe('newTab');
    expect(rowOf(panel, 'Frozen Content Capture').querySelector('select')!.value).toBe('screen');
    expect(rowOf(panel, 'Font size').querySelector<HTMLInputElement>('input')!.value).toBe('20');
    expect(rowOf(panel, 'Show tab activity').querySelector<HTMLInputElement>('input')!.checked).toBe(false);
  });

  it('reports each change with its setting and a value of its type', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    panel.loadValues(settings());
    const select = rowOf(panel, 'Frozen Content Capture').querySelector('select')!;
    select.value = 'screen';
    select.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('frozenContentCapture', 'screen');
    const box = rowOf(panel, 'Show tab activity').querySelector<HTMLInputElement>('input')!;
    box.checked = false;
    box.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenLastCalledWith('showTabActivity', false);
    const temperature = rowOf(panel, 'Temperature').querySelector<HTMLInputElement>('input')!;
    temperature.value = '50';
    temperature.dispatchEvent(new Event('input'));
    expect(changed).toHaveBeenLastCalledWith('overrideTemperature', 0.5);
  });

  it('leaves Window opacity out where the window cannot be made see-through (Linux with no compositor)', () => {
    const shown = new SettingsPanel(vi.fn());
    expect(shown.element.textContent).toContain('Window opacity');
    const hidden = new SettingsPanel(vi.fn(), { windowOpacity: false });
    hidden.loadValues(settings());
    expect(hidden.element.textContent).not.toContain('Window opacity');
    // Its section goes with it: no two separators in a row.
    const body = hidden.element.querySelector('.settings-body')!;
    const seps = [...body.children].map((el) => el.classList.contains('settings-separator'));
    expect(seps.some((sep, i) => sep && seps[i + 1])).toBe(false);
  });
});

describe('parseSettings', () => {
  it('takes a known setting only with its default\'s type', () => {
    const s = parseSettings(JSON.stringify({ fontSize: 18, showTabActivity: 'yes', spawnBehavior: 'newTab', unknown: 1 }));
    expect(s.fontSize).toBe(18);
    expect(s.showTabActivity).toBe(true);
    expect(s.spawnBehavior).toBe('newTab');
    expect('unknown' in s).toBe(false);
  });
});
