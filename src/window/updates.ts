/**
 * Updates as the window starts: the first window's check a while after it opened, and every window's
 * gear told when a package upgraded under this run (or an app replaced in Applications).
 */
import { listen } from '@tauri-apps/api/event';
import { warnWith } from '../log';
import { getSettings } from '../settings';
import { checksAtStart, START_CHECK_DELAY_MS, UPDATE_REPLACED_EVENT } from '../updates';
import type { WindowContext } from './context';

/** The check for updates at start, and a replaced app heard. */
export function wireUpdates({ win, launch, updates }: WindowContext): void {
  // The check for updates at start: the first window's, a while after it opened.
  if (win.label === 'main') {
    setTimeout(() => {
      updates.loadStatus()
        .then((status) => {
          const on = checksAtStart({ setting: getSettings().checkForUpdates, installed: status.installed, firstWindow: true, selfTest: !!launch.selfTest });
          return on ? updates.check(true) : undefined;
        })
        .catch(warnWith('update', 'The check for updates failed:'));
    }, START_CHECK_DELAY_MS);
  }
  // A package upgraded under this run (or an app replaced in Applications): every window's gear says so
  // as soon as the app sees it (updates.rs `watch_replaced`).
  const lookAgain = (): void => { updates.loadStatus(true).catch(warnWith('update', 'update_status failed:')); };
  // Not awaited: a failure to listen leaves the rest of startup to run.
  listen(UPDATE_REPLACED_EVENT, lookAgain).catch(warnWith('update', 'Could not listen for a replaced app:'));
  // A replacement seen before this window listened (it opened meanwhile) was told to the others only.
  lookAgain();
}
