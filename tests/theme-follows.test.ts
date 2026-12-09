import { describe, expect, it } from 'vitest';
import { themeNotFollowing, type ThemeReading } from '../src/dev-harness/theme-follows';

const light: ThemeReading = {
  bar: '#dfdbd2', button: 'rgb(60, 60, 60)', background: 'rgb(239, 241, 245)', scheme: '#eff1f5',
  chromeSet: false, platform: '#dfdbd2', windows: false,
};
const dark: ThemeReading = {
  bar: '#181825', button: 'rgb(200, 200, 200)', background: 'rgb(30, 30, 46)', scheme: '#1e1e2e',
  chromeSet: false, platform: null, windows: false,
};

describe('ui.theme: the chrome and background follow Light and Dark', () => {
  it('passes where the bar, a window button and the background each change', () => {
    expect(themeNotFollowing(dark, light)).toEqual([]);
  });

  it('fails a strip left in the desktop\'s colour in the other mode (the WSL fault)', () => {
    // Dark forced on a light Yaru desktop: the strip, its buttons and the background stayed as in Light.
    const stuck: ThemeReading = { ...light, scheme: dark.scheme };
    expect(themeNotFollowing(stuck, light)).toEqual(['bar', 'button', 'background']);
    // Only the strip: the bar and button.
    expect(themeNotFollowing({ ...dark, bar: light.bar, button: light.button, platform: light.platform }, light)).toEqual(['bar', 'button']);
  });

  it('does not ask the strip to change under Window chrome color, nor the background under one scheme', () => {
    expect(themeNotFollowing({ ...dark, bar: light.bar, button: light.button, chromeSet: true }, { ...light, chromeSet: true })).toEqual([]);
    expect(themeNotFollowing({ ...dark, background: light.background, scheme: light.scheme }, light)).toEqual([]);
  });

  it('lets Windows give one title bar colour for both modes, but nowhere else', () => {
    const accent = { bar: '#0078d4', button: 'rgb(255, 255, 255)', platform: '#0078d4' };
    expect(themeNotFollowing({ ...dark, ...accent, windows: true }, { ...light, ...accent, windows: true })).toEqual([]);
    expect(themeNotFollowing({ ...dark, ...accent }, { ...light, ...accent })).toEqual(['bar', 'button']);
  });

  it('counts a part it could not read as not following', () => {
    expect(themeNotFollowing({ ...dark, bar: null }, light)).toEqual(['bar']);
  });
});
