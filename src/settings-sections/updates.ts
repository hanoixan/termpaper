/**
 * Settings' Updates section (updates.ts): the check at start, whether release candidates are offered, and a row saying where this copy stands, with
 * Check now or Install and restart, or Restart once a newer program is installed over this one. Shown on
 * the platforms with installers (Windows, Linux, macOS).
 */
import { warnWith } from '../log';
import type { SectionContext } from '../settings-rows';
import type { Updates } from '../updates';

export function buildUpdatesSection({ rows, refreshSearch }: SectionContext, updates: Updates): void {
  const parent = rows.addGroup('updates', 'Updates');
  parent.classList.add('settings-updates-section');
  parent.hidden = true;
  rows.addCheckbox(parent, 'checkForUpdates', 'Check for updates at start');
  rows.addCheckbox(parent, 'includeRcs', 'Include RCs');
  const row = document.createElement('div');
  row.className = 'settings-row settings-updates';
  const text = document.createElement('span');
  text.className = 'settings-label settings-label-wide settings-update-text';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'settings-button settings-update-button';
  let action: 'check' | 'install' | 'restart' | null = null;
  button.addEventListener('click', () => {
    if (action === 'install') updates.install().catch(warnWith('update', 'The update could not be installed:'));
    else if (action === 'restart') updates.restart().catch(warnWith('update', 'Termpaper could not restart:'));
    else if (action === 'check') updates.check().catch(warnWith('update', 'The check for updates failed:'));
  });
  updates.onChange((view) => {
    action = view.button;
    text.textContent = view.text;
    button.hidden = view.button === null;
    button.textContent = view.button === 'install' ? 'Install and restart' : view.button === 'restart' ? 'Restart' : 'Check now';
    button.disabled = view.busy;
    parent.hidden = !view.shown;
    // Shown or hidden during a search: its dividers again; its entry in the table of contents.
    refreshSearch();
  });
  row.append(text, button);
  row.dataset.searchLabel = 'Updates';
  parent.appendChild(row);
  updates.loadStatus().catch(warnWith('update', 'update_status failed:'));
}
