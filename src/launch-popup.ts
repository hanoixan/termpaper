/**
 * The launch window: what the first window of a plain start opens with (not a `--shell` start, a window
 * for `termpaper -w`/`-W`, or a second launch while Termpaper runs), over its empty page:
 *
 * - "New Window" and a button for each shell, by name: the window opens with one pane in that shell.
 * - The window sets, the one loaded most recently first, in columns of SET_ROWS read down then across,
 *   and "Load..." after them: the system's file-open dialog in the sets' folder, where a set's file is
 *   picked to load it. A file from another folder is shown first (`confirmForeignSet`): the programs and
 *   commands it would start, and it is loaded only on Yes.
 * - "Restore Last State": every window the last run left (window-session.ts `lastState`), set windows
 *   included; greyed out with none.
 * - "Show this window at start": Settings' Show launch window at start. Off, Termpaper starts in the
 *   Default shell.
 *
 * Every button takes the keyboard in turn (Tab); Restore Last State has it first when there is a last
 * state, else the Default shell's button; Escape is the Default shell's button. No saved window is
 * deleted before a choice is made (window-session.ts `lastState`).
 */
import type { ShellInfo } from './shell-picker';
import { defaultShellOf, listShells, shellsByName } from './shell-picker';
import { getSettings, updateSetting } from './settings';
import { importWindowSet, listWindowSets, parseWindowSet, pickWindowSet } from './window-sets';
import type { WindowSetFile } from './window-sets';
import { paneLayouts } from './layout';
import { WindowSession } from './window-session';
import type { TabManager } from './tab-manager';
import { log } from './log';

/**
 * The window sets' rows in a column: a ninth set starts the next column.
 * @internal Exported for its tests.
 */
export const SET_ROWS = 8;

type LaunchChoice =
  | { kind: 'shell'; shell: ShellInfo | null }
  | { kind: 'set'; name: string }
  | { kind: 'last' };

export interface LaunchOptions {
  /** The shells, in the order shown (`shellsByName`). */
  shells: ShellInfo[];
  /** The one Escape opens (`defaultShellOf`); null for the app's own default. */
  defaultShell: ShellInfo | null;
  /** The window sets' names, the one loaded most recently first. */
  sets: string[];
  /** How many windows Restore Last State brings back: none greys it out. */
  lastState: number;
  showAtStart: boolean;
  onShowAtStart: (on: boolean) => void;
  /** "Load...": a set's file picked in the system's dialog, its set's name; null for a cancel. */
  pickSet: () => Promise<string | null>;
}

/** The launch window, until a choice is made in it. */
export function chooseLaunch(o: LaunchOptions): Promise<LaunchChoice> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'launch-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'launch-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Start Termpaper');
    overlay.appendChild(dialog);
    // Keys meant for it never reach a terminal behind it.
    overlay.addEventListener('keyup', (e) => e.stopPropagation());

    const finish = (choice: LaunchChoice) => {
      overlay.remove();
      resolve(choice);
    };
    const button = (text: string, cls: string, onClick: () => void) => {
      const b = document.createElement('button');
      b.className = cls;
      b.textContent = text;
      b.addEventListener('click', onClick);
      return b;
    };

    const newRow = document.createElement('div');
    newRow.className = 'launch-row';
    const newLabel = document.createElement('span');
    newLabel.className = 'launch-label';
    newLabel.textContent = 'New Window';
    const shells = document.createElement('div');
    shells.className = 'launch-shells';
    let first: HTMLButtonElement | null = null;
    for (const shell of o.shells) {
      const b = button(shell.name, 'launch-button', () => finish({ kind: 'shell', shell }));
      b.title = shell.path;
      if (shell.path === o.defaultShell?.path) {
        b.classList.add('launch-default');
        first = b;
      }
      shells.appendChild(b);
    }
    if (o.shells.length === 0) shells.appendChild(button('Terminal', 'launch-button launch-default', () => finish({ kind: 'shell', shell: null })));
    newRow.append(newLabel, shells);

    const setsTitle = document.createElement('div');
    setsTitle.className = 'launch-label';
    setsTitle.textContent = 'Window Sets';
    const sets = document.createElement('div');
    sets.className = 'launch-sets';
    // Read down each column, then across: a column holds SET_ROWS (Load... is the last entry).
    sets.style.gridTemplateRows = `repeat(${Math.max(1, Math.min(SET_ROWS, o.sets.length + 1))}, auto)`;
    for (const name of o.sets) sets.appendChild(button(name, 'launch-set', () => finish({ kind: 'set', name })));
    // What went wrong with Load..., said under the sets.
    const error = document.createElement('div');
    error.className = 'launch-error';
    error.setAttribute('role', 'alert');
    const load = button('Load...', 'launch-set launch-load', () => {
      load.disabled = true;
      error.textContent = '';
      o.pickSet().then((name) => {
        if (name) finish({ kind: 'set', name });
      }).catch((e) => {
        log.warn('window-set', 'Could not load a window set:', e);
        error.textContent = 'That file could not be loaded as a window set.';
      }).finally(() => {
        load.disabled = false;
        if (overlay.isConnected) load.focus();
      });
    });
    sets.appendChild(load);

    const last = button('Restore Last State', 'launch-button launch-last', () => finish({ kind: 'last' }));
    last.disabled = o.lastState === 0;
    last.title = o.lastState === 0 ? 'No windows were left last time' : o.lastState === 1 ? '1 window' : `${o.lastState} windows`;

    const show = document.createElement('label');
    show.className = 'launch-show';
    const box = document.createElement('input');
    box.type = 'checkbox';
    box.checked = o.showAtStart;
    box.addEventListener('change', () => o.onShowAtStart(box.checked));
    show.append(box, document.createTextNode('Show this window at start'));

    dialog.append(newRow, setsTitle, sets, error, last, show);

    const escape = () => finish({ kind: 'shell', shell: o.defaultShell });
    overlay.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        escape();
      }
    });

    document.body.appendChild(overlay);
    // Enter restores the last state when there is one (as the old start dialog did), else opens the
    // Default shell; Escape is always the Default shell.
    (o.lastState > 0 ? last : first ?? shells.querySelector<HTMLButtonElement>('button'))?.focus();
  });
}

/**
 * A window set from another folder, before anything of it runs: each window's shells, folders and
 * initial commands, as read strictly (window-sets.ts `parseWindowSet`). Yes takes it into the sets'
 * folder and loads it; No (the keyboard's, and Escape) does nothing.
 * @internal Exported for its tests.
 */
export function confirmForeignSet(stem: string, set: WindowSetFile): Promise<boolean> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'wsm-overlay launch-confirm';
    const dialog = document.createElement('div');
    dialog.className = 'wsm-dialog';
    dialog.setAttribute('role', 'alertdialog');
    dialog.setAttribute('aria-label', 'Load a window set from another folder');
    overlay.appendChild(dialog);
    const finish = (yes: boolean) => {
      overlay.remove();
      resolve(yes);
    };
    overlay.addEventListener('keyup', (e) => e.stopPropagation());
    overlay.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });

    const title = document.createElement('div');
    title.className = 'wsm-title';
    title.textContent = `Load "${stem}" from another folder?`;
    const text = document.createElement('div');
    text.className = 'wsm-text';
    text.textContent = 'It opens these windows, and starts these shells in these folders, with these commands:';
    const list = document.createElement('div');
    list.className = 'wsm-windows launch-confirm-list';
    set.windows.forEach((w, i) => {
      const block = document.createElement('div');
      block.className = 'launch-confirm-window';
      const head = document.createElement('div');
      head.className = 'wsm-meta';
      head.textContent = `Window ${i + 1}`;
      block.appendChild(head);
      for (const tab of w.layout.tabs) {
        for (const pane of paneLayouts(tab.root)) {
          const row = document.createElement('div');
          row.className = 'launch-confirm-pane';
          const folder = pane.startCwd ?? pane.cwd;
          row.textContent = [
            pane.shell ?? 'the Default shell',
            folder ? `in ${folder}` : null,
            pane.command ? `runs: ${pane.command}` : null,
          ].filter(Boolean).join(' · ');
          block.appendChild(row);
        }
      }
      list.appendChild(block);
    });
    if (set.windows.length === 0) list.textContent = 'No window.';
    const buttons = document.createElement('div');
    buttons.className = 'wsm-buttons';
    const yes = document.createElement('button');
    yes.className = 'wsm-button';
    yes.textContent = 'Yes';
    yes.addEventListener('click', () => finish(true));
    const no = document.createElement('button');
    no.className = 'wsm-button';
    no.textContent = 'No';
    no.addEventListener('click', () => finish(false));
    buttons.append(yes, no);
    dialog.append(title, text, list, buttons);
    document.body.appendChild(overlay);
    no.focus();
  });
}

/**
 * Load...: the set picked in the system's dialog, as a set's name to load. One of the folder's is loaded
 * as it is; one from elsewhere is read strictly, shown (`confirmForeignSet`), and taken in only on Yes.
 * Null for a cancel or a No; a file that is not a set throws.
 */
async function pickSet(): Promise<string | null> {
  const picked = await pickWindowSet();
  if (!picked) return null;
  if ('name' in picked) return picked.name;
  let set: WindowSetFile | null = null;
  try {
    set = parseWindowSet(JSON.parse(picked.data));
  } catch {
    set = null;
  }
  if (!set) throw new Error('not a window set');
  if (!(await confirmForeignSet(picked.stem, set))) return null;
  return importWindowSet(picked.stem, set);
}

/**
 * At a plain start, the launch window, then what was chosen in it: a tab in a shell, a window set
 * loaded, or the last state restored. True if this window opened something; false for a new tab in the
 * Default shell instead (a set or a last state that built nothing here). The saved files that are not
 * the last state go only once a choice is made; the last state's own stay until this run's windows have
 * saved theirs (the next start judges the newest run).
 */
export async function runLaunchWindow(session: WindowSession, tabs: TabManager): Promise<boolean> {
  const [saved, sets, shells] = await Promise.all([WindowSession.lastState(), listWindowSets(), listShells()]);
  const choice = await chooseLaunch({
    shells: shellsByName(shells),
    defaultShell: defaultShellOf(shells, getSettings().defaultShell),
    sets: sets.map((s) => s.name),
    lastState: saved.windows.length,
    showAtStart: getSettings().showLaunchWindow,
    onShowAtStart: (on) => updateSetting('showLaunchWindow', on),
    pickSet,
  });
  WindowSession.discardFiles(saved.drop).catch((e) => log.warn('session', 'Could not discard old windows:', e));
  if (choice.kind === 'shell') {
    await tabs.createTab(choice.shell?.path ?? null, choice.shell?.name ?? 'Terminal');
    return true;
  }
  if (choice.kind === 'last') return session.restoreLastState(saved.windows);
  return session.loadSet(choice.name, true);
}
