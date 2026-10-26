import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { applyColorOverrides, parseSettings } from '../src/settings';

const none = { temperature: 0, saturation: 0, brightness: 0, contrast: 0 };

describe('the colour overrides', () => {
  it('leave a colour as it is at their defaults', () => {
    for (const hex of ['#cd0000', '#1e1e2e', '#ffffff', '#5c5cff']) expect(applyColorOverrides(hex, none)).toBe(hex);
  });

  it('take saturation away below 0, to grey at -100', () => {
    expect(applyColorOverrides('#cd0000', { ...none, saturation: -100 })).toBe('#cdcdcd');
    // Half of it at -50: the red channel keeps its value, the others come halfway up to it.
    expect(applyColorOverrides('#cd0000', { ...none, saturation: -50 })).toBe('#cd6767');
  });

  it('add saturation above 0 as before (a stored 0..100 keeps its meaning)', () => {
    // #cd6767 is half saturated: +100 makes it fully so, +50 three quarters.
    expect(applyColorOverrides('#cd6767', { ...none, saturation: 100 })).toBe('#cd0000');
    expect(applyColorOverrides('#cd6767', { ...none, saturation: 50 })).toBe('#cd3434');
  });

  it('spread or gather the channels around the middle with contrast', () => {
    expect(applyColorOverrides('#c0c0c0', { ...none, contrast: -100 })).toBe('#808080');
    expect(applyColorOverrides('#000000', { ...none, contrast: -100 })).toBe('#808080');
    expect(applyColorOverrides('#a04060', { ...none, contrast: 100 })).toBe('#c00040');
    expect(applyColorOverrides('#c0c0c0', { ...none, contrast: 100 })).toBe('#ffffff');
    expect(applyColorOverrides('#a04060', { ...none, contrast: -50 })).toBe('#906070');
  });
});

describe('a hand-edited override out of its range', () => {
  it('counts as its nearest end', () => {
    const at = (o: Partial<typeof none>) => applyColorOverrides('#a04060', { ...none, ...o });
    expect(at({ saturation: -250 })).toBe(at({ saturation: -100 }));
    expect(at({ saturation: 400 })).toBe(at({ saturation: 100 }));
    expect(at({ contrast: 300 })).toBe(at({ contrast: 100 }));
    expect(at({ contrast: -300 })).toBe(at({ contrast: -100 }));
    expect(at({ brightness: -50 })).toBe(at({ brightness: 0 }));
    expect(at({ temperature: 3 })).toBe(at({ temperature: 1 }));
  });
});

describe('the colour override settings', () => {
  it('default to none, contrast included', () => {
    const s = parseSettings('{}');
    expect([s.overrideTemperature, s.overrideSaturation, s.overrideBrightness, s.overrideContrast]).toEqual([0, 0, 0, 0]);
    expect(parseSettings('{"overrideSaturation": -40, "overrideContrast": 25}')).toMatchObject({ overrideSaturation: -40, overrideContrast: 25 });
  });
});
