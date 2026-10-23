/**
 * What a tab and its tooltip say about a pane, from the titles its shell set
 * (OSC 0/1/2) and the directory it reported (OSC 7 / 9;9).
 */

/**
 * The title a shell actually chose, or null. On Windows the console's default
 * title is the full path of the program it started (`C:\Windows\system32\cmd.exe`),
 * and ConPTY reports that as a title; it says nothing, so it counts as unset.
 * @internal Exported for its tests.
 */
export function shellTitle(title: string | null): string | null {
  const t = title?.trim();
  if (!t) return null;
  if (/^(?:Administrator: )?[A-Za-z]:\\[^"<>|]*\.exe$/i.test(t)) return null;
  return t;
}

function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.trim().replace(/[\\/]+$/, '').toLowerCase();
  return norm(a) === norm(b);
}

/**
 * Last folder of a path (`C:\Users\Sean` gives `Sean`); a root is kept whole.
 * @internal Exported for its tests.
 */
export function folderName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, '');
  const name = trimmed.split(/[\\/]/).pop() ?? '';
  if (!name || /^[A-Za-z]:$/.test(trimmed)) return trimmed ? trimmed + '\\' : '/';
  return name;
}

interface PaneInfo {
  shell: string;
  cwd: string | null;
  tabTitle: string | null;
  windowTitle: string | null;
}

/** Tab label: the shell's title if it set one, else the current folder, else the shell name. */
export function tabLabel(info: PaneInfo): string {
  const title = shellTitle(info.tabTitle) ?? shellTitle(info.windowTitle);
  if (title) return title;
  if (info.cwd) return folderName(info.cwd);
  return info.shell;
}

/**
 * Tooltip rows: shell type, current path, then the titles the shell set,
 * leaving out any equal to the path and a window title equal to the tab title.
 */
export function tabTooltipRows(info: PaneInfo): [string, string][] {
  const rows: [string, string][] = [['Shell', info.shell]];
  if (info.cwd) rows.push(['Path', info.cwd]);
  const notPath = (t: string | null) => (t && !(info.cwd && samePath(t, info.cwd)) ? t : null);
  const tabTitle = notPath(shellTitle(info.tabTitle));
  const windowTitle = notPath(shellTitle(info.windowTitle));
  if (tabTitle) rows.push(['Tab title', tabTitle]);
  if (windowTitle && windowTitle !== tabTitle) rows.push(['Window title', windowTitle]);
  return rows;
}
