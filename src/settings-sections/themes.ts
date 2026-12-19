/**
 * Settings' Themes section (experimental flag `themes`, themes/): the window's look saved as a theme by
 * name, and the themes saved, each applied (its look set in these settings, the rest left) or deleted.
 * Between Window and Startup; absent while the flag is off.
 */
import { isExperimentalEnabled } from '../experimental';
import { warnWith } from '../log';
import { updateSettingsSaved } from '../settings';
import type { SectionContext } from '../settings-rows';
import { deleteTheme, refreshThemes, saveLookAsTheme, themeNamed, themeNames } from '../themes/pane-themes';

export function buildThemesSection({ rows }: SectionContext): void {
  if (!isExperimentalEnabled('themes')) return;
  const group = rows.addGroup('themes', 'Themes');

  const saveRow = document.createElement('div');
  saveRow.className = 'settings-row';
  saveRow.dataset.key = 'themeSave';
  saveRow.dataset.searchLabel = 'Save look as theme';
  const saveLabel = document.createElement('span');
  saveLabel.className = 'settings-label settings-label-wide';
  saveLabel.textContent = 'Save look as theme';
  const name = document.createElement('input');
  name.type = 'text';
  name.className = 'settings-text theme-name';
  name.placeholder = 'Name';
  name.spellcheck = false;
  const save = document.createElement('button');
  save.type = 'button';
  save.className = 'settings-button theme-save';
  save.textContent = 'Save';
  saveRow.append(saveLabel, name, save);

  const listRow = document.createElement('div');
  listRow.className = 'settings-row settings-row-stacked';
  listRow.dataset.key = 'themeList';
  listRow.dataset.searchLabel = 'Themes';
  const listLabel = document.createElement('span');
  listLabel.className = 'settings-label settings-label-wide';
  listLabel.textContent = 'Themes';
  const list = document.createElement('div');
  list.className = 'theme-list';
  listRow.append(listLabel, list);
  group.append(saveRow, listRow);

  const show = (): void => {
    list.replaceChildren();
    if (themeNames().length === 0) {
      const none = document.createElement('div');
      none.className = 'settings-hint';
      none.textContent = 'None yet: Save look as theme saves this look.';
      list.append(none);
    }
    for (const theme of themeNames()) {
      const item = document.createElement('div');
      item.className = 'theme-item';
      item.dataset.theme = theme;
      const label = document.createElement('span');
      label.textContent = theme;
      const apply = document.createElement('button');
      apply.type = 'button';
      apply.className = 'settings-button theme-apply';
      apply.textContent = 'Apply';
      apply.addEventListener('click', () => {
        const look = themeNamed(theme);
        if (look) updateSettingsSaved(look).catch(warnWith('themes', 'Could not apply a theme:'));
      });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'settings-button theme-delete';
      remove.textContent = 'Delete';
      remove.addEventListener('click', () => { deleteTheme(theme).then(show, warnWith('themes', 'Could not delete a theme:')); });
      item.append(label, apply, remove);
      list.append(item);
    }
  };
  save.addEventListener('click', () => {
    if (!name.value.trim()) return;
    saveLookAsTheme(name.value).then(() => { name.value = ''; show(); }, warnWith('themes', 'Could not save a theme:'));
  });
  name.addEventListener('keydown', (e) => { if (e.key === 'Enter') save.click(); });
  show();
  refreshThemes().then(show, warnWith('themes', 'Could not list the themes:'));
}
