import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { applyColorOverrides, parseSettings } from '../src/settings';

const none = { temperature: 0, saturation: 0, brightness: 50, contrast: 0 };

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

describe('brightness', () => {
  it('is normal at 50, darkens toward black below (black at 0), and brightens above as the old 1..100 did', () => {
    expect(applyColorOverrides('#a04060', { ...none, brightness: 0 })).toBe('#000000');
    expect(applyColorOverrides('#a04060', { ...none, brightness: 25 })).toBe('#502030');
    expect(applyColorOverrides('#a04060', { ...none, brightness: 50 })).toBe('#a04060');
    // 51..100 as the old 1..100: 75 is the old 50 (V halfway to 1), 100 the old 100 (V at 1).
    expect(applyColorOverrides('#a04060', { ...none, brightness: 75 })).toBe(applyColorOverrides('#a04060', { ...none, brightness: 50 + 50 / 2 }));
    expect(applyColorOverrides('#800000', { ...none, brightness: 75 })).toBe('#c00000');
    expect(applyColorOverrides('#800000', { ...none, brightness: 100 })).toBe('#ff0000');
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
    expect(at({ brightness: 250 })).toBe(at({ brightness: 100 }));
    expect(at({ temperature: 3 })).toBe(at({ temperature: 1 }));
  });
});

describe('a brightness saved before 50 was normal', () => {
  it('keeps its look: the old v (0..100, 0 normal) is 50 + v/2', () => {
    expect(parseSettings('{"overrideBrightness": 0}').overrideBrightnessLevel).toBe(50);
    expect(parseSettings('{"overrideBrightness": 40}').overrideBrightnessLevel).toBe(70);
    expect(parseSettings('{"overrideBrightness": 100}').overrideBrightnessLevel).toBe(100);
  });

  it('is moved once: the new setting, once there, is taken as it is, and the old key is not kept', () => {
    const s = parseSettings('{"overrideBrightness": 40, "overrideBrightnessLevel": 20}');
    expect(s.overrideBrightnessLevel).toBe(20);
    expect('overrideBrightness' in s).toBe(false);
    // What is saved reads back the same: the move happens once.
    const again = parseSettings(JSON.stringify(parseSettings('{"overrideBrightness": 40}')));
    expect(again.overrideBrightnessLevel).toBe(70);
  });
});

describe('the colour override settings', () => {
  it('default to none, contrast included', () => {
    const s = parseSettings('{}');
    expect([s.overrideTemperature, s.overrideSaturation, s.overrideBrightnessLevel, s.overrideContrast]).toEqual([0, 0, 50, 0]);
    expect(parseSettings('{"overrideSaturation": -40, "overrideContrast": 25}')).toMatchObject({ overrideSaturation: -40, overrideContrast: 25 });
  });
});

describe('the overrides as the terminals\' colour transform', () => {
  it('is none at the defaults, the same function while they stay, and a new one when they change', async () => {
    const { terminalColorTransform, updateSetting, computeTerminalTheme, shownBackgroundColor, getSettings } = await import('../src/settings');
    updateSetting('overrideSaturation', 0);
    expect(terminalColorTransform()).toBeUndefined();
    expect(shownBackgroundColor()).toBe(getSettings().backgroundColor);
    updateSetting('overrideSaturation', -60);
    const transform = terminalColorTransform();
    expect(transform).toBeDefined();
    expect(terminalColorTransform()).toBe(transform);
    // As applyColorOverrides, on numbers: true colour, the palette and the background alike.
    const want = applyColorOverrides('#c87828', { ...none, saturation: -60 });
    expect(`#${transform!(0xc87828).toString(16).padStart(6, '0')}`).toBe(want);
    expect(shownBackgroundColor()).toBe(applyColorOverrides(getSettings().backgroundColor, { ...none, saturation: -60 }));
    // The theme is the colours as chosen: the overrides are the transform's, so a change of them
    // leaves the theme (and the colours a program set) as they are.
    expect(computeTerminalTheme().red).toBe('#cd0000');
    expect(computeTerminalTheme().foreground).toBe(getSettings().defaultTextColor);
    updateSetting('overrideSaturation', 30);
    expect(terminalColorTransform()).not.toBe(transform);
    updateSetting('overrideSaturation', 0);
  });
});
