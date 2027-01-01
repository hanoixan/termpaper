/**
 * Settings' Startup section: the default shell, the user's shells file, the launch window, window audio at
 * start, Termpaper as the system's default terminal, and Restart Termpaper.
 */
import type { SectionContext, SectionLoader } from '../settings-rows';
import { defaultShellOf, listShells, onShellsChanged, shellIcon, shellIconUrl, shellsByName, shellsFileStatus, type ShellInfo } from '../shell-picker';
import { warnWith } from '../log';
import { addDefaultTerminal } from './default-terminal';
import { addRestartRow } from './restart';

export function buildStartupSection(ctx: SectionContext): SectionLoader {
  const { rows } = ctx;
  const startup = rows.addGroup('startup', 'Startup');
  const loadShell = addShellSelect(ctx, startup);
  const loadShellsFile = addShellsFile(ctx, startup);
  addDefaultTerminal(startup);
  rows.addCheckbox(startup, 'showLaunchWindow', 'Show launch window at start');
  rows.addCheckbox(startup, 'windowAudioStartsMuted', 'Mute at window start');
  addRestartRow(startup);
  return (settings) => {
    loadShell(settings);
    loadShellsFile(settings);
  };
}

/**
 * Default shell: the shells listed (list_shells), by name, after "Default" (the first listed, the app's
 * own default). A saved path no longer listed stays, under its file name, until another is chosen.
 */
function addShellSelect({ onChanged }: SectionContext, parent: HTMLElement): SectionLoader {
  const row = document.createElement('div');
  row.className = 'settings-row';
  const lbl = document.createElement('span');
  lbl.textContent = 'Default shell';
  lbl.className = 'settings-label settings-label-wide';
  const select = document.createElement('select');
  select.className = 'settings-select';
  select.dataset.setting = 'defaultShell';
  let listedShells: ShellInfo[] = [];
  const ensureShellOption = (path: string, name?: string): void => {
    if (Array.from(select.options).some((o) => o.value === path)) return;
    const option = document.createElement('option');
    option.value = path;
    option.textContent = name ?? (path.replace(/\\/g, '/').split('/').pop() || path);
    select.appendChild(option);
  };
  // Beside Default shell's list (a list cannot show images): the icon of the shell chosen there.
  const iconEl = shellIcon(null, 'shell-icon settings-shell-icon');
  /** The Default shell's icon: the chosen shell's, Default's the first listed (`defaultShellOf`). */
  const showShellIcon = (): void => {
    const url = shellIconUrl(defaultShellOf(listedShells, select.value));
    if (iconEl.src !== url) iconEl.src = url;
  };
  ensureShellOption('', 'Default');
  select.addEventListener('change', () => {
    onChanged('defaultShell', select.value);
    showShellIcon();
  });
  row.appendChild(lbl);
  row.appendChild(iconEl);
  row.appendChild(select);
  row.dataset.searchLabel = 'Default shell';
  row.dataset.key = 'defaultShell';
  parent.appendChild(row);

  // Listed again when the shells files change: the options but Default made afresh.
  // A listing an older change started, settling after a newer one's, is dropped.
  let latest = 0;
  const fill = (): void => {
    const gen = ++latest;
    listShells().then((shells) => {
      if (gen !== latest) return;
      const current = select.value;
      for (const option of Array.from(select.options)) if (option.value !== '') option.remove();
      for (const shell of shellsByName(shells)) ensureShellOption(shell.path, shell.name);
      if (current) ensureShellOption(current);
      select.value = current;
      listedShells = shells;
      showShellIcon();
    }).catch(warnWith('settings', 'Could not list the shells:'));
  };
  // The panel lives as long as its window's page, so its listeners are never removed.
  onShellsChanged(fill);
  fill();

  return (settings) => {
    ensureShellOption(settings.defaultShell);
    select.value = settings.defaultShell;
    showShellIcon();
  };
}

/**
 * Shells file: the user's shells file (reference/designs/shell-config.md), committed as the background
 * webpage's address is (Enter, or leaving the field). Under it the file read, and what is wrong with the
 * shells files, kept up to date as they change.
 */
function addShellsFile({ onChanged }: SectionContext, parent: HTMLElement): SectionLoader {
  const row = document.createElement('div');
  row.className = 'settings-block';
  const lbl = document.createElement('div');
  lbl.textContent = 'Shells file';
  lbl.className = 'settings-label settings-label-above';
  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'settings-text';
  input.dataset.setting = 'shellsFile';
  input.placeholder = 'shells.json in the config folder';
  input.addEventListener('change', () => onChanged('shellsFile', input.value.trim()));
  const hint = document.createElement('div');
  hint.className = 'settings-hint settings-hint-flush';
  hint.textContent = "Your own shells, added to Termpaper's or changing them by id. A full path (a shared one too), ~/..., or blank for the config folder's.";
  const where = document.createElement('div');
  where.className = 'settings-hint settings-hint-flush settings-mono settings-shells-file';
  const problems = document.createElement('div');
  problems.className = 'settings-hint settings-hint-flush settings-error settings-shells-problems';
  problems.hidden = true;
  const show = () => {
    shellsFileStatus().then((status) => {
      if (!status) return;
      where.textContent = status.userFile ? `${status.userFileExists ? 'Read' : 'None yet'}: ${status.userFile}` : '';
      problems.hidden = status.problems.length === 0;
      problems.textContent = status.problems.join('\n');
    }).catch(warnWith('settings', "Could not read the shells files' state:"));
  };
  onShellsChanged(show);
  show();
  row.append(lbl, input, hint, where, problems);
  row.dataset.searchLabel = 'Shells file';
  row.dataset.key = 'shellsFile';
  parent.appendChild(row);

  return (settings) => {
    if (document.activeElement !== input) input.value = settings.shellsFile;
  };
}
