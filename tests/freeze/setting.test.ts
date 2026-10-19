import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { parseSettings } from '../../src/settings';
import { SettingsPanel } from '../../src/settings-panel';

describe('Frozen Content Capture (spec 2.6)', () => {
  it('is page render by default, keeps screen capture, and reads anything else as page render', () => {
    expect(parseSettings('{}').frozenContentCapture).toBe('page');
    expect(parseSettings('{"frozenContentCapture":"screen"}').frozenContentCapture).toBe('screen');
    expect(parseSettings('{"frozenContentCapture":"gpu"}').frozenContentCapture).toBe('page');
  });

  it('is the last setting', () => {
    const keys = Object.keys(parseSettings('{}'));
    expect(keys[keys.length - 1]).toBe('frozenContentCapture');
  });

  it('is the last control in the panel, with its two methods, and saves a change', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    const selects = [...panel.element.querySelectorAll('select')];
    const last = selects[selects.length - 1];
    expect(last.parentElement!.textContent).toContain('Frozen Content Capture');
    expect([...last.options].map((o) => [o.value, o.textContent])).toEqual([['page', 'Page render'], ['screen', 'Screen capture']]);
    const controls = [...panel.element.querySelectorAll('input, select')];
    expect(controls[controls.length - 1]).toBe(last);
    last.value = 'screen';
    last.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledWith('frozenContentCapture', 'screen');
    panel.loadValues({ ...parseSettings('{}'), frozenContentCapture: 'screen' });
    expect(last.value).toBe('screen');
  });
});
