/**
 * Preset and template controls: the inline name box for "Save Window as
 * Preset…" and "Save Tab as Template…", and their entries listed under the
 * shells in the + / [+] dropdown.
 */

import { isValidPresetName } from './layout';
import { warnWith } from './log';
import { fieldMenuShown, hideFieldMenu, inFieldMenu } from './context-menu';

/**
 * Ask for a preset name in a small box at (x, y). Resolves with the name, or
 * null if dismissed. `exists` is checked on Enter: an existing name needs a
 * second Enter to replace it.
 */
export function promptPresetName(
  x: number, y: number, exists: (name: string) => Promise<boolean>, placeholder = 'Preset name',
): Promise<string | null> {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'preset-name-box';
    const input = document.createElement('input');
    input.type = 'text';
    input.spellcheck = false;
    input.maxLength = 64;
    input.placeholder = placeholder;
    const hint = document.createElement('div');
    hint.className = 'preset-name-hint';
    hint.textContent = 'Enter to save, Esc to cancel';
    box.append(input, hint);

    let confirmReplace: string | null = null;
    const finish = (name: string | null) => {
      document.removeEventListener('mousedown', onOutside, true);
      box.remove();
      resolve(name);
    };
    function onOutside(e: MouseEvent): void {
      // Its field's menu (context-menu.ts) is the box's own, though drawn on the page's body.
      if (!box.contains(e.target as Node) && !inFieldMenu(e.target)) finish(null);
    }

    input.addEventListener('input', () => {
      confirmReplace = null;
      hint.textContent = 'Enter to save, Esc to cancel';
      box.classList.remove('preset-name-error');
    });
    input.addEventListener('keydown', (e) => {
      onKey(e).catch(warnWith('preset', 'Could not check the name:'));
    });
    // Its first lines run as the key is handled: the default is prevented in time.
    const onKey = async (e: KeyboardEvent) => {
      e.stopPropagation();
      // Esc with the field's menu open closes the menu alone.
      if (e.key === 'Escape' && fieldMenuShown()) { e.preventDefault(); hideFieldMenu(); return; }
      if (e.key === 'Escape') { e.preventDefault(); finish(null); return; }
      if (e.key !== 'Enter') return;
      e.preventDefault();
      const name = input.value.trim();
      if (!isValidPresetName(name)) {
        box.classList.add('preset-name-error');
        hint.textContent = 'Letters, digits, spaces, - and _ only';
        return;
      }
      if (confirmReplace !== name && await exists(name)) {
        confirmReplace = name;
        hint.textContent = `"${name}" exists: Enter again to replace it`;
        return;
      }
      finish(name);
    };
    input.addEventListener('keyup', (e) => e.stopPropagation());

    document.body.appendChild(box);
    box.style.left = `${Math.max(4, Math.min(x, window.innerWidth - box.offsetWidth - 4))}px`;
    box.style.top = `${Math.max(4, Math.min(y, window.innerHeight - box.offsetHeight - 4))}px`;
    document.addEventListener('mousedown', onOutside, true);
    input.focus();
  });
}

/** The dropdown sections: templates are shown for both buttons, presets only for [+]. */
type SavedKind = 'template' | 'preset';

/**
 * Replace the dropdown's entries of one kind with one per name, under a
 * heading, each with a × that deletes it. Templates sit above presets.
 */
export function renderSavedItems(
  dropdown: HTMLElement,
  kind: SavedKind,
  names: string[],
  onOpen: (name: string) => void,
  onDelete: (name: string) => void,
): void {
  const cls = kind === 'preset' ? 'saved-preset preset-only' : 'saved-template';
  dropdown.querySelectorAll(`.saved-${kind}`).forEach((el) => el.remove());
  if (names.length === 0) return;
  const before = kind === 'template' ? dropdown.querySelector('.saved-preset') : null;
  const add = (el: HTMLElement) => dropdown.insertBefore(el, before);

  const heading = document.createElement('div');
  heading.className = `dropdown-section ${cls}`;
  heading.textContent = kind === 'preset' ? 'Presets' : 'Templates';
  add(heading);

  for (const name of names) {
    const item = document.createElement('button');
    item.className = `dropdown-item preset-item ${cls}`;
    const label = document.createElement('span');
    label.textContent = name;
    const del = document.createElement('span');
    del.className = 'preset-delete';
    del.textContent = '×';
    del.title = `Delete ${kind} "${name}"`;
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      onDelete(name);
    });
    item.append(label, del);
    item.addEventListener('click', () => {
      dropdown.classList.remove('open');
      onOpen(name);
    });
    add(item);
  }
}
