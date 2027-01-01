/** Settings' Font section: the installed monospace fonts, each listed in its own face, a preview, the font size and the terminal's padding. */
import { invoke } from '../invoke';
import { log } from '../log';
import { px, type SectionContext, type SectionLoader } from '../settings-rows';
import { fontStack } from '../terminal';

/** The Font size slider's largest size (px). */
const FONT_SIZE_MAX = 32;
/** The preview's line height, as a share of the font size: room for the largest size's line. */
const PREVIEW_LINE = 1.25;

export function buildFontSection({ rows, onChanged }: SectionContext): SectionLoader {
  const font = rows.addGroup('font', 'Font');

  // Installed monospace fonts, each listed in its own face; applied as soon as it is selected.
  const row = document.createElement('div');
  row.className = 'settings-row';
  const lbl = document.createElement('span');
  lbl.textContent = 'Font';
  lbl.className = 'settings-label settings-label-wide';
  const select = document.createElement('select');
  select.className = 'settings-select settings-font-select';
  const apply = () => onChanged('fontFamily', select.value);
  select.addEventListener('input', apply);
  select.addEventListener('change', apply);
  row.appendChild(lbl);
  row.appendChild(select);
  row.dataset.searchLabel = 'Font';
  row.dataset.key = 'fontFamily';
  font.appendChild(row);

  const ensureFontOption = (family: string): void => {
    if (Array.from(select.options).some((o) => o.value === family)) return;
    const option = document.createElement('option');
    option.value = family;
    option.textContent = family;
    option.style.fontFamily = `"${family}", monospace`;
    select.appendChild(option);
  };

  invoke<string[]>('list_monospace_fonts').then((fonts) => {
    // Rebuild in sorted order; keep the saved font even if it isn't installed.
    const current = select.value;
    select.replaceChildren();
    for (const family of fonts) ensureFontOption(family);
    if (current) {
      ensureFontOption(current);
      select.value = current;
    }
  }).catch((err) => log.warn('settings', 'Could not list fonts:', err));

  const preview = document.createElement('div');
  preview.textContent = 'The quick brown fox 0O 1lI {}[] => !=';
  preview.className = 'settings-font-preview';
  // One height, the largest size's line: the Font size slider under it stays put as the size changes (a
  // double click's first press sets the size under the pointer; a preview that shrank moved the slider away
  // from the second).
  const line = `${Math.ceil(FONT_SIZE_MAX * PREVIEW_LINE)}px`;
  preview.style.height = line;
  preview.style.lineHeight = line;
  font.appendChild(preview);

  rows.addSlider(font, 'fontSize', 'Font size', 8, FONT_SIZE_MAX, 1, px);
  rows.addSlider(font, 'terminalPadding', 'Terminal padding', 0, 32, 1, px);

  return (settings) => {
    ensureFontOption(settings.fontFamily);
    select.value = settings.fontFamily;
    preview.style.fontFamily = fontStack(settings.fontFamily);
    preview.style.fontSize = `${settings.fontSize}px`;
  };
}
