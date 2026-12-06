import { invoke } from './invoke';
import { log } from './log';
import genericIconSvg from '../src-tauri/shells/icons/generic.svg?raw';

/**
 * A shell offered (list_shells: the shipped shells file and the user's, reference/designs/shell-config.md).
 * `path` is what a pane, a window set and Settings' Default shell keep for it: its command when it starts
 * as its program alone (as every shell did before shells files), else `command#id`.
 */
export interface ShellInfo {
  name: string;
  path: string;
  /** Its id in the shells files. */
  id?: string;
  /** The program it starts (its `path` without `#id`). */
  command?: string;
  /**
   * Its icon as a `data:` URL, read by the app from the file its shells file names (shell.rs
   * `icon_data_url`); null or absent for the generic icon.
   */
  iconUrl?: string | null;
}

/** The icon of a shell with none of its own, or whose icon cannot be read (src-tauri/shells/icons/generic.svg). */
export const GENERIC_SHELL_ICON = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(genericIconSvg.trim())}`;

/** What a shell's icon shows: its own, when the app gave one as a `data:` URL, else the generic one. */
export function shellIconUrl(shell: ShellInfo | null | undefined): string {
  const own = shell?.iconUrl;
  return typeof own === 'string' && /^data:image\/(svg\+xml|png)[;,]/.test(own) ? own : GENERIC_SHELL_ICON;
}

/**
 * A shell's icon as an image, decorative (the shell's name is beside it): `shellIconUrl`, and the generic
 * icon should the image not load.
 */
export function shellIcon(shell: ShellInfo | null | undefined, className = 'shell-icon'): HTMLImageElement {
  const img = document.createElement('img');
  img.className = className;
  img.alt = '';
  img.draggable = false;
  img.src = shellIconUrl(shell);
  img.addEventListener('error', () => { if (img.src !== GENERIC_SHELL_ICON) img.src = GENERIC_SHELL_ICON; }, { once: true });
  return img;
}

/** What shells_file_status says of the shells files: the user's file, and what was wrong with them. */
export interface ShellsFileStatus {
  userFile: string | null;
  userFileExists: boolean;
  shippedFile: string | null;
  problems: string[];
}

let shellsPromise: Promise<ShellInfo[]> | null = null;
const shellsListeners = new Set<() => void>();

/** The shells offered for new tabs and panes, fetched once per window until the shells files change. */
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

/** The shells files changed (or Settings' Shells file names another): listed afresh, and the listeners told. */
export function shellsChanged(): void {
  shellsPromise = null;
  for (const listener of shellsListeners) listener();
}

/** Calls `listener` whenever the shells may have changed (`shellsChanged`); a stop function. */
export function onShellsChanged(listener: () => void): () => void {
  shellsListeners.add(listener);
  return () => shellsListeners.delete(listener);
}

/** The shells files' state (shells_file_status); null when it could not be asked. */
export function shellsFileStatus(): Promise<ShellsFileStatus | null> {
  return invoke<ShellsFileStatus>('shells_file_status').then(
    (status) => (status && Array.isArray(status.problems) ? status : null),
    (err) => {
      log.warn('shell', "Could not read the shells files' state:", err);
      return null;
    },
  );
}

/** A shell reference's program: `command#id` without its `#id` (shell_config.rs `split_reference`). */
export function shellCommandOf(reference: string): string {
  const m = /^(.+)#[A-Za-z0-9._-]{1,64}$/.exec(reference);
  return m ? m[1]! : reference;
}

/**
 * The listed shell `reference` names: the one it is the reference of, else, for a plain path (stored
 * before its shell was changed in a shells file), the first whose program it is. Case is ignored, as
 * Windows does.
 */
export function findShell(shells: ShellInfo[], reference: string): ShellInfo | undefined {
  const want = reference.toLowerCase();
  const exact = shells.find((s) => s.path.toLowerCase() === want);
  if (exact || shellCommandOf(reference) !== reference) return exact;
  return shells.find((s) => (s.command ?? shellCommandOf(s.path)).toLowerCase() === want);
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
  const chosen = setting ? findShell(shells, setting) : undefined;
  return chosen ?? shells[0] ?? null;
}

/**
 * The picker's entries with `current` preselected. A null `current` means the
 * backend's default shell, which is the first entry. A path that isn't listed
 * (e.g. from `--shell`) is added at the top so it stays the default.
 */
export function pickerEntries(shells: ShellInfo[], current: string | null): { entries: ShellInfo[]; selected: number } {
  if (current === null) return { entries: shells, selected: 0 };
  const found = findShell(shells, current);
  if (found) return { entries: shells, selected: shells.indexOf(found) };
  const name = shellCommandOf(current).replace(/\\/g, '/').split('/').pop() || current;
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
      item.append(shellIcon(shell), shell.name);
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
