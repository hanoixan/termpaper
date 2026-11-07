import { invoke } from './invoke';
import { log } from './log';

export interface ShellInfo {
  name: string;
  path: string;
}

let shellsPromise: Promise<ShellInfo[]> | null = null;

/** The shells offered for new tabs and panes, fetched once per window. */
export function listShells(): Promise<ShellInfo[]> {
  if (!shellsPromise) {
    shellsPromise = invoke<ShellInfo[]>('list_shells').catch((err) => {
      log.warn('shell', 'Could not list shells:', err);
      shellsPromise = null;
      return [];
    });
  }
  return shellsPromise;
}

/** The shells in alphabetical order of their names, as the launch window and Settings list them. */
export function shellsByName(shells: ShellInfo[]): ShellInfo[] {
  return [...shells].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
}

/**
 * The shell a new window starts in: Settings' Default shell (`setting`, a path) when it is one of
 * `shells`, else the first listed (the app's own default); null with none listed.
 */
export function defaultShellOf(shells: ShellInfo[], setting: string): ShellInfo | null {
  const chosen = setting ? shells.find((s) => s.path.toLowerCase() === setting.toLowerCase()) : undefined;
  return chosen ?? shells[0] ?? null;
}

/**
 * The picker's entries with `current` preselected. A null `current` means the
 * backend's default shell, which is the first entry. A path that isn't listed
 * (e.g. from `--shell`) is added at the top so it stays the default.
 */
export function pickerEntries(shells: ShellInfo[], current: string | null): { entries: ShellInfo[]; selected: number } {
  if (current === null) return { entries: shells, selected: 0 };
  const idx = shells.findIndex((s) => s.path.toLowerCase() === current.toLowerCase());
  if (idx !== -1) return { entries: shells, selected: idx };
  const name = current.replace(/\\/g, '/').split('/').pop() || current;
  return { entries: [{ name, path: current }, ...shells], selected: 0 };
}

/**
 * Show a keyboard-driven shell list centred in `host` and resolve with the
 * chosen shell, or null if dismissed with Escape or a click elsewhere.
 */
export function pickShell(host: HTMLElement, shells: ShellInfo[], current: string | null, title: string): Promise<ShellInfo | null> {
  const { entries, selected: initial } = pickerEntries(shells, current);
  return new Promise((resolve) => {
    const picker = document.createElement('div');
    picker.className = 'shell-picker';
    picker.tabIndex = -1;

    const heading = document.createElement('div');
    heading.className = 'shell-picker-title';
    heading.textContent = title;
    picker.appendChild(heading);

    let selected = initial;
    const items = entries.map((shell, i) => {
      const item = document.createElement('button');
      item.className = 'dropdown-item';
      item.tabIndex = -1;
      item.textContent = shell.name;
      item.addEventListener('mousedown', (e) => e.preventDefault());
      item.addEventListener('click', () => finish(shell));
      item.addEventListener('mouseenter', () => select(i));
      picker.appendChild(item);
      return item;
    });

    function select(i: number): void {
      selected = (i + items.length) % items.length;
      items.forEach((item, j) => item.classList.toggle('dropdown-item-focused', j === selected));
    }

    function finish(choice: ShellInfo | null): void {
      document.removeEventListener('mousedown', onOutside, true);
      picker.remove();
      resolve(choice);
    }

    function onOutside(e: MouseEvent): void {
      if (!picker.contains(e.target as Node)) finish(null);
    }

    picker.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'ArrowDown') { e.preventDefault(); select(selected + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); select(selected - 1); }
      else if (e.key === 'Enter') { e.preventDefault(); finish(entries[selected] ?? null); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(null); }
    });
    picker.addEventListener('keyup', (e) => e.stopPropagation());

    select(initial);
    host.appendChild(picker);
    document.addEventListener('mousedown', onOutside, true);
    picker.focus();
  });
}
