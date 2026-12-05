/** The + and [+] lists as a native menu's items. */
import { describe, expect, it } from 'vitest';
import { newDropdownItems, parseChoice } from '../src/new-dropdown-menu';

const labels = (items: ReturnType<typeof newDropdownItems>) => items.map((i) => (i.separator ? '—sep—' : i.label));

describe('the new tab dropdown as native menu items', () => {
  it('tab mode lists shells, then a Templates header and templates, no presets', () => {
    const items = newDropdownItems('tab', ['zsh', 'bash'], ['dev'], ['work']);
    expect(labels(items)).toEqual(['zsh', 'bash', '—sep—', 'Templates', 'dev', '—sep—', 'Delete']);
    expect(items[3]).toMatchObject({ label: 'Templates', header: true, enabled: false });
    expect(items[6]!.submenu).toEqual([{ id: 'delete-template:dev', label: 'Template "dev"' }]);
    expect(JSON.stringify(items)).not.toContain('preset:');
  });

  it('window mode adds Presets after Templates', () => {
    const items = newDropdownItems('window', ['zsh', 'bash'], ['dev'], ['work']);
    expect(labels(items)).toEqual(['zsh', 'bash', '—sep—', 'Templates', 'dev', '—sep—', 'Presets', 'work', '—sep—', 'Delete']);
    expect(items[6]).toMatchObject({ label: 'Presets', header: true });
    expect(items[7]).toEqual({ id: 'preset:work', label: 'work' });
    expect(items[9]!.submenu).toEqual([
      { id: 'delete-template:dev', label: 'Template "dev"' },
      { id: 'delete-preset:work', label: 'Preset "work"' },
    ]);
  });

  it('no saved items: shells only, no separator, headers or Delete', () => {
    expect(newDropdownItems('window', ['zsh'], [], [])).toEqual([{ id: 'shell:zsh', label: 'zsh' }]);
  });

  it('presets alone in tab mode leave no Delete submenu', () => {
    expect(newDropdownItems('tab', ['zsh'], [], ['work'])).toEqual([{ id: 'shell:zsh', label: 'zsh' }]);
  });

  it('parseChoice round-trips names with colons', () => {
    expect(parseChoice('template:a:b')).toEqual({ kind: 'template', name: 'a:b' });
    expect(parseChoice('delete-preset:x')).toEqual({ kind: 'delete-preset', name: 'x' });
    expect(parseChoice('nope')).toBeNull();
    expect(parseChoice('other:x')).toBeNull();
  });
});
