import { describe, expect, it, vi } from 'vitest';
import { appendAudioSection } from '../../src/audio/menu';

describe('the Mute Window Audio item (spec 4.4)', () => {
  it.each([[false, '  Mute Window Audio'], [true, '✓ Mute Window Audio']])('shows muted=%s as a checkbox, in a section of its own', (muted, label) => {
    const menu = document.createElement('div');
    appendAudioSection(menu, { ready: true, state: { muted, playingAudio: false }, setMuted: vi.fn(async () => {}) }, vi.fn());
    const [item, divider] = [...menu.children] as HTMLElement[];
    expect(item.getAttribute('role')).toBe('menuitemcheckbox');
    expect(item.getAttribute('aria-checked')).toBe(String(muted));
    expect(item.textContent).toBe(label);
    expect(divider.className).toBe('split-menu-divider');
  });

  it('toggles the window\'s mute and closes the menu', () => {
    const menu = document.createElement('div');
    const setMuted = vi.fn(async () => {});
    const hide = vi.fn();
    appendAudioSection(menu, { ready: true, state: { muted: false, playingAudio: false }, setMuted }, hide);
    (menu.firstElementChild as HTMLElement).click();
    expect(setMuted).toHaveBeenCalledWith(true);
    expect(hide).toHaveBeenCalled();
  });

  it("before the window's audio has started, shows the item disabled and unchecked, and a click only closes the menu", () => {
    const menu = document.createElement('div');
    const setMuted = vi.fn(async () => {});
    const hide = vi.fn();
    appendAudioSection(menu, { ready: false, state: { muted: false, playingAudio: false }, setMuted }, hide);
    const item = menu.firstElementChild as HTMLElement;
    expect(item.getAttribute('aria-disabled')).toBe('true');
    expect(item.getAttribute('aria-checked')).toBe('false');
    expect(item.textContent).toBe('  Mute Window Audio');
    item.click();
    expect(setMuted).not.toHaveBeenCalled();
    expect(hide).toHaveBeenCalled();
  });
});
