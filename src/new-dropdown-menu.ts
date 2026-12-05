/**
 * The + and [+] lists as a native menu's items (native-menu.ts): the shells, a Templates section, for [+] a
 * Presets section, and a Delete submenu in place of the HTML list's × buttons. No section is there without
 * entries.
 */
import type { MenuItem } from './native-menu';

type Kind = 'shell' | 'template' | 'preset' | 'delete-template' | 'delete-preset';
const KINDS: readonly Kind[] = ['shell', 'template', 'preset', 'delete-template', 'delete-preset'];

/** The items for + (`tab`) or [+] (`window`, which lists the presets too). */
export function newDropdownItems(mode: 'tab' | 'window', shells: string[], templates: string[], presets: string[]): MenuItem[] {
  const items: MenuItem[] = shells.map((name) => ({ id: `shell:${name}`, label: name }));
  const shownPresets = mode === 'window' ? presets : [];
  const section = (title: string, kind: Kind, names: string[]) => {
    if (names.length === 0) return;
    items.push({ separator: true }, { label: title, header: true, enabled: false });
    for (const name of names) items.push({ id: `${kind}:${name}`, label: name });
  };
  section('Templates', 'template', templates);
  section('Presets', 'preset', shownPresets);
  const deletes: MenuItem[] = [
    ...templates.map((name) => ({ id: `delete-template:${name}`, label: `Template "${name}"` })),
    ...shownPresets.map((name) => ({ id: `delete-preset:${name}`, label: `Preset "${name}"` })),
  ];
  if (deletes.length > 0) items.push({ separator: true }, { label: 'Delete', submenu: deletes });
  return items;
}

/** What a chosen id of `newDropdownItems` means, or null for any other. */
export function parseChoice(id: string): { kind: Kind; name: string } | null {
  const colon = id.indexOf(':');
  if (colon < 0) return null;
  const kind = id.slice(0, colon) as Kind;
  return KINDS.includes(kind) ? { kind, name: id.slice(colon + 1) } : null;
}
