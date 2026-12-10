/**
 * The app window's page: startup. main() learns how the window was launched and what its platform can
 * do, then runs the wiring steps of src/window/ in order, each over one `WindowContext`
 * (src/window/context.ts). A step that fails is logged, and the independent steps after it still run.
 */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { suppressBrowserMenus } from './context-menu';
import { pageFrame } from './frame';
import { invoke } from './invoke';
import { keyPlatform } from './keys/clipboard-keys';
import { log } from './log';
import { dropOldCarries } from './old-carries';
import { wirePageClipboard } from './page-clipboard';
import { loadSettings } from './settings';
import { stillWhenHidden } from './still-when-hidden';
import { TabManager } from './tab-manager';
import { loadSymbolFont, setConptyBuild } from './terminal';
import { watchWheelGestures } from './wheel-gesture';
import { wireAppActions, wireEditMenu, wireWindowButtons } from './window/actions';
import { applyRunFlags, wirePlatformLook, wireWindowShape } from './window/chrome';
import { wireStep, type LaunchArgs, type PlatformInfo, type WindowBase } from './window/context';
import { wireForeignDrags } from './window/drag';
import { startAppSuiteIfAsked, startDevHarnessIfBuilt, startFrameTraceIfAsked, startReproIfAsked } from './window/harness';
import { wireMenus } from './window/menus';
import { openWindowSession, wireNewTabRequests } from './window/session';
import { makeWindowContext, wireBackgrounds, wireSettingsChanges } from './window/settings';
import { wireUpdates } from './window/updates';
import { wireWindowSetsButton } from './window/window-sets';
import { configureWindows } from './window-options';

async function main() {
  // Nothing moves in a window not shown: WebKit kept what moved there (still-when-hidden.ts).
  stillWhenHidden();
  // The app's page loaded inside a frame (a page navigating itself here) does nothing at all.
  if (window !== window.top) return;
  const root = document.getElementById('termpaper-root');
  const tabBar = document.getElementById('titlebar-tabs');
  if (!root || !tabBar) return;

  // No browser menu (Reload, Inspect) or autoscroll in the app's own document.
  suppressBrowserMenus(document);
  // A program's page with the keyboard asks for its copy and paste keys (page-clipboard.ts).
  wirePageClipboard(window, new AbortController().signal);

  // First: after a reload, the sessions of the page before this one end (they have no pane now).
  await invoke('window_ready').catch((e) => log.warn('startup', 'window_ready failed:', e));
  const launch = await invoke<LaunchArgs>('get_launch_args');
  // Every window this one opens: in the run's profile, and in a self-test run unfocused.
  configureWindows(launch);
  // Windows: the panes' terminals lay out their screens as the ConPTY they run in does.
  setConptyBuild(launch.conptyBuild ?? null);
  // The app suite runs the app as launched; the other suites run in this window alone.
  const appSuite = launch.selfTest === 'app';
  if (launch.selfTest && !appSuite) {
    const { runSelfTest } = await import('./canvas/self-test/index');
    await runSelfTest(launch.selfTest);
    return;
  }

  try {
    dropOldCarries(localStorage);
  } catch (e) {
    log.warn('startup', 'Could not drop old torn-off tab state:', e);
  }

  const platformAsked = askPlatform();
  // Every wheel turn is heard first, so a wheel gesture belongs to where it began (wheel-gesture.ts).
  watchWheelGestures();
  await loadSettings();
  const platform = await platformAsked;
  applyRunFlags(platform);

  const base: WindowBase = {
    win: getCurrentWindow(),
    mac: keyPlatform() === 'mac',
    root, tabBar, launch, platform, appSuite,
    hooks: {
      chromeChanged: () => {},
      onFullScreenSetting: () => {},
      barInAccessory: () => false,
      appMenu: null,
      session: null,
      launching: Promise.resolve(),
    },
  };
  await wirePlatformLook(base);

  // The symbol font before the first pane draws (terminal.ts).
  await loadSymbolFont();
  const tabs = { ...base, tabManager: new TabManager(root, tabBar) };
  await wireStep('the Edit menu', () => wireEditMenu(tabs));
  await wireStep('the dev harness', () => startDevHarnessIfBuilt(tabs));
  await wireStep('the frame trace', () => startFrameTraceIfAsked(tabs));

  const ctx = makeWindowContext(tabs);
  await wireStep('the backgrounds', () => wireBackgrounds(ctx));
  await wireStep('the settings changes', () => wireSettingsChanges(ctx));
  await wireStep('the window shape', () => wireWindowShape(ctx));
  await wireStep('the window buttons', () => wireWindowButtons(ctx));
  await wireStep('the app actions', () => wireAppActions(ctx));
  await wireStep('the window sets button', () => wireWindowSetsButton(ctx));
  await wireStep('the menus', () => wireMenus(ctx));
  await wireStep('the cross-window drags', () => wireForeignDrags(ctx));
  await wireStep('the new tab requests', () => wireNewTabRequests(ctx));

  // Not needed after all (a torn-off tab another window took): the window is gone.
  if (!(await openWindowSession(ctx))) return;

  await wireStep('the app suite', () => startAppSuiteIfAsked(ctx));
  await wireStep('the updates', () => wireUpdates(ctx));
  await wireStep('the split wheel repro', () => startReproIfAsked(ctx));
}

/**
 * What this window can do: Window opacity where it shows (not on a Linux desktop with no compositor),
 * and Linux's primary selection in the panes. Asked while the settings load: the title bar's color
 * needs both, and the window shows the row from the start.
 */
function askPlatform(): Promise<PlatformInfo> {
  return invoke<PlatformInfo>('window_platform').catch((e) => {
    log.warn('startup', 'window_platform failed:', e);
    return {
      windowOpacity: true, primarySelection: false, scrollbar: undefined, traceFrames: false, noMiniSplit: false, reproSplitWheel: false, chrome: undefined, windowRadius: 0,
      // The frame the page was opened in (its first paint's), not Termpaper's: the window's is the run's.
      frame: pageFrame(), mica: false, kwin: false, lateFrames: false, screenSpaceOff: null, experimental: {},
    };
  });
}

main().catch((e) => log.error('startup', 'the window did not start:', e));
