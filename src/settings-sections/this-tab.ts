/**
 * Settings' This Tab part, first in the panel: what is the selected tab's own, saved with it in the window's
 * session (layout.ts `TabLayout`), not in settings.json. Then a Global heading over every other section.
 */
import type { SectionContext } from '../settings-rows';

/** The selected tab's own settings, as the tab manager holds them (tab-manager.ts). */
export interface ThisTabSettings {
  maximizeFocusedPane(): boolean;
  setMaximizeFocusedPane(on: boolean): void;
}

/** The This Tab part and the Global heading after it; the loader shows the selected tab's values. */
export function buildThisTabSection({ rows, revealSetting }: SectionContext, own: ThisTabSettings | undefined): () => void {
  const group = rows.addGroup('this-tab', 'This Tab');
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
  row.dataset.searchLabel = 'Maximize Focused Pane (This Tab)';
  row.dataset.key = 'maximizeFocusedPane';
  input.addEventListener('change', () => own?.setMaximizeFocusedPane(input.checked));
  group.appendChild(row);
  const hint = rows.addHint(group, "The focused pane takes the room the others can spare; they keep the Minimum Unfocused Pane Size, and their programs keep their screens. Panes can't be resized while it is on. Off, every pane is as you sized it. ");
  // To Tabs' Maximize Focused Pane by Default, which new tabs take: shown and focused, not changed.
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'settings-link';
  link.textContent = 'Make this the default';
  link.addEventListener('click', () => revealSetting('maximizeFocusedPaneByDefault'));
  hint.appendChild(link);
  rows.addGroup('global', 'Global').classList.add('settings-part');
  return () => { input.checked = own?.maximizeFocusedPane() ?? false; };
}
