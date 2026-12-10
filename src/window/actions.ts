/**
 * The window's own controls and actions: minimize, maximize and close, a double click on the strip, the
 * Edit menu's Select All, and Termpaper's actions that are the window's or the app's (Settings >
 * Keyboard, app-actions.ts), whether a key or a menu asks for them.
 */
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { APP_ACTION_EVENT, runAppAction } from '../app-actions';
import { editMenuSelectAll } from '../context-menu';
import { isDoubleClickOnDragRegion } from '../drag-region';
import { invoke } from '../invoke';
import { bindings } from '../key-bindings';
import type { ActionId } from '../keys/bindings';
import { warnWith } from '../log';
import { getSettings } from '../settings';
import { defaultShellOf, listShells } from '../shell-picker';
import type { TabsContext, WindowContext } from './context';

/** Maximized or not, through Termpaper's commands, not the window's: on macOS Tauri's own take the keyboard (window_is_maximized in lib.rs). */
async function toggleMaximized(): Promise<void> {
  await invoke('window_set_maximized', { maximized: !(await invoke<boolean>('window_is_maximized')) });
}

/**
 * macOS: the Edit menu's Select All (src-tauri/src/edit_menu.rs) selects all of the text field with the
 * keyboard, or of the pane that has it.
 */
export function wireEditMenu({ tabManager }: TabsContext): void {
  getCurrentWebviewWindow().listen('edit-select-all', () => {
    editMenuSelectAll(document, tabManager.activeTab ? tabManager.treeOf(tabManager.activeTab)?.focusedLeaf ?? null : null);
  }).catch(warnWith('window', 'Could not hear the Edit menu:'));
}

/** The title bar's minimize, maximize and close buttons, and a double click on the strip. */
export function wireWindowButtons({ win }: WindowContext): void {
  // A double click on the strip maximizes through toggleMaximized too: Tauri's drag region (its document
  // listeners) would toggle it with the window's own calls. Dragging stays Tauri's. (macOS's title bar in
  // the system's frame is macOS's own; on Windows in the system's frame the strip is a real caption: the
  // system has its double click.)
  for (const type of ['mousedown', 'mouseup'] as const) {
    window.addEventListener(type, (e) => {
      if (!isDoubleClickOnDragRegion(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type === 'mousedown') toggleMaximized().catch(warnWith('window', 'maximize failed:'));
    }, true);
  }

  document.getElementById('btn-minimize')?.addEventListener('click', () => {
    win.minimize().catch(warnWith('window', 'minimize failed:'));
  });

  document.getElementById('btn-maximize')?.addEventListener('click', () => {
    toggleMaximized().catch(warnWith('window', 'maximize failed:'));
  });

  document.getElementById('btn-close')?.addEventListener('click', () => {
    win.close().catch(warnWith('window', 'close failed:'));
  });
}

/** The default shell's path and name (Settings' Default shell). */
async function defaultShell(): Promise<{ path: string | null; name: string }> {
  const s = defaultShellOf(await listShells(), getSettings().defaultShell);
  return { path: s?.path ?? null, name: s?.name ?? 'Terminal' };
}

/** Runs one of Termpaper's actions that are the window's or the app's. */
async function runAction({ tabManager, settingsPanel, setManager }: WindowContext, action: ActionId): Promise<void> {
  const ids = tabManager.tabIds();
  const at = tabManager.activeTab !== null ? ids.indexOf(tabManager.activeTab) : -1;
  switch (action) {
    // Open only: a key never closes them (Escape alone does); open already, Settings' search takes the keyboard.
    case 'openSettings': settingsPanel.openOrSearch(); break;
    case 'openWindowSets': setManager.openOnly(); break;
    case 'newTab': { const { path, name } = await defaultShell(); await tabManager.createTab(path, name); break; }
    case 'newWindow': { const { path, name } = await defaultShell(); if (path !== null) await tabManager.createWindow(path, name); break; }
    case 'closeTab': if (tabManager.activeTab !== null) await tabManager.closeTab(tabManager.activeTab); break;
    case 'nextTab': case 'previousTab':
      if (ids.length > 1 && at >= 0) tabManager.switchTab(ids[(at + (action === 'nextTab' ? 1 : ids.length - 1)) % ids.length]!);
      break;
    case 'toggleMaximized': await toggleMaximized(); break;
    default: break;
  }
}

/**
 * Termpaper's own actions that are the window's or the app's: asked for by a key in a pane or a page
 * (APP_ACTION_EVENT), or pressed anywhere else in the window.
 */
export function wireAppActions(ctx: WindowContext): void {
  document.addEventListener(APP_ACTION_EVENT, (e) => {
    runAction(ctx, (e as CustomEvent<ActionId>).detail).catch(warnWith('keys', "Could not do a bound key's action:"));
  });
  // A bound key pressed outside a pane (the tab strip, Settings, a dialog): a pane's own keys are its own
  // (split-view-keys.ts handleKeyAccelerator), which asks for the action itself; Maximize is done here for both.
  document.addEventListener('keydown', (e) => {
    const inPane = e.target instanceof HTMLTextAreaElement && e.target.classList.contains('xterm-helper-textarea');
    const keys = bindings();
    if (keys.matches('toggleMaximized', e)) {
      e.preventDefault();
      if (!e.repeat) runAppAction('toggleMaximized');
      return;
    }
    if (inPane || e.defaultPrevented) return;
    const action = keys.actionOf(e, ['openSettings', 'openWindowSets', 'newTab', 'closeTab', 'nextTab', 'previousTab', 'newWindow']);
    if (!action) return;
    e.preventDefault();
    if (!e.repeat) runAppAction(action);
  });
}
