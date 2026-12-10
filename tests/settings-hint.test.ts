import { describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn(async () => []) }));

import { SettingsPanel } from '../src/settings-panel';

describe('Allow Page Content (RFC 11)', () => {
  it('is a list of Ask First, Always and Ignore, and says under it, in short, what each lets output do', () => {
    const panel = new SettingsPanel(vi.fn());
    const label = [...panel.element.querySelectorAll('span')].find((s) => s.textContent === 'Allow Page Content')!;
    const row = label.closest('div')!;
    const select = row.querySelector('select')!;
    expect([...select.options].map((o) => [o.value, o.textContent])).toEqual([['ask', 'Ask First'], ['always', 'Always'], ['ignore', 'Ignore']]);
    const hint = row.nextElementSibling as HTMLElement;
    expect(hint.textContent).toMatch(/^Ask First: a program asks when it first sends page content, once each time it runs\. Always: .+\. Ignore: .+\.$/);
    expect(panel.element.textContent).not.toContain('Always allow content from programs');
  });
});

describe('the Open Settings key (window/actions.ts: openOrSearch)', () => {
  it('opens Settings, and pressed again leaves it open with the keyboard in its search, to type in: only Esc closes it', () => {
    const panel = new SettingsPanel(vi.fn());
    document.body.appendChild(panel.element);
    panel.openOrSearch();
    expect(panel.element.classList.contains('settings-panel-open')).toBe(true);
    panel.openOrSearch();
    expect(panel.element.classList.contains('settings-panel-open')).toBe(true);
    const search = panel.element.querySelector<HTMLInputElement>('.settings-search')!;
    expect(document.activeElement).toBe(search);
    // To type in (settings-keynav.ts): the first Esc gives back its selection, the second closes Settings.
    expect(search.dataset.keynav).toBe('typing');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(panel.element.classList.contains('settings-panel-open')).toBe(true);
    expect(search.dataset.keynav).toBe('selected');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    expect(panel.element.classList.contains('settings-panel-open')).toBe(false);
    panel.element.remove();
  });
});
