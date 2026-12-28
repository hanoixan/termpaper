/**
 * The shells offered for new tabs and panes: listing them (the app's list_shells), their icons, finding the
 * one a saved reference names, and the keyboard-driven list a pane's shell is picked from.
 */
import { invoke } from './invoke';
import { log } from './log';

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
   * Its icon as a `data:` URL, read by the app from the file its shells file names, else from the one the
   * app made for it from its name (shell.rs `icon_data_url`, shell_icon.rs); null or absent when neither
   * could be read.
   */
  iconUrl?: string | null;
  /** The heading it is listed under (`SSH` for an SSH host), absent for the plain list. */
  group?: string | null;
  /** An SSH host's name, and its options: prompt marks (null until asked) and a tmux session per pane. */
  sshHost?: string | null;
  sshMarks?: boolean | null;
  sshTmux?: boolean | null;
}

/**
 * A stand-in, only for what has no icon from the app: an image that does not load, a shell the app did not
 * list (a path from `--shell`), or one whose icon could not be read or written. Every listed shell has one
 * of its own, or one the app made from its name (shell_icon.rs).
 */
const FALLBACK_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><rect x="0.5" y="1.5" width="15" height="13" rx="2.5" fill="#3b3f4c" stroke="#8a90a2"/><path d="M4 5.5 6.5 8 4 10.5" fill="none" stroke="#e6e9ef" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 11h4" stroke="#e6e9ef" stroke-width="1.5" stroke-linecap="round"/></svg>';
/** @internal Exported for its tests. */
export const FALLBACK_SHELL_ICON = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(FALLBACK_SVG)}`;

/** What a shell's icon shows: the one the app gave as a `data:` URL, else the stand-in. */
export function shellIconUrl(shell: ShellInfo | null | undefined): string {
  const own = shell?.iconUrl;
  return typeof own === 'string' && /^data:image\/(svg\+xml|png)[;,]/.test(own) ? own : FALLBACK_SHELL_ICON;
}

/**
 * A shell's icon as an image, decorative (the shell's name is beside it): `shellIconUrl`, and the stand-in
 * should the image not load.
 */
export function shellIcon(shell: ShellInfo | null | undefined, className = 'shell-icon'): HTMLImageElement {
  const img = document.createElement('img');
  img.className = className;
  img.alt = '';
  img.draggable = false;
  img.src = shellIconUrl(shell);
  img.addEventListener('error', () => { if (img.src !== FALLBACK_SHELL_ICON) img.src = FALLBACK_SHELL_ICON; }, { once: true });
  return img;
}

/** What shells_file_status says of the shells files: the user's file, and what was wrong with them. */
interface ShellsFileStatus {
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

/**
 * The shells in alphabetical order of their names, as the launch window and Settings list them: those
 * without a group first, then each group's (SSH hosts) together, by the group's name.
 */
export function shellsByName(shells: ShellInfo[]): ShellInfo[] {
  const by = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });
  return [...shells].sort((a, b) => by(a.group ?? '', b.group ?? '') || by(a.name, b.name));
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
 * Show a keyboard-driven shell list centered in `host` and resolve with the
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
    let group: string | null = null;
    const items = entries.map((shell, i) => {
      // A heading where a group starts (SSH hosts: ssh/ssh-pane.ts), not itself a choice.
      if (shell.group && shell.group !== group) {
        const head = document.createElement('div');
        head.className = 'shell-picker-group';
        head.textContent = shell.group;
        picker.appendChild(head);
      }
      group = shell.group ?? null;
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
