/**
 * Settings > Startup > Default terminal: Termpaper as the system's default terminal (default_terminal.rs).
 * Not a setting in settings.json: the system holds it, so the box shows what the system says, asked each
 * time Settings is built and after each change. Hidden where the system has no way for it; disabled, with
 * the reason under it, where something is missing (Windows: Windows Terminal).
 */
import { invoke } from '../invoke';
import { warnWith } from '../log';

/** The switch as the app reports it (default_terminal.rs `State`). */
export interface DefaultTerminalState {
  supported: boolean;
  available: boolean;
  reason: string | null;
  on: boolean;
}

/** The row's controls, shown as `state` says. */
function showDefaultTerminal(row: HTMLElement, state: DefaultTerminalState | undefined): void {
  // No answer (a test's stub, or an older app): left as it is, hidden.
  if (!state) return;
  const input = row.querySelector<HTMLInputElement>('input')!;
  const hint = row.parentElement?.querySelector<HTMLElement>('.settings-default-terminal-hint');
  row.hidden = !state.supported;
  input.checked = state.on;
  input.disabled = !state.available && !state.on;
  if (hint) {
    hint.hidden = !state.supported || !state.reason || state.on;
    hint.textContent = state.reason ?? '';
  }
}

/** Adds the row (and its hint) to `parent`; it fills itself from the app. */
export function addDefaultTerminal(parent: HTMLElement): HTMLElement {
  const row = document.createElement('div');
  row.className = 'settings-row';
  row.hidden = true;
  const input = document.createElement('input');
  input.type = 'checkbox';
  input.className = 'settings-checkbox';
  input.dataset.setting = 'defaultTerminal';
  const lbl = document.createElement('span');
  lbl.textContent = 'Default terminal';
  lbl.title = 'Programs that open a console window open in Termpaper instead.';
  row.append(input, lbl);
  row.dataset.searchLabel = 'Default terminal';
  row.dataset.key = 'defaultTerminal';
  const hint = document.createElement('div');
  hint.className = 'settings-hint settings-default-terminal-hint';
  hint.hidden = true;
  parent.append(row, hint);

  const show = (state: DefaultTerminalState): void => showDefaultTerminal(row, state);
  invoke<DefaultTerminalState>('default_terminal_state').then(show)
    .catch(warnWith('settings', 'Could not read the default terminal:'));
  input.addEventListener('change', () => {
    const on = input.checked;
    input.disabled = true;
    invoke<DefaultTerminalState>('set_default_terminal', { on })
      .then(show)
      .catch(async (e: unknown) => {
        warnWith('settings', 'Could not change the default terminal:')(e);
        // The box goes back to what the system says; the hint says why it did not change.
        await invoke<DefaultTerminalState>('default_terminal_state').then(show)
          .catch(() => { input.checked = !on; input.disabled = false; });
        hint.hidden = false;
        hint.textContent = String(e);
      });
  });
  return row;
}
