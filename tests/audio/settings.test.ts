import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { parseSettings } from '../../src/settings';
import { SettingsPanel } from '../../src/settings-panel';

describe('Window Audio Starts Muted (spec 4.4)', () => {
  it('is on by default', () => {
    expect(parseSettings('{}').windowAudioStartsMuted).toBe(true);
    expect(parseSettings('{"windowAudioStartsMuted":false}').windowAudioStartsMuted).toBe(false);
  });

  it('is the first item in Settings, and changing it saves it', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    const first = panel.element.querySelector('input[type="checkbox"]') as HTMLInputElement;
    expect(first.parentElement!.textContent).toContain('Window Audio Starts Muted');
    first.checked = false;
    first.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledWith('windowAudioStartsMuted', false);
  });
});
