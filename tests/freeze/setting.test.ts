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

  it('is in Settings > Page Content after Allow Page Content, with its two methods, and saves a change', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    const selects = [...panel.element.querySelectorAll('.settings-group[data-section="page-content"] select')];
    expect(selects).toHaveLength(2);
    const last = selects[1] as HTMLSelectElement;
    expect(last.parentElement!.textContent).toContain('Frozen Content Capture');
    expect(selects[0]!.parentElement!.textContent).toContain('Allow Page Content');
    expect([...last.options].map((o) => [o.value, o.textContent])).toEqual([['page', 'Page render'], ['screen', 'Screen capture']]);
    last.value = 'screen';
    last.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledWith('frozenContentCapture', 'screen');
    panel.loadValues({ ...parseSettings('{}'), frozenContentCapture: 'screen' });
    expect(last.value).toBe('screen');
  });
});
