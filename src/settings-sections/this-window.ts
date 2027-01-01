/**
 * Settings' This Window part, first in the panel: what is this window's own, saved with its session
 * (window-session.ts), not in settings.json. Then a Global heading over every other section.
 */
import type { SectionContext } from '../settings-rows';

/** This window's own settings, as its tabs hold them (tab-manager.ts). */
export interface ThisWindowSettings {
  maximizeFocusedPane(): boolean;
  setMaximizeFocusedPane(on: boolean): void;
}

/** The This Window part and the Global heading after it; the loader shows the window's values. */
export function buildThisWindowSection({ rows }: SectionContext, own: ThisWindowSettings | undefined): () => void {
  const group = rows.addGroup('this-window', 'This Window');
  group.classList.add('settings-part');
  const row = document.createElement('div');
  row.className = 'settings-row';
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'settings-checkbox';
  input.dataset.setting = 'maximizeFocusedPane';
  input.disabled = !own;
  const label = document.createElement('span');
  label.textContent = 'Maximize Focused Pane';
  row.append(input, label);
  row.dataset.searchLabel = 'Maximize Focused Pane (This Window)';
  row.dataset.key = 'maximizeFocusedPane';
  input.addEventListener('change', () => own?.setMaximizeFocusedPane(input.checked));
  group.appendChild(row);
  rows.addHint(group, "The focused pane takes the room the others can spare; they keep 4 rows and 6 columns, and their programs keep their screens. Panes can't be resized while it is on. Off, every pane is as you sized it.");
  rows.addGroup('global', 'Global').classList.add('settings-part');
  return () => { input.checked = own?.maximizeFocusedPane() ?? false; };
}
