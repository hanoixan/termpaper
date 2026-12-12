import { afterEach, describe, expect, it, vi } from 'vitest';

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (cmd: string, args?: { name?: string }): Promise<unknown> => {
    if (cmd !== 'license_text') return [];
    return args?.name === 'THIRD_PARTY_LICENSES.md' ? null : `text of ${args?.name}`;
  }),
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke }));

import { SettingsPanel } from '../src/settings-panel';
import { parseSettings } from '../src/settings';
import { LICENSE_FILES } from '../src/settings-sections/about';
import { SettingsToc } from '../src/settings-toc';

const made: SettingsPanel[] = [];
afterEach(() => {
  for (const p of made.splice(0)) p.element.remove();
});

function panel(): SettingsPanel {
  const p = new SettingsPanel(vi.fn());
  made.push(p);
  p.loadValues(parseSettings('{}'));
  document.body.appendChild(p.element);
  return p;
}

const settle = () => new Promise<void>((r) => setTimeout(r, 0));

describe("Settings' About Termpaper section", () => {
  it('is the last section (no experimental flags declared), with the version, the copyright and the license', () => {
    const p = panel();
    const groups = [...p.element.querySelectorAll<HTMLElement>('.settings-group')];
    const about = groups[groups.length - 1]!;
    expect(about.dataset.section).toBe('about');
    expect(about.querySelector('.settings-group-heading')!.textContent).toBe('About Termpaper');
    expect(about.textContent).toContain(`Termpaper ${__APP_VERSION__}`);
    expect(about.textContent).toContain('Copyright 2026 Sean Dunn');
    expect(about.textContent).toContain('MIT OR Apache-2.0');
  });

  it('shows each license file at a press of its button, and hides it at a second', async () => {
    const p = panel();
    const buttons = [...p.element.querySelectorAll<HTMLButtonElement>('.settings-about-files button')];
    expect(buttons.map((b) => b.textContent)).toEqual(LICENSE_FILES.map(([, label]) => label));
    const shown = p.element.querySelector<HTMLElement>('.settings-about-text')!;
    expect(shown.hidden).toBe(true);
    buttons[0]!.click();
    await settle();
    expect(invoke).toHaveBeenCalledWith('license_text', { name: 'MIT.txt' });
    expect(shown.hidden).toBe(false);
    expect(shown.textContent).toBe('text of MIT.txt');
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('true');
    buttons[2]!.click();
    await settle();
    expect(shown.textContent).toBe('text of THIRD_PARTY_NOTICES.md');
    expect(buttons[0]!.getAttribute('aria-pressed')).toBe('false');
    buttons[2]!.click();
    expect(shown.hidden).toBe(true);
    // The generated file, which a development build has not.
    buttons[3]!.click();
    await settle();
    expect(shown.textContent).toContain('not in this build');
  });

  it('is where the menu bar\'s About Termpaper opens Settings, a search cleared', () => {
    const p = panel();
    const search = p.element.querySelector<HTMLInputElement>('.settings-search')!;
    search.value = 'opacity';
    p.applySearch('opacity');
    // Where the section lands is the table of contents' (settings-toc.test.ts lays it out); jsdom has no layout.
    const show = vi.spyOn(SettingsToc.prototype, 'show');
    p.openAbout();
    expect(p.element.classList.contains('settings-panel-open')).toBe(true);
    expect(search.value).toBe('');
    expect(show).toHaveBeenCalledWith('about');
    show.mockRestore();
  });
});
