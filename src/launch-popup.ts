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
 *   included; grayed out with none.
 * - "Show this window at start": Settings' Show launch window at start. Off, Termpaper starts in the
 *   Default shell.
 *
 * Every button takes the keyboard in turn (Tab); Restore Last State has it first when there is a last
 * state, else the Default shell's button; Escape is the Default shell's button. No saved window is
 * deleted before a choice is made (window-session.ts `lastState`).
 */
import type { ShellInfo } from './shell-picker';
import { defaultShellOf, listShells, shellIcon, shellsByName } from './shell-picker';
import { getSettings, updateSetting } from './settings';
import { importWindowSet, listWindowSets, parseWindowSet, pickWindowSet } from './window-sets';
import type { WindowSetFile } from './window-sets';
import { paneLayouts } from './layout';
import { WindowSession } from './window-session';
import type { TabManager } from './tab-manager';
import { log } from './log';
import { withoutControls } from './plain-text';
import { listen } from '@tauri-apps/api/event';
import { invoke } from './invoke';
import { destroyWindow } from './window-options';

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
  /** How many windows Restore Last State brings back: none grays it out. */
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

    // The title bar's window sets button and gear wait for the choice: the keyboard stays in here.
    const titleButtons = ['titlebar-window-sets', 'titlebar-settings']
      .map((id) => document.getElementById(id))
      .filter((b): b is HTMLButtonElement => b instanceof HTMLButtonElement && !b.disabled);
    for (const b of titleButtons) b.disabled = true;
    const finish = (choice: LaunchChoice) => {
      if (!overlay.isConnected) return;
      overlay.remove();
      document.removeEventListener('keydown', outside, true);
      for (const b of titleButtons) b.disabled = false;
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
    let group: string | null = null;
    for (const shell of o.shells) {
      // A group's shells (SSH hosts) on a line of their own, under its heading.
      if (shell.group && shell.group !== group) {
        const head = document.createElement('div');
        head.className = 'launch-group';
        head.textContent = shell.group;
        shells.appendChild(head);
      }
      group = shell.group ?? null;
      const b = button(shell.name, 'launch-button', () => finish({ kind: 'shell', shell }));
      b.prepend(shellIcon(shell));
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
    // The keyboard's first place: Restore Last State when there is one (as the old start dialog had it), else
    // the Default shell's button. Enter with the keyboard nowhere in the window starts it, as with its focus.
    const firstChoice = () => (o.lastState > 0 ? last : first ?? shells.querySelector<HTMLButtonElement>('button'));
    const enterDefault = () => firstChoice()?.click();
    overlay.addEventListener('keydown', (e) => {
      e.stopPropagation();
      trapTab(overlay, e);
      if (e.key === 'Escape') {
        e.preventDefault();
        escape();
      }
    });
    // A click on the window outside the buttons leaves the keyboard with the page's body, outside the
    // overlay: its keys are taken here, before anything else hears them.
    function outside(e: KeyboardEvent): void {
      // Taken off the page some other way: it hears nothing more.
      if (!overlay.isConnected) {
        document.removeEventListener('keydown', outside, true);
        return;
      }
      if (e.target instanceof Node && overlay.contains(e.target)) return;
      e.stopPropagation();
      if (e.key === 'Escape') {
        e.preventDefault();
        escape();
      } else if (e.key === 'Enter') {
        e.preventDefault();
        enterDefault();
      } else if (e.key === 'Tab') {
        trapTab(overlay, e);
      }
    }
    document.addEventListener('keydown', outside, true);

    document.body.appendChild(overlay);
    firstChoice()?.focus();
  });
}

/** A string as the confirmation shows it: plain (plain-text.ts), and cut with an ellipsis past SHOWN_CHARS. */
const SHOWN_CHARS = 160;
function shown(text: string): string {
  const plain = withoutControls(text);
  return plain.length > SHOWN_CHARS ? `${plain.slice(0, SHOWN_CHARS)}…` : plain;
}

/**
 * Keyboard focus kept within `overlay` (its buttons, boxes and fields): Tab and Shift+Tab go round them,
 * and never reach what is behind it.
 */
function trapTab(overlay: HTMLElement, e: KeyboardEvent): void {
  if (e.key !== 'Tab') return;
  const stops = Array.from(overlay.querySelectorAll<HTMLElement>('button, input, [tabindex="0"]'))
    .filter((el) => !(el as HTMLButtonElement).disabled);
  if (stops.length === 0) return;
  e.preventDefault();
  const at = stops.indexOf(document.activeElement as HTMLElement);
  const next = at < 0 ? 0 : (at + (e.shiftKey ? -1 : 1) + stops.length) % stops.length;
  stops[next]!.focus();
}

/**
 * A window set from another folder, before anything of it runs: how many windows and panes it opens,
 * then each program it starts (marked when it is not an installed shell, `installed`), each command it
 * runs, each command it types at a prompt, and each folder, once each, in a list that scrolls. Every
 * string is shown plain and cut (`shown`). Yes takes it into the sets' folder and loads it; No (the
 * keyboard's, and Escape) does nothing.
 * @internal Exported for its tests.
 */
export function confirmForeignSet(stem: string, set: WindowSetFile, installed: string[]): Promise<boolean> {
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
      trapTab(overlay, e);
      if (e.key === 'Escape') {
        e.preventDefault();
        finish(false);
      }
    });

    const panes = set.windows.flatMap((w) => w.layout.tabs.flatMap((t) => paneLayouts(t.root)));
    const known = new Set(installed.map((p) => p.toLowerCase()));
    const unique = (items: (string | null | undefined)[]) => [...new Set(items.filter((i): i is string => !!i))];
    const programs = unique(panes.map((p) => p.shell));
    const sections: [string, string[], (item: string) => string][] = [
      ['Programs it starts', panes.some((p) => !p.shell) ? [...programs, ''] : programs,
        (p) => (p ? `${shown(p)}${known.has(p.toLowerCase()) ? '' : ' — not an installed shell'}` : 'the Default shell')],
      ['Commands it runs', unique(panes.map((p) => p.command)), shown],
      ['Commands it types at a prompt', unique(panes.map((p) => p.lastCommand)), shown],
      ['Folders', unique(panes.map((p) => p.startCwd ?? p.cwd)), shown],
    ];

    const title = document.createElement('div');
    title.className = 'wsm-title';
    title.textContent = `Load "${shown(stem)}" from another folder?`;
    const count = document.createElement('div');
    count.className = 'wsm-text launch-confirm-count';
    const n = (k: number, what: string) => `${k} ${what}${k === 1 ? '' : 's'}`;
    // Its panes' history is not taken in (pickSet): a file's history is written into a terminal through
    // its full parser, titles, folder reports, links and cursor moves included.
    count.textContent = `It opens ${n(set.windows.length, 'window')} with ${n(panes.length, 'pane')}, and does what is listed below. `
      + "The panes' history in it is not taken in.";
    const list = document.createElement('div');
    list.className = 'wsm-windows launch-confirm-list';
    list.tabIndex = 0;
    for (const [heading, items, text] of sections) {
      if (items.length === 0) continue;
      const head = document.createElement('div');
      head.className = 'wsm-meta launch-confirm-head';
      head.textContent = `${heading} (${items.length})`;
      list.appendChild(head);
      for (const item of items) {
        const row = document.createElement('div');
        row.className = 'launch-confirm-pane';
        row.textContent = text(item);
        if (item && heading === 'Programs it starts' && !known.has(item.toLowerCase())) row.classList.add('launch-confirm-unknown');
        list.appendChild(row);
      }
    }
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
    dialog.append(title, count, list, buttons);
    document.body.appendChild(overlay);
    no.focus();
  });
}

/**
 * Load...: the set picked in the system's dialog, as a set's name to load. One of the folder's is loaded
 * as it is; one from elsewhere is read, shown (`confirmForeignSet`), and taken in only on Yes. Null for a
 * cancel or a No; a file that is not a set throws.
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
  // A shell by its reference, or a plain path by its program (shell-picker.ts `findShell`).
  const installed = (await listShells()).flatMap((s) => [s.path, s.command ?? s.path]);
  if (!(await confirmForeignSet(picked.stem, set, installed))) return null;
  // Without its panes' history, as the confirmation says.
  return importWindowSet(picked.stem, { ...set, windows: set.windows.map((w) => ({ ...w, scrollback: {} })) });
}

/**
 * At a plain start, the launch window, then what was chosen in it: a tab in a shell, a window set
 * loaded, or the last state restored. True if this window opened something; false for a new tab in the
 * Default shell instead (a set or a last state that built nothing here). The saved files that are not
 * the last state go only once a choice is made; the last state's own stay until this run's windows have
 * saved theirs (the next start judges the newest run).
 */
export async function runLaunchWindow(session: WindowSession, tabs: TabManager, chosen: () => void = () => {}): Promise<boolean> {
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
  chosen();
  WindowSession.discardFiles(saved.drop).catch((e) => log.warn('session', 'Could not discard old windows:', e));
  if (choice.kind === 'shell') {
    await tabs.createTab(choice.shell?.path ?? null, choice.shell?.name ?? 'Terminal');
    return true;
  }
  if (choice.kind === 'last') return session.restoreLastState(saved.windows);
  return session.loadSet(choice.name, true);
}

/**
 * While the launch window waits for a choice, an install over Termpaper (src-tauri/src/updates.rs) is
 * answered at once: this window has nothing to save yet, and it closes if asked. The window's session
 * answers once it starts (window-session.ts `saveForUpdate`); until then the app would wait for an answer
 * that never came, and the installer give up on closing Termpaper. Returns the call that stops answering.
 */
export async function answerUpdatesWhileChoosing(): Promise<() => void> {
  return listen<{ close: boolean }>('update-quit', (event) => {
    invoke('update_saved', { windowId: null }).catch((e) => log.warn('update', 'update_saved failed:', e))
      .finally(() => {
        if (event.payload.close) destroyWindow().catch((e) => log.warn('update', 'Could not close the launch window:', e));
      });
  });
}

/**
 * After an install over Termpaper (src-tauri/src/updates.rs): the windows it saved (`ids`) restored at
 * once, each as it was (`WindowSession.asTheyWere`), with no launch window; with none named (a run stopped
 * before its windows said they saved), the last state, as Restore Last State would. False when nothing
 * came back (a new tab in the Default shell instead). The files that are neither go, as after a choice.
 */
export async function restoreAfterUpdate(session: WindowSession, ids: string[] = []): Promise<boolean> {
  const saved = await WindowSession.lastState();
  const kept = new Set(ids.flatMap((id) => [`session/${id}.json`, `session/${id}.scrollback.json`]));
  WindowSession.discardFiles(saved.drop.filter((path) => !kept.has(path))).catch((e) => log.warn('session', 'Could not discard old windows:', e));
  const windows = ids.length > 0 ? await WindowSession.asTheyWere(ids) : [];
  if (windows.length > 0) return session.restoreLastState(windows, true);
  if (saved.windows.length === 0) return false;
  return session.restoreLastState(saved.windows);
}
