/**
 * What this window opens with, and its window session (window-session.ts): a torn-off tab (claim), a
 * `termpaper -w`/`-W` request (spawn), a shell from [+] or a second instance (shell), a saved window at
 * app start (restore), a window set's window (set, member), a preset (preset), a tab template
 * (template), or, for the first window, the launch window's choice or a new tab. The session is then
 * kept across a reload of the page, and the window recycled when the app asks.
 */
import { emit, listen } from '@tauri-apps/api/event';
import { invoke } from '../invoke';
import { answerUpdatesWhileChoosing, restoreAfterUpdate, runLaunchWindow } from '../launch-popup';
import { log, warnWith } from '../log';
import { watchRecycle } from '../recycle';
import { getSettings } from '../settings';
import { defaultShellOf, listShells } from '../shell-picker';
import { spawnTokenToRun } from '../spawn-token';
import { destroyWindow } from '../window-options';
import { WindowSession, openTemplateTab, parseKwinAt, placeWithKwin, restorePreset } from '../window-session';
import { windowsBack } from '../updates';
import type { WindowContext } from './context';

/** Where a page keeps its window session's id across a reload (`pageStorage`). */
const SESSION_KEY = 'termpaper.windowSession';

/** The page's session storage, if it may be used (it survives a reload of this window). */
function pageStorage(): Storage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/**
 * A second launch handed over a tab ("New Tab" spawn behavior). While the launch window is up, the tab
 * waits for its choice: it would open under it, behind its overlay.
 */
export async function wireNewTabRequests({ tabManager, hooks }: WindowContext): Promise<void> {
  await listen<{ shell: string | null }>('new-tab-requested', (event) => {
    hooks.launching.finally(() => tabManager.createTab(event.payload.shell, event.payload.shell ?? 'Terminal'))
      .catch(warnWith('tab', 'Could not open a tab:'));
  });
}

/**
 * Opens what this window was opened for, and starts its session. Resolves false when the window is not
 * needed after all (a torn-off tab another window took) and has been destroyed.
 */
export async function openWindowSession(ctx: WindowContext): Promise<boolean> {
  const { win, launch, appSuite, tabManager, hooks } = ctx;
  const params = new URLSearchParams(window.location.search);
  const claimToken = params.get('claim');
  // A termpaper -w/-W window: its request, run on the page's first load only (src/spawn-token.ts).
  const spawnWindow = params.has('spawn');
  const spawnToken = spawnTokenToRun(params.get('spawn'), pageStorage());
  const shellParam = params.get('shell');
  const restoreId = params.get('restore');
  const setName = params.get('set');
  const setMember = params.get('member');
  const presetName = params.get('preset');
  const templateName = params.get('template');
  // In the app suite, a window its scenes open to show the launch window, as a plain start does.
  const launchHere = appSuite && params.has('launch');
  // A fresh id until a saved window is restored into this one.
  const session = new WindowSession(tabManager);
  hooks.session = session;
  /** The launch window, in this window: other windows hold their saves until its choice (`launch-chosen`). */
  const showLaunchWindow = async (): Promise<boolean> => {
    // An install meanwhile is answered here, until the session below answers for this window.
    const stopAnswering = await answerUpdatesWhileChoosing().catch((e: unknown) => {
      log.warn('update', 'Could not listen for an update:', e);
      return () => {};
    });
    await invoke('launch_pending', { pending: true }).catch(warnWith('startup', 'launch_pending failed:'));
    const shown = runLaunchWindow(session, tabManager, () => {
      invoke('launch_pending', { pending: false }).catch(warnWith('startup', 'launch_pending failed:'));
      emit('launch-chosen', {}).catch(warnWith('startup', 'Could not say the launch window\'s choice:'));
    });
    hooks.launching = shown;
    try {
      return await shown;
    } finally {
      stopAnswering();
    }
  };

  // This page's window session, kept across a reload of the page (a renderer crash): a reload comes back
  // as the window was, from its own files, never as a fresh start (no launch window, no second session).
  const storage = pageStorage();
  let reloadedId: string | null = null;
  try {
    reloadedId = spawnWindow ? null : storage?.getItem(SESSION_KEY) ?? null;
  } catch {
    reloadedId = null;
  }

  let opened = false;
  try {
    if (reloadedId) {
      opened = await session.restoreOwn(reloadedId);
    } else if (claimToken) {
      opened = await tabManager.adoptTab(claimToken);
      if (!opened) {
        // Opened for a tab another window took (one it was dropped on, answering late): not needed.
        await destroyWindow();
        return false;
      }
      // KDE on Wayland: where the pointer dropped it, by KWin (tab-drop.ts tearOffTab).
      const kwinAt = parseKwinAt(params.get('kwinAt'));
      if (kwinAt) placeWithKwin(kwinAt).catch(warnWith('tab', 'Could not place the torn-off window:'));
    } else if (spawnToken) {
      // The caller's shell, kept for the tab's later splits; the request itself is the app's (create_session).
      await tabManager.createTab(shellParam, params.get('shellName') || 'Terminal', { spawn: spawnToken });
      opened = true;
    } else if (shellParam) {
      await tabManager.createTab(shellParam, params.get('shellName') || shellParam);
      opened = true;
    } else if (restoreId) {
      opened = await session.restoreOwn(restoreId, params.get('as') === 'was');
    } else if (setName && setMember) {
      opened = await session.restoreSetWindow(setName, setMember);
    } else if (presetName) {
      opened = await restorePreset(presetName, tabManager);
    } else if (templateName) {
      opened = await openTemplateTab(templateName, tabManager);
    } else if (launchHere) {
      opened = await showLaunchWindow();
    } else if (win.label === 'main') {
      // Only the app's first window shows the launch window; a --shell launch asks for a fresh one. In
      // the app suite it opens with a tab (its scenes open the launch window themselves). With no launch
      // window, the saved files that are not the last state go now (they would after its choice).
      // After an install over Termpaper (src-tauri/src/updates.rs): its windows back at once, as they were.
      const updated = !launch.shell && !appSuite ? windowsBack(await invoke<string[] | null>('update_restore').catch(() => null)) : null;
      if (updated) {
        opened = await restoreAfterUpdate(session, updated);
      } else if (!launch.shell && getSettings().showLaunchWindow && !appSuite) {
        opened = await showLaunchWindow();
      } else {
        await WindowSession.pruneAtStart().catch(warnWith('session', 'Could not discard old windows:'));
        if (launch.shell) {
          await tabManager.createTab(launch.shell, launch.shell);
          opened = true;
        }
      }
    }
  } catch (e) {
    log.warn('startup', 'Could not open the saved layout:', e);
  }
  if (!opened && tabManager.tabCount === 0) {
    // Its shell (none: Settings' Default shell, by its name).
    const name = launch.shell ?? defaultShellOf(await listShells(), getSettings().defaultShell)?.name ?? 'Terminal';
    await tabManager.createTab(launch.shell, name);
  }
  // A window opened for a termpaper -w/-W request is not kept for the next start. One opened while the
  // first window's launch window is up (a second launch's) saves nothing until a choice is made there:
  // it would become the last state in its stead.
  const held = !spawnWindow && !launchHere && win.label !== 'main'
    && await invoke<boolean>('launch_pending', { pending: null }).catch(() => false);
  session.start({ persist: !spawnWindow && !held });
  if (held) {
    const unlisten = await listen('launch-chosen', () => {
      session.keep();
      unlisten();
    });
    // Chosen meanwhile: kept now, and the listener is not needed.
    if (!(await invoke<boolean>('launch_pending', { pending: null }).catch(() => false))) {
      session.keep();
      unlisten();
    }
  }
  try {
    storage?.setItem(SESSION_KEY, session.id);
  } catch {
    // No page storage: a reload starts afresh.
  }
  // Recycled when the app asks and the window is idle: it comes back from what this saves (recycle.ts).
  watchRecycle(tabManager, () => session.saveAndPark(), () => session.unpark());
  return true;
}
