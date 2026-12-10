/**
 * This window's page recycled when the app asks (src-tauri/src/recycle.rs: its page process past the
 * platform's threshold): only when the window is idle, its session is saved in full, history included, the
 * window is parked (its shells released, every pane's buffer carried: tab-persistence.ts `parkWindow`), and the
 * app ends the page's process; the page that comes back takes the parked window, its shells running on.
 * Not recycled after all, the window takes its shells back (`unpark`). A busy window says why, and is asked
 * again later; one whose session is not saved never goes.
 * The app asks only when every pane's shell is idle at its prompt with nothing running, and checks again
 * before it ends the process (src-tauri/src/pane_idle.rs): a recycle never ends a running program.
 */
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { invoke } from './invoke';
import { log, warnWith } from './log';
import { windowLivePages } from './protocol/live-pages';

/**
 * How long after the last key a window is still taken for in use.
 * @internal Exported for its tests.
 */
export const QUIET_MS = 60_000;

/** How long a recycled page may live on before it takes its process for not ended. */
const ENDED_WITHIN_MS = 30_000;

/** What the check reads of the window. */
interface RecycleView {
  focused: boolean;
  msSinceKey: number;
  /** Panes on their terminal's alternate screen: a full-screen program, which cannot come back. */
  fullScreen: number;
  /** Protocol pages live in the panes. */
  livePages: number;
}

/**
 * Why the window is busy now, or null when it may be recycled.
 * @internal Exported for its tests.
 */
export function busyBecause(v: RecycleView): string | null {
  if (v.focused) return 'focused';
  if (v.msSinceKey < QUIET_MS) return 'typed in the last minute';
  if (v.fullScreen > 0) return 'a full-screen program is running';
  if (v.livePages > 0) return 'a protocol page is live';
  return null;
}

/** The panes' terminals, for the check. */
interface RecycleTabs {
  tabIds(): string[];
  treeOf(tabId: string): { getAllLeaves(): { terminal: { buffer: { active: { type: string } } } }[] } | null;
}

/**
 * Listens for the app's asks; `save` writes the window's session in full and parks it, false if it could
 * not; `unpark` takes the parked window's shells back when the page was not recycled after all.
 */
export function watchRecycle(tabs: RecycleTabs, save: () => Promise<boolean>, unpark: () => Promise<void>): void {
  let lastKey = 0;
  document.addEventListener('keydown', () => { lastKey = Date.now(); }, true);
  let busy = false;
  const ask = async (footprintMb: number): Promise<void> => {
    if (busy) return;
    const fullScreen = tabs.tabIds()
      .flatMap((id) => tabs.treeOf(id)?.getAllLeaves() ?? [])
      .filter((leaf) => leaf.terminal.buffer.active.type === 'alternate').length;
    const why = busyBecause({
      focused: document.hasFocus(),
      msSinceKey: Date.now() - lastKey,
      fullScreen,
      livePages: windowLivePages.pages,
    });
    if (why) {
      invoke('recycle_deferred', { why }).catch(warnWith('recycle', 'Could not say the window is busy:'));
      return;
    }
    busy = true;
    try {
      if (!(await save())) {
        busy = false;
        invoke('recycle_deferred', { why: 'its session is not saved (a termpaper -w window, or closing)' }).catch(warnWith('recycle', 'Could not say the window is busy:'));
        return;
      }
      // The app ends the page's process only when every pane is idle at its prompt (pane_idle.rs);
      // false when one is busy now: asked again later.
      const ended = await invoke<boolean>('recycle_page', { footprintMb }).catch((e) => {
        log.warn('recycle', 'Could not recycle the page:', e);
        return false;
      });
      if (!ended) {
        await unpark();
        busy = false;
        return;
      }
      log.info('recycle', `the page at ${footprintMb} MB is recycled; it comes back with its shells`);
      // Still here a while after: its process was not ended (a WebView2 that refused Page.crash, say).
      setTimeout(() => {
        log.warn('recycle', 'The page lived on after its recycle; it takes its shells back and may be asked again');
        unpark().catch(warnWith('recycle', 'Could not take the shells back:')).finally(() => { busy = false; });
      }, ENDED_WITHIN_MS);
    } catch (e) {
      log.warn('recycle', 'Could not recycle the page:', e);
      busy = false;
    }
  };
  getCurrentWebviewWindow().listen<{ footprintMb: number }>('termpaper://recycle', (event) => { ask(event.payload.footprintMb).catch(warnWith('recycle', 'Could not recycle the page:')); })
    .catch(warnWith('recycle', 'Could not listen for recycling:'));
}
