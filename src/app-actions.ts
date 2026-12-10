/**
 * Termpaper's own actions that are the window's or the app's (Settings, tabs, windows, the window's size),
 * as a key bound to one asks for them (keys/bindings.ts): wherever the key was pressed (a pane, a page, the
 * tab strip, Settings), it comes here, and window/actions.ts does it.
 */
import type { ActionId } from './keys/bindings';

/** The event window/actions.ts hears, with the action in its detail. */
export const APP_ACTION_EVENT = 'termpaper-app-action';

/** Asks window/actions.ts to do `action`. */
export function runAppAction(action: ActionId): void {
  document.dispatchEvent(new CustomEvent<ActionId>(APP_ACTION_EVENT, { detail: action }));
}
