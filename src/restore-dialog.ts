/**
 * The dialogs shown at app start when windows were saved. The first asks
 * whether to open a new window (optionally clearing the saved ones), restore
 * them, or quit. Restoring shows the second: one row per saved window, with
 * its tabs as they were labelled and how long ago it was in use, all
 * checked; OK resolves with the ids still checked.
 */

import { paneLayouts, timeAgo } from './layout';
import type { WindowLayout } from './layout';

export interface SavedWindow {
  layout: WindowLayout;
  /** When the window was last in use (ms since the epoch), 0 if unknown. */
  activeAt: number;
}

export type StartChoice = 'new' | 'new-clear' | 'restore' | 'cancel';

/** An empty dialog in an overlay that keeps keys from reaching the terminal. */
function dialogShell(label: string): { overlay: HTMLDivElement; dialog: HTMLDivElement } {
  const overlay = document.createElement('div');
  overlay.className = 'restore-dialog-overlay';
  const dialog = document.createElement('div');
  dialog.className = 'restore-dialog';
  dialog.setAttribute('role', 'dialog');
  dialog.setAttribute('aria-label', label);
  overlay.appendChild(dialog);
  overlay.addEventListener('keydown', (e) => e.stopPropagation());
  overlay.addEventListener('keyup', (e) => e.stopPropagation());
  return { overlay, dialog };
}

/** What to do with the saved windows: start fresh, restore some, or quit. */
export function chooseStart(count: number): Promise<StartChoice> {
  return new Promise((resolve) => {
    const { overlay, dialog } = dialogShell('Start Termpaper');

    const title = document.createElement('div');
    title.className = 'restore-dialog-title';
    title.textContent = count === 1 ? '1 window was open last time.' : `${count} windows were open last time.`;
    dialog.appendChild(title);

    const choices = document.createElement('div');
    choices.className = 'restore-dialog-choices';
    dialog.appendChild(choices);

    const button = (text: string) => {
      const b = document.createElement('button');
      b.className = 'restore-dialog-button';
      b.textContent = text;
      return b;
    };
    const finish = (choice: StartChoice) => {
      overlay.remove();
      resolve(choice);
    };

    // The box starts unchecked every time, so saved windows are never cleared by habit.
    const fresh = button('New Window');
    const clear = document.createElement('label');
    clear.className = 'restore-dialog-clear';
    const clearBox = document.createElement('input');
    clearBox.type = 'checkbox';
    clearBox.checked = false;
    clear.append(clearBox, document.createTextNode('Clear previous?'));
    const freshRow = document.createElement('div');
    freshRow.className = 'restore-dialog-choice';
    freshRow.append(fresh, clear);
    fresh.addEventListener('click', () => finish(clearBox.checked ? 'new-clear' : 'new'));

    const restore = button('Restore Previous Windows');
    restore.addEventListener('click', () => finish('restore'));
    const cancel = button('Cancel');
    cancel.addEventListener('click', () => finish('cancel'));
    choices.append(freshRow, restore, cancel);

    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        finish('cancel');
      }
    });

    document.body.appendChild(overlay);
    restore.focus();
  });
}

export function chooseWindowsToRestore(saved: SavedWindow[]): Promise<Set<string>> {
  return new Promise((resolve) => {
    const { overlay, dialog } = dialogShell('Restore windows');

    const title = document.createElement('div');
    title.className = 'restore-dialog-title';
    title.textContent = saved.length === 1 ? 'Restore this window?' : 'Restore these windows?';
    dialog.appendChild(title);

    const note = document.createElement('div');
    note.className = 'restore-dialog-note';
    note.textContent = 'Unchecked windows are discarded.';
    dialog.appendChild(note);

    const list = document.createElement('div');
    list.className = 'restore-dialog-list';
    dialog.appendChild(list);

    const now = Date.now();
    const boxes: { id: string; box: HTMLInputElement }[] = [];
    for (const { layout, activeAt } of saved) {
      const row = document.createElement('label');
      row.className = 'restore-dialog-row';

      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = true;
      boxes.push({ id: layout.id, box });

      const body = document.createElement('div');
      body.className = 'restore-dialog-body';
      const tabs = document.createElement('div');
      tabs.className = 'restore-dialog-tabs';
      layout.tabs.forEach((tab, i) => {
        const chip = document.createElement('span');
        chip.className = 'restore-dialog-tab' + (i === layout.activeTab ? ' active' : '');
        chip.textContent = tab.title || tab.shellName;
        tabs.appendChild(chip);
      });
      const panes = layout.tabs.reduce((n, tab) => n + paneLayouts(tab.root).length, 0);
      const meta = document.createElement('div');
      meta.className = 'restore-dialog-meta';
      const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`;
      meta.textContent = `${count(layout.tabs.length, 'tab')}, ${count(panes, 'pane')} · active ${timeAgo(activeAt, now)}`;
      body.append(tabs, meta);

      row.append(box, body);
      list.appendChild(row);
    }

    const buttons = document.createElement('div');
    buttons.className = 'restore-dialog-buttons';
    const ok = document.createElement('button');
    ok.className = 'restore-dialog-ok';
    ok.textContent = 'OK';
    buttons.appendChild(ok);
    dialog.appendChild(buttons);

    const finish = () => {
      overlay.remove();
      resolve(new Set(boxes.filter((b) => b.box.checked).map((b) => b.id)));
    };
    ok.addEventListener('click', finish);
    overlay.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        finish();
      }
    });

    document.body.appendChild(overlay);
    ok.focus();
  });
}
