import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { parseSettings } from '../../src/settings';
import { SettingsPanel } from '../../src/settings-panel';

describe('Mute at window start (spec 4.4)', () => {
  it('is on by default', () => {
    expect(parseSettings('{}').windowAudioStartsMuted).toBe(true);
    expect(parseSettings('{"windowAudioStartsMuted":false}').windowAudioStartsMuted).toBe(false);
  });

  it('is the last item in Settings > Startup, and changing it saves it', () => {
    const changed = vi.fn();
    const panel = new SettingsPanel(changed);
    const boxes = panel.element.querySelectorAll<HTMLInputElement>('.settings-group[data-section="startup"] input[type="checkbox"]');
    const first = boxes[boxes.length - 1]!;
    expect(first.parentElement!.textContent).toContain('Mute at window start');
    first.checked = false;
    first.dispatchEvent(new Event('change'));
    expect(changed).toHaveBeenCalledWith('windowAudioStartsMuted', false);
  });
});
