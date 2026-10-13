/**
 * The dialog shown at app start when windows were saved: one row per saved
 * window, with its tabs as they were labelled and how long ago it was in use,
 * all checked. OK resolves with the ids still checked.
 */

import { paneLayouts, timeAgo } from './layout';
import type { WindowLayout } from './layout';

export interface SavedWindow {
  layout: WindowLayout;
  /** When the window was last in use (ms since the epoch), 0 if unknown. */
  activeAt: number;
}

export function chooseWindowsToRestore(saved: SavedWindow[]): Promise<Set<string>> {
  return new Promise((resolve) => {
    const overlay = document.createElement('div');
    overlay.className = 'restore-dialog-overlay';
    const dialog = document.createElement('div');
    dialog.className = 'restore-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-label', 'Restore windows');
    overlay.appendChild(dialog);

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
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        finish();
      }
    });
    overlay.addEventListener('keyup', (e) => e.stopPropagation());

    document.body.appendChild(overlay);
    ok.focus();
  });
}
