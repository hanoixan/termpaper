/**
 * The + and [+] lists as a native menu's items (native-menu.ts): the shells, a Templates section, for [+] a
 * Presets section, and a Delete submenu in place of the HTML list's × buttons. No section is there without
 * entries.
 */
import type { MenuItem } from './native-menu';
import { shellIcon, type ShellInfo } from './shell-picker';

type Kind = 'shell' | 'template' | 'preset' | 'delete-template' | 'delete-preset';
const KINDS: readonly Kind[] = ['shell', 'template', 'preset', 'delete-template', 'delete-preset'];

/** Under the shells while the shells files have problems (shells_file_status): Settings says what they are. @internal Exported for its tests. */
export const SHELLS_NOTICE = 'Shells file has problems (see Settings)';

/**
 * The items for + (`tab`) or [+] (`window`, which lists the presets too). `shellsNotice`: the shells files
 * have problems, said under the shells.
 */
export function newDropdownItems(
  mode: 'tab' | 'window', shells: string[], templates: string[], presets: string[], shellsNotice = false,
): MenuItem[] {
  const items: MenuItem[] = shells.map((name) => ({ id: `shell:${name}`, label: name }));
  if (shellsNotice) items.push({ label: SHELLS_NOTICE, enabled: false });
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

/**
 * The shells at the top of the HTML + and [+] list, in place of those it had (the shells files changed),
 * and under them the problems notice when `problems` has any (each in its tooltip). A click chooses a shell.
 */
export function renderShellItems<S extends ShellInfo>(
  dropdown: HTMLElement, shells: readonly S[], problems: readonly string[], choose: (shell: S) => void,
): void {
  dropdown.querySelectorAll('.shell-item').forEach((el) => el.remove());
  const before = dropdown.firstChild;
  for (const shell of shells) {
    const item = document.createElement('button');
    item.className = 'dropdown-item shell-item';
    item.append(shellIcon(shell), shell.name);
    item.addEventListener('click', () => choose(shell));
    dropdown.insertBefore(item, before);
  }
  if (problems.length > 0) {
    const notice = document.createElement('div');
    notice.className = 'dropdown-section shell-item shells-notice';
    notice.textContent = SHELLS_NOTICE;
    notice.title = problems.join('\n');
    dropdown.insertBefore(notice, before);
  }
}
