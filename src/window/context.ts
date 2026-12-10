/**
 * The window's shared state for main.ts's startup steps (the other files of src/window/).
 *
 * main() builds it in three stages as startup goes on: `WindowBase` (what the launch and the platform
 * said), `TabsContext` (with the window's TabManager) and `WindowContext` (with Settings, the background
 * page and the window set manager). Each `wire*` step takes the stage it needs; `WindowHooks` holds what
 * a later step fills in for an earlier one's listeners.
 */
import type { getCurrentWindow } from '@tauri-apps/api/window';
import type { AppMenu } from '../app-menu';
import type { BackgroundPage } from '../background-page';
import { log } from '../log';
import type { PlatformScrollBar } from '../scroll-bar';
import type { SettingsPanel } from '../settings-panel';
import type { TabManager } from '../tab-manager';
import type { Updates } from '../updates';
import type { WindowSession } from '../window-session';
import type { WindowSetManager } from '../window-set-manager';

/** How the app launched this window (`get_launch_args`). */
export interface LaunchArgs {
  shell: string | null;
  selfTest: string | null;
  webviewDataDir: string | null;
  unfocused?: boolean;
  conptyBuild?: number | null;
}

/** What this window can do on its platform, and the run's diagnostics flags (`window_platform`). */
export interface PlatformInfo {
  windowOpacity: boolean;
  primarySelection: boolean;
  scrollbar?: PlatformScrollBar;
  traceFrames?: boolean;
  noMiniSplit?: boolean;
  reproSplitWheel?: boolean;
  chrome?: unknown;
  windowRadius?: number;
  frame?: unknown;
  mica?: boolean;
  kwin?: boolean;
  lateFrames?: boolean;
  screenSpaceOff?: string | null;
  experimental?: unknown;
}

/** What a later step fills in for an earlier step's listeners (each starts as a no-op). */
export interface WindowHooks {
  /** The chrome's colors changed (the platform's, the window's focus). */
  chromeChanged: () => void;
  /** Settings' Hide menu bar when maximized, to full screen mode (once the bar is found). */
  onFullScreenSetting: (on: boolean) => void;
  /** The bar is in macOS's full screen title bar's window: its + and [+] lists are native menus (full-screen.ts). */
  barInAccessory: () => boolean;
  /** macOS: Termpaper's menus in the system's menu bar (app-menu.ts), once the bar's lists are known. */
  appMenu: AppMenu | null;
  /** This window's session (window-session.ts), once it is made. */
  session: WindowSession | null;
  /** The launch window's choice while it is up: a requested tab waits for it. */
  launching: Promise<unknown>;
}

/** What startup knows before the window's tabs are made. */
export interface WindowBase {
  readonly win: ReturnType<typeof getCurrentWindow>;
  /** macOS: the system's menu bar has Termpaper's menus (app-menu.ts). */
  readonly mac: boolean;
  readonly root: HTMLElement;
  readonly tabBar: HTMLElement;
  readonly launch: LaunchArgs;
  readonly platform: PlatformInfo;
  /** The app suite runs the app as launched (its scenes in this run's windows). */
  readonly appSuite: boolean;
  readonly hooks: WindowHooks;
}

/** The window once its TabManager is made. */
export interface TabsContext extends WindowBase {
  readonly tabManager: TabManager;
}

/** The whole window: its tabs, Settings, the background page and the window set manager. */
export interface WindowContext extends TabsContext {
  /** The title bar's gear. */
  readonly settingsButton: HTMLElement | null;
  readonly updates: Updates;
  readonly settingsPanel: SettingsPanel;
  readonly backgroundPage: BackgroundPage;
  readonly setManager: WindowSetManager;
}

/** Runs one startup step; a failure is logged, and the steps after it still run. */
export async function wireStep(name: string, step: () => unknown): Promise<void> {
  try {
    await step();
  } catch (e) {
    log.warn('startup', `${name} failed:`, e);
  }
}
