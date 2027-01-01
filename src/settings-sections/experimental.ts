/**
 * Settings' Experimental section: a checkbox for each experimental feature (contract.json's
 * experimental.flags), with its description and that it applies at the next start. Each saves the whole
 * section, the ids no flag declares as they were (`experimental` in settings.ts). Left out while no flag
 * is declared.
 */
import { experimentalFlags } from '../experimental';
import type { SectionContext, SectionLoader } from '../settings-rows';
import { restartLink } from './restart';

/** Said under each experimental feature: Termpaper reads them only as it starts (experimental.ts). */
const EXPERIMENTAL_HINT = 'Takes effect when Termpaper next starts.';

export function buildExperimentalSection({ rows, onChanged, loaded, revealRestart }: SectionContext): SectionLoader {
  /** The section's checkboxes, by flag id. */
  const boxes = new Map<string, HTMLInputElement>();
  const flags = experimentalFlags();
  if (flags.length > 0) {
    const parent = rows.addGroup('experimental', 'Experimental');
    for (const flag of flags) {
      const key = `experimental.${flag.id}`;
      const row = document.createElement('div');
      row.className = 'settings-row';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.className = 'settings-checkbox';
      // Named by its setting, as the dev harness finds it.
      input.dataset.setting = key;
      const lbl = document.createElement('span');
      lbl.textContent = flag.label;
      row.append(input, lbl);
      input.addEventListener('change', () => {
        onChanged('experimental', { ...loaded()?.experimental, [flag.id]: input.checked });
      });
      // Found by its label, and by the section's name.
      row.dataset.searchLabel = `${flag.label} (Experimental)`;
      row.dataset.key = key;
      parent.appendChild(row);
      boxes.set(flag.id, input);
      rows.addHint(parent, `${flag.description} ${EXPERIMENTAL_HINT} `).appendChild(restartLink(revealRestart));
    }
  }
  // As saved: this run's may differ until the next start.
  return (settings) => {
    for (const [id, box] of boxes) box.checked = settings.experimental[id] === true;
  };
}
