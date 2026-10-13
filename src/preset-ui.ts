/**
 * Preset controls: the inline name box for "Save Window as Preset…", and the
 * preset entries listed under the shells in the [+] new-window dropdown.
 */

import { isValidPresetName } from './layout';

/**
 * Ask for a preset name in a small box at (x, y). Resolves with the name, or
 * null if dismissed. `exists` is checked on Enter: an existing name needs a
 * second Enter to replace it.
 */
export function promptPresetName(x: number, y: number, exists: (name: string) => Promise<boolean>): Promise<string | null> {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'preset-name-box';
    const input = document.createElement('input');
    input.type = 'text';
    input.spellcheck = false;
    input.maxLength = 64;
    input.placeholder = 'Preset name';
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
      if (!box.contains(e.target as Node)) finish(null);
    }

    input.addEventListener('input', () => {
      confirmReplace = null;
      hint.textContent = 'Enter to save, Esc to cancel';
      box.classList.remove('preset-name-error');
    });
    input.addEventListener('keydown', async (e) => {
      e.stopPropagation();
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
    });
    input.addEventListener('keyup', (e) => e.stopPropagation());

    document.body.appendChild(box);
    box.style.left = `${Math.max(4, Math.min(x, window.innerWidth - box.offsetWidth - 4))}px`;
    box.style.top = `${Math.max(4, Math.min(y, window.innerHeight - box.offsetHeight - 4))}px`;
    document.addEventListener('mousedown', onOutside, true);
    input.focus();
  });
}

/**
 * Replace the dropdown's preset entries (shown only when it opens for a new
 * window) with one per name, each with a × that deletes it.
 */
export function renderPresetItems(
  dropdown: HTMLElement,
  names: string[],
  onOpen: (name: string) => void,
  onDelete: (name: string) => void,
): void {
  dropdown.querySelectorAll('.preset-only').forEach((el) => el.remove());
  if (names.length === 0) return;

  const heading = document.createElement('div');
  heading.className = 'dropdown-section preset-only';
  heading.textContent = 'Presets';
  dropdown.appendChild(heading);

  for (const name of names) {
    const item = document.createElement('button');
    item.className = 'dropdown-item preset-item preset-only';
    const label = document.createElement('span');
    label.textContent = name;
    const del = document.createElement('span');
    del.className = 'preset-delete';
    del.textContent = '×';
    del.title = `Delete preset "${name}"`;
    del.addEventListener('click', (e) => {
      e.stopPropagation();
      onDelete(name);
    });
    item.append(label, del);
    item.addEventListener('click', () => {
      dropdown.classList.remove('open');
      onOpen(name);
    });
    dropdown.appendChild(item);
  }
}
