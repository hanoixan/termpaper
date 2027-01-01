/**
 * Restart Termpaper (Settings > Startup's last row): the program started again with every window and
 * shell, no update needed (`app_restart`, updates.rs). The settings that apply only at the next start
 * link to it (`restartLink`).
 */
import { invoke } from '../invoke';

/** The row's id, and its button's: the links find the button by it. */
const RESTART_ROW_ID = 'settings-restart-row';
export const RESTART_BUTTON_ID = 'settings-restart-button';

/**
 * The Restart Termpaper row, at the end of `parent`. Pressed, the button is off while the restart is under
 * way (this run ends when it works); a failure says why under it, and the button is on again.
 */
export function addRestartRow(parent: HTMLElement): void {
  const row = document.createElement('div');
  row.className = 'settings-row settings-restart';
  row.id = RESTART_ROW_ID;
  const text = document.createElement('span');
  text.className = 'settings-label settings-label-wide';
  text.textContent = 'Windows and shells are kept.';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'settings-button';
  button.id = RESTART_BUTTON_ID;
  button.textContent = 'Restart Termpaper';
  const why = document.createElement('div');
  why.className = 'settings-hint settings-hint-flush settings-error';
  why.hidden = true;
  button.addEventListener('click', () => {
    button.disabled = true;
    why.hidden = true;
    invoke('app_restart').catch((e: unknown) => {
      why.textContent = `Termpaper could not restart: ${e instanceof Error ? e.message : String(e)}`;
      why.hidden = false;
      button.disabled = false;
    });
  });
  row.append(text, button, why);
  row.dataset.searchLabel = 'Restart Termpaper';
  parent.appendChild(row);
}

/** A link to the Restart Termpaper button: `reveal` shows and focuses it, never presses it. */
export function restartLink(reveal: () => void): HTMLButtonElement {
  const link = document.createElement('button');
  link.type = 'button';
  link.className = 'settings-link';
  link.textContent = 'Restart Termpaper';
  link.addEventListener('click', reveal);
  return link;
}
