import { invoke } from './invoke';
import { watchRecycle } from './recycle';
import { stillWhenHidden } from './still-when-hidden';
import { isDoubleClickOnDragRegion } from './drag-region';
import { emit, emitTo, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { TabManager, setNewDropdownMode, NewButtonMode } from './tab-manager';
import { dropLanding, type DropPointer } from './tab-drag';
import { DragPlace, pagePlaceOf, toPage } from './drag-screen';
import { defaultShellOf, listShells, onShellsChanged, shellsChanged, shellsFileStatus, type ShellInfo } from './shell-picker';
import { AppMenu } from './app-menu';
import { keyPlatform } from './keys/clipboard-keys';
import { bindings, tellPagesKeys } from './key-bindings';
import { APP_ACTION_EVENT, runAppAction } from './app-actions';
import type { ActionId } from './keys/bindings';
import { freezeExperimental } from './experimental';
import { loadSettings, reloadSettings, setOnSettingsChanged, updateSetting, getSettings, computeTerminalTheme, terminalColorTransform, applyInitial, setWindowOpacitySupported, transparentPanes, setRedrawTerminals, themeModeChanged } from './settings';
import { onThemeMode, showInitialMode } from './theme';
import { BackgroundPage, hearSound, setBackgroundWindowLabel, type SoundFrame } from './background-page';
import { remakePanePages, setPanePagesMinimized } from './pane-backdrop';
import { BAR_ACCESSORY_APP_EVENT, BAR_ACCESSORY_EVENT, FullScreen, MENU_BAR_APP_EVENT, MENU_BAR_EVENT, menuBarInPage } from './full-screen';
import { popupMenu, setPageHeightPt } from './native-menu';
import { newDropdownItems, parseChoice, renderShellItems } from './new-dropdown-menu';
import { onScreenSpaceFailure, startScreenSpace } from './screen-space';
import { setPrimarySelection } from './primary-selection';
import { applyColors, applyTerminalPadding, fontStack, loadSymbolFont, paneFontSize, setConptyBuild } from './terminal';
import { SettingsPanel } from './settings-panel';
import { getWindowAudio } from './audio/window-audio';
import { applyPaneHeaderSettings } from './pane-header';
import { applyCursor } from './cursor-style';
import { applyTabLook } from './tab-look';
import {
  WindowSession, deletePreset, deleteTemplate, listPresets, listTemplates, openPresetWindow, openTemplateTab,
  openTemplateWindow, parseKwinAt, placeWithKwin, presetExists, restorePreset, savePreset, saveTemplate, setKwinPlaces, templateExists,
} from './window-session';
import { promptPresetName, renderSavedItems } from './preset-ui';
import { restoreAfterUpdate, runLaunchWindow } from './launch-popup';
import { checksAtStart, START_CHECK_DELAY_MS, UPDATE_REPLACED_EVENT, Updates } from './updates';
import { WindowSetManager } from './window-set-manager';
import { createWindowSet, deleteWindowSet, listWindowSets, openWindows, setAutoUpdate, setFileNames } from './window-sets';
import { dropOldCarries } from './old-carries';
import { configureWindows, destroyWindow } from './window-options';
import { editMenuSelectAll, suppressBrowserMenus } from './context-menu';
import { wirePageClipboard } from './page-clipboard';
import { log, warnWith } from './log';
import { startFrameTrace } from './frame-trace';
import { miniSplitOff, setMiniSplitOff } from './mini-split';
import type { Terminal } from '@xterm/xterm';
import { spawnTokenToRun } from './spawn-token';
import { bandFollowsMaximized, scrollBarLook, setPlatformScrollBar, setWindowMaximized, watchScale } from './scroll-bar';
import type { PlatformScrollBar } from './scroll-bar';
import { watchWheelGestures } from './wheel-gesture';
import { setLateFrames } from './late-frames';
import { applyChrome, roundsCorners, setPlatformChrome, setWindowActive, setWindowRadius, setWindowSquare } from './chrome';
import { onTopBandPress, pageFrame, setFrame, setTabStripHeight, systemFrame } from './frame';

/** How long after a window resize whether it is minimized is asked (once the resizes have settled). */
const MINIMIZED_ASK_MS = 100;

/** How long after a window resize its maximized state is asked (once the resize has settled). */
const MAXIMIZED_ASK_MS = 150;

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
  const launch = await invoke<{ selfTest: string | null; webviewDataDir: string | null; unfocused?: boolean; conptyBuild?: number | null }>('get_launch_args');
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

  // What this window can do: Window opacity where it shows (not on a Linux desktop with no compositor),
  // and Linux's primary selection in the panes. Asked while the settings load: the title bar's color
  // needs both, and the window shows the row from the start.
  const platformAsked = invoke<{
    windowOpacity: boolean; primarySelection: boolean; scrollbar?: PlatformScrollBar; traceFrames?: boolean; noMiniSplit?: boolean; reproSplitWheel?: boolean;
    chrome?: unknown; windowRadius?: number; frame?: unknown; mica?: boolean; kwin?: boolean; lateFrames?: boolean;
    screenSpaceOff?: string | null; experimental?: unknown;
  }>('window_platform').catch((e) => {
    log.warn('startup', 'window_platform failed:', e);
    return {
      windowOpacity: true, primarySelection: false, scrollbar: undefined, traceFrames: false, noMiniSplit: false, reproSplitWheel: false, chrome: undefined, windowRadius: 0,
      // The frame the page was opened in (its first paint's), not Termpaper's: the window's is the run's.
      frame: pageFrame(), mica: false, kwin: false, lateFrames: false, screenSpaceOff: null, experimental: {},
    };
  });
  // Load settings before creating tabs
  // Every wheel turn is heard first, so a wheel gesture belongs to where it began (wheel-gesture.ts).
  watchWheelGestures();
  await loadSettings();
  const platform = await platformAsked;
  // The run's experimental flags (experimental.ts), before anything they gate is made: settings.json's as
  // Termpaper started, the same in every window of the run (none, every flag off, if window_platform failed).
  freezeExperimental(platform.experimental);
  // The run's window frame (frame.ts), before the row is colored: the system's has the system's color.
  setFrame(platform.frame);
  // KDE on Wayland: KWin places and tells this window's place (window-session.ts).
  setKwinPlaces(!!platform.kwin);
  // WSLg without WebKit's DMA-BUF renderer: each terminal drawing is followed by one more (late-frames.ts).
  setLateFrames(!!platform.lateFrames);
  if (platform.lateFrames) log.info('render', 'WSLg with the DMA-BUF renderer off: each terminal drawing is followed by one more');
  // The platform's chrome colors, for the title bar row while Settings has none of its own: at once, so
  // the row never shows Termpaper's own color first (chrome.ts). An inactive window's row is in the
  // platform's color for one (Windows' accent, KDE's Inactive group): the OS window's focus, heard from
  // here on, then asked, so no change between is missed. Each change the platform makes reaches this
  // window alone (its own target: another window's macOS appearance is that window's).
  const win = getCurrentWindow();
  /** macOS: the system's menu bar has Termpaper's menus (app-menu.ts). */
  const mac = keyPlatform() === 'mac';
  // Its background pages' seed is the window's (background-options.ts `seedOf`).
  setBackgroundWindowLabel(win.label);
  let chromeChanged = () => applyChrome(getSettings());
  // Settings' Theme (theme.ts): the mode the app says comes with the platform's colors (`setPlatformChrome`).
  // Dark until it says.
  showInitialMode();
  await win.onFocusChanged(({ payload: focused }) => {
    setWindowActive(focused);
    chromeChanged();
  }).catch(warnWith('window', 'Could not watch the window\'s focus:'));
  await getCurrentWebviewWindow().listen<unknown>('platform-chrome', (event) => {
    setPlatformChrome(event.payload);
    chromeChanged();
  }).catch(warnWith('window', 'Could not hear the platform\'s chrome colors:'));
  setPlatformChrome(platform.chrome);
  setWindowActive(await win.isFocused().catch(() => true));
  applyChrome(getSettings());
  // Window audio (spec 4.4): mute per the setting, and hear when the window plays audio.
  getWindowAudio().start(getSettings().windowAudioStartsMuted).catch((err) => log.warn('audio', 'Could not start watching the window\'s audio:', err));

  setWindowOpacitySupported(platform.windowOpacity);
  setPrimarySelection(platform.primarySelection);
  // The panes' scroll bar as the platform's own, before the first pane (scroll-bar.ts).
  setPlatformScrollBar(platform.scrollbar);
  // The corners the page rounds (Linux; chrome.ts).
  setWindowRadius(platform.windowRadius);
  // TERMPAPER_NO_MINI_SPLIT=1: none, to tell the mini split's part in a stall (with TERMPAPER_TRACE_FRAMES).
  setMiniSplitOff(!!platform.noMiniSplit);

  // The symbol font before the first pane draws (terminal.ts).
  await loadSymbolFont();
  const tabManager = new TabManager(root, tabBar);
  // macOS: the Edit menu's Select All (src-tauri/src/edit_menu.rs) selects all of the text field with the
  // keyboard, or of the pane that has it.
  getCurrentWebviewWindow().listen('edit-select-all', () => {
    editMenuSelectAll(document, tabManager.activeTab ? tabManager.treeOf(tabManager.activeTab)?.focusedLeaf ?? null : null);
  }).catch(warnWith('window', 'Could not hear the Edit menu:'));
  // A development build's side of the dev harness (dev-harness/bridge.ts), before anything waits on the user
  // (the launch window): a release build defines __DEV_HARNESS__ false, so its bundle has none of it.
  if (__DEV_HARNESS__ && !launch.selfTest) {
    const { startDevHarness } = await import('./dev-harness/bridge');
    await startDevHarness(tabManager).catch((e) => log.warn('dev-harness', 'the bridge did not start:', e));
  }
  // TERMPAPER_TRACE_FRAMES=1: a line a second of frame timings in termpaper.log while the window draws.
  if (platform.traceFrames) {
    startFrameTrace({
      terminals: () => {
        const all: Terminal[] = [];
        tabManager.forEachTerminal((terminal, leaf) => {
          all.push(terminal);
          if (leaf.miniSplit.terminal) all.push(leaf.miniSplit.terminal);
        });
        return all;
      },
      renderers: () => {
        const shown: string[] = [];
        tabManager.forEachTerminal((_, leaf) => {
          if (leaf.container.offsetParent === null) return;
          shown.push(leaf.renderer.mode);
          if (leaf.miniSplit.isOpen) shown.push(`mini split ${leaf.miniSplit.rendererMode ?? 'dom'}`);
        });
        return shown;
      },
      backgroundImage: () => transparentPanes(),
      miniSplitOff,
    });
  }

  // Settings panel
  const settingsButton = document.getElementById('titlebar-settings');
  // Updates (updates.ts): Settings' Updates, and a dot on the gear while one is available.
  const updates = new Updates();
  updates.onChange((view) => settingsButton?.classList.toggle('tp-has-update', view.marked));
  const settingsPanel = new SettingsPanel(updateSetting, {
    updates,
    windowOpacity: platform.windowOpacity,
    systemFrame: systemFrame(),
    mica: !!platform.mica,
    opener: settingsButton ?? undefined,
    focusPaneOf: (el) => tabManager.forEachTerminal((terminal, leaf) => { if (leaf.container.contains(el)) terminal.focus(); }),
    // Settings' Load again for a background page that could not be opened, or was left out for safety.
    backgroundRetry: () => backgroundPage.apply(getSettings(), true),
    screenSpaceOff: platform.screenSpaceOff ?? null,
  });
  document.body.appendChild(settingsPanel.element);
  settingsPanel.loadValues(getSettings());

  // The background webpage (Settings' Background type: Webpage): one frame behind every pane of the window.
  // A focus its page takes is turned back to the pane that has the window's focus.
  // Why the page is not shown, in Settings under its address.
  const backgroundPage = new BackgroundPage(root, () => tabManager.forEachTerminal((terminal, leaf) => {
    if (leaf.container.classList.contains('split-view-leaf-focused') && leaf.container.offsetParent !== null) terminal.focus();
  }), (why) => settingsPanel.showBackgroundError(why));
  // A window minimized or shown again changes its size (WebView2 keeps a minimized window's page visible):
  // asked once a run of resizes has settled, not at each.
  let askingMinimized: ReturnType<typeof setTimeout> | null = null;
  win.onResized(() => {
    if (askingMinimized !== null) clearTimeout(askingMinimized);
    askingMinimized = setTimeout(() => {
      askingMinimized = null;
      win.isMinimized().then((on) => {
        backgroundPage.setMinimized(on);
        setPanePagesMinimized(on);
      }).catch(warnWith('window', 'isMinimized failed:'));
    }, MINIMIZED_ASK_MS);
  }).catch(warnWith('window', 'Could not watch the window size:'));
  // Screen space backgrounds (screen-space.ts): the window follows its place on the desktop while Settings
  // asks for it, where it can be had.
  onScreenSpaceFailure((why) => settingsPanel.showScreenSpaceError(why));
  startScreenSpace(platform.screenSpaceOff ?? null);
  // Windows: a frame's own process ended: the background page is made again (crash.rs).
  getCurrentWebviewWindow().listen('termpaper://frame-gone', () => {
    backgroundPage.remake();
    remakePanePages();
  })
    .catch(warnWith('window', 'Could not hear of frames ending:'));
  // The system's sound, for the window's background pages (its own and its panes') that listen (system_sound.rs).
  getCurrentWebviewWindow().listen<SoundFrame>('termpaper://sound', (e) => hearSound(e.payload))
    .catch(warnWith('window', 'Could not hear the system sound:'));

  // When settings change, update all terminal themes, and each pane's background (its own over the window's).
  // Windows, in the system's frame: Mica under the strip as Settings has it. Off, nothing is set: the
  // backdrop is the system's choice until Mica is turned on.
  let micaOn = false;
  // Windows, the system's frame: a press in the top band over the tabs resizes the window (frame.ts).
  onTopBandPress((part) => {
    invoke('window_resize_from_top', { corner: part === 'left' }).catch(warnWith('window', 'window_resize_from_top failed:'));
  });
  const applyMica = (on: boolean) => {
    if (!platform.mica || on === micaOn) return;
    micaOn = on;
    // The title row lets Mica through (titlebar.css), else it is one opaque color.
    document.documentElement.classList.toggle('tp-mica', on);
    invoke('window_set_mica', { on }).catch(warnWith('window', 'window_set_mica failed:'));
  };
  applyMica(getSettings().windowMica);
  /** Settings' Hide menu bar when maximized, to full screen mode (below, once the bar is found). */
  let onFullScreenSetting: (on: boolean) => void = () => {};
  // The bar is in macOS's full screen title bar's window: its + and [+] lists are native menus (full-screen.ts).
  let barInAccessory: () => boolean = () => false;
  /** Whether the strip's height has been told to the frame (window_set_strip_height) in this window. */
  let stripSent = false;
  let keysTold: unknown = getSettings().keyBindingLists;
  /** macOS: Termpaper's menus in the system's menu bar (app-menu.ts), once the bar's lists are known (below). */
  let appMenu: AppMenu | null = null;
  // The window's background shown or gone: every terminal drawn again over it (settings.ts setRedrawTerminals).
  setRedrawTerminals(() => tabManager.forEachTerminal((terminal, leaf) => {
    terminal.refresh(0, terminal.rows - 1);
    const strip = leaf.miniSplit.terminal;
    strip?.refresh(0, strip.rows - 1);
  }));
  setOnSettingsChanged((settings) => {
    // Settings > Keyboard changed: the pages are told which keys are Termpaper's now.
    if (settings.keyBindingLists !== keysTold) {
      keysTold = settings.keyBindingLists;
      tellPagesKeys();
      appMenu?.changed();
    }
    applyMica(settings.windowMica);
    onFullScreenSetting(settings.hideBarWhenMaximized);
    const theme = computeTerminalTheme();
    const themeText = JSON.stringify(theme);
    const transform = terminalColorTransform();
    backgroundPage.apply(settings);

    const scrollBar = scrollBarLook(settings);
    tabManager.forEachTerminal((terminal, leaf) => {
      // Its text over a background or not, as it changes (pane-backdrop.ts tells the renderers).
      leaf.backdrop.apply(settings);
      leaf.scrollBar.apply(scrollBar);
      applyColors(terminal, theme, themeText, transform);
      applyTerminalPadding(terminal, settings.terminalPadding);
      const family = fontStack(settings.fontFamily);
      if (terminal.options.fontFamily !== family) terminal.options.fontFamily = family;
      const { size } = paneFontSize(settings.fontSize, leaf.fontOffset);
      if (terminal.options.fontSize !== size) terminal.options.fontSize = size;
      applyPaneHeaderSettings(leaf.header, settings);
      applyCursor(terminal, settings);
      if (leaf.miniSplit.terminal) applyCursor(leaf.miniSplit.terminal, settings);
      leaf.miniSplit.update();
      leaf.fit();
      leaf.protocol.resized();
      leaf.protocol.setContentMode(settings.allowPageContent);
      // Remember previous commands turned off: its commands forgotten now, so on again starts from none.
      leaf.commandHistory.settingChanged();
    });
    tabManager.applyTabActivityVisibility(settings.showTabActivity);
    // The tabs' sizes (tab-look.ts): the strip as tall as they want, the frame allowing; Windows' system
    // frame extends DWM's frame under it.
    const strip = applyTabLook(settings);
    // Told at the start too, not only at a change: the frame never keeps another window's.
    if (setTabStripHeight(strip) || !stripSent) {
      stripSent = true;
      invoke('window_set_strip_height', { height: strip }).catch(warnWith('window', 'window_set_strip_height failed:'));
    }
    tabManager.applyTabLook();
    tabManager.applyViewTabOnHover(settings.viewTabOnHover);
    tabManager.recolorActivity();
    tabManager.applyFocusSizes();
    settingsPanel.loadValues(settings);
  });

  // Apply initial settings (opacity, theme)
  applyInitial();
  // A new mode (theme.ts) from here on recolors the panes (their scheme), the background and the chrome.
  onThemeMode(() => themeModeChanged());

  // The resize band follows the window's scale (on Linux it grows with GTK's): a move to a screen of
  // another scale places every pane's scroll bar out of it again.
  const placeScrollBars = () => {
    const look = scrollBarLook(getSettings());
    tabManager.forEachTerminal((_, leaf) => leaf.scrollBar.apply(look));
  };
  watchScale(placeScrollBars);

  // The settings button (the gear). Its press takes no keyboard: the panel takes it as it opens (Esc closes it there),
  // and what had it before gets it back when the panel closes.
  settingsButton?.addEventListener('mousedown', (e) => e.preventDefault());
  settingsButton?.addEventListener('click', () => {
    settingsPanel.toggle();
  });

  // Each pane takes its session's output, exit and the rest through a channel of its own (output-flow.ts).

  // Window controls

  // The chrome's colors changed (the platform's, the window's focus): the tabs' activity glyphs and the
  // Settings panel's System color with the row.
  chromeChanged = () => {
    applyChrome(getSettings());
    tabManager.recolorActivity();
    settingsPanel.loadValues(getSettings());
  };


  // A maximized window has no resize band: its scroll bars go to the screen's edge (scroll-bar.ts); and a
  // maximized, full-screen or tiled one no rounded corners (chrome.ts). Asked once a resize has settled,
  // where the platform has either at all.
  if (bandFollowsMaximized() || roundsCorners()) {
    let asking: ReturnType<typeof setTimeout> | null = null;
    const askMaximized = () => {
      invoke<boolean>('window_is_maximized')
        .then((on) => { if (setWindowMaximized(on)) placeScrollBars(); })
        .catch(warnWith('window', 'window_is_maximized failed:'));
      if (!roundsCorners()) return;
      invoke<boolean>('window_corners_square')
        .then((on) => { if (setWindowSquare(on)) placeScrollBars(); })
        .catch(warnWith('window', 'window_corners_square failed:'));
    };
    askMaximized();
    win.onResized(() => {
      if (asking !== null) clearTimeout(asking);
      asking = setTimeout(() => {
        asking = null;
        askMaximized();
      }, MAXIMIZED_ASK_MS);
    }).catch(warnWith('window', 'Could not watch the window size:'));
  }

  // The system's frame leaves the strip room that changes with the window: macOS's full screen,
  // Windows' maximize (no resize band) and DPI. Asked again once a resize has settled.
  if (systemFrame()) {
    let asking: ReturnType<typeof setTimeout> | null = null;
    const askFrame = () => {
      if (asking !== null) clearTimeout(asking);
      asking = setTimeout(() => {
        asking = null;
        invoke<unknown>('window_frame').then(setFrame).catch(warnWith('window', 'window_frame failed:'));
      }, MAXIMIZED_ASK_MS);
    };
    win.onResized(askFrame).catch(warnWith('window', 'Could not watch the window size:'));
    win.onScaleChanged(askFrame).catch(warnWith('window', 'Could not watch the window scale:'));
    // Windows' theme or settings moved DWM's buttons, with no resize (frame.rs).
    getCurrentWebviewWindow().listen('window-frame', askFrame).catch(warnWith('window', 'Could not hear the window frame:'));
    // Once more now: macOS's toolbar (frame.rs) may have come after window_platform's answer.
    askFrame();
  }

  // Full screen mode (Settings' Hide menu bar when maximized): the bar hides while the window is maximized, in
  // full screen or zoomed to fill the screen (macOS), asked once a resize has settled.
  const titlebar = document.getElementById('titlebar');
  if (titlebar) {
    const fullScreen = new FullScreen(titlebar);
    fullScreen.setOn(getSettings().hideBarWhenMaximized);
    onFullScreenSetting = (on) => fullScreen.setOn(on);
    barInAccessory = () => fullScreen.accessory;
    let asking: ReturnType<typeof setTimeout> | null = null;
    const askFilled = () => {
      Promise.all([invoke<boolean>('window_is_maximized'), win.isFullscreen().catch(() => false)])
        .then(([maximized, full]) => fullScreen.setMaximized(maximized || full))
        .catch(warnWith('window', 'window_is_maximized failed:'));
    };
    askFilled();
    // macOS's menu bar down over the window's top, or up again, as the app sees it while the bar hides
    // (menu_bar.rs): the bar slides in under it.
    if (mac) {
      getCurrentWebviewWindow()
        .listen<{ down?: unknown; top?: unknown; height?: unknown }>(MENU_BAR_APP_EVENT, (e) => {
          if (typeof e.payload.height === 'number') setPageHeightPt(e.payload.height);
          document.dispatchEvent(new CustomEvent(MENU_BAR_EVENT, { detail: menuBarInPage(e.payload, window.innerHeight) }));
        })
        .catch(warnWith('window', 'Could not hear the menu bar:'));
      // The bar in the title bar's window, or out of it (full_screen_bar.rs).
      getCurrentWebviewWindow()
        .listen<{ attached?: unknown }>(BAR_ACCESSORY_APP_EVENT, (e) => {
          document.dispatchEvent(new CustomEvent(BAR_ACCESSORY_EVENT, { detail: e.payload.attached === true }));
        })
        .catch(warnWith('window', 'Could not hear where the bar is:'));
    }
    win.onResized(() => {
      if (asking !== null) clearTimeout(asking);
      asking = setTimeout(() => {
        asking = null;
        askFilled();
      }, MAXIMIZED_ASK_MS);
    }).catch(warnWith('window', 'Could not watch the window size:'));
  }

  // Through Termpaper's commands, not the window's: on macOS Tauri's own take the keyboard (window_is_maximized in lib.rs).
  const toggleMaximized = async () => {
    await invoke('window_set_maximized', { maximized: !(await invoke<boolean>('window_is_maximized')) });
  };

  // A double click on the strip maximizes (macOS's title bar, in the system's frame, is macOS's own).
  const titleBarDoubleClicked = async () => {
    await toggleMaximized();
  };

  // A double-click on the title bar goes through titleBarDoubleClicked too: Tauri's drag region (its
  // document listeners) would toggle it with the window's own calls. Dragging stays Tauri's. (On Windows
  // in the system's frame the strip is a real caption: the system has its double click.)
  for (const type of ['mousedown', 'mouseup'] as const) {
    window.addEventListener(type, (e) => {
      if (!isDoubleClickOnDragRegion(e)) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (type === 'mousedown') titleBarDoubleClicked().catch(warnWith('window', 'maximize failed:'));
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

  // Termpaper's own actions that are the window's or the app's (Settings > Keyboard, app-actions.ts): asked
  // for by a key in a pane or a page, or pressed anywhere else in the window (below).
  const runAction = async (action: ActionId): Promise<void> => {
    const shell = async () => {
      const s = defaultShellOf(await listShells(), getSettings().defaultShell);
      return { path: s?.path ?? null, name: s?.name ?? 'Terminal' };
    };
    const ids = tabManager.tabIds();
    const at = tabManager.activeTab !== null ? ids.indexOf(tabManager.activeTab) : -1;
    switch (action) {
      // Open only: a key never closes them (Escape alone does); open already, Settings' search takes the keyboard.
      case 'openSettings': settingsPanel.openOrSearch(); break;
      case 'openWindowSets': setManager.openOnly(); break;
      case 'newTab': { const { path, name } = await shell(); await tabManager.createTab(path, name); break; }
      case 'newWindow': { const { path, name } = await shell(); if (path !== null) await tabManager.createWindow(path, name); break; }
      case 'closeTab': if (tabManager.activeTab !== null) await tabManager.closeTab(tabManager.activeTab); break;
      case 'nextTab': case 'previousTab':
        if (ids.length > 1 && at >= 0) tabManager.switchTab(ids[(at + (action === 'nextTab' ? 1 : ids.length - 1)) % ids.length]!);
        break;
      case 'toggleMaximized': await toggleMaximized(); break;
      default: break;
    }
  };
  document.addEventListener(APP_ACTION_EVENT, (e) => {
    runAction((e as CustomEvent<ActionId>).detail).catch(warnWith('keys', "Could not do a bound key's action:"));
  });
  // A bound key pressed outside a pane (the tab strip, Settings, a dialog): a pane's own keys are its own
  // (split-view.ts handleKeyAccelerator), which asks for the action itself; Maximize is done here for both.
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

  // Shell dropdown shared by + (new tab) and [+] (new window)
  const newTabBtn = document.getElementById('titlebar-new-tab');
  const newWindowBtn = document.getElementById('titlebar-new-window');
  const dropdown = document.getElementById('titlebar-new-dropdown');

  // What the bar's lists hold, for the menus in macOS's menu bar (app-menu.ts).
  let menuShells: ShellInfo[] = [];
  let menuPresets: string[] = [];
  let menuTemplates: string[] = [];
  let menuSets: string[] = [];

  // Presets: listed in the dropdown for a new window, saved from a pane's menu.
  const refreshPresets = async () => {
    if (!dropdown) return;
    menuPresets = await listPresets();
    appMenu?.changed();
    renderSavedItems(dropdown, 'preset', menuPresets, (name) => {
      openPresetWindow(name).catch((e) => log.warn('preset', 'Could not open a preset:', e));
    }, (name) => {
      deletePreset(name).then(refreshPresets).catch(warnWith('preset', 'Could not delete a preset:'));
    });
  };
  // Templates: one tab each, listed for both buttons; + adds the tab here, [+] opens it in a new window.
  const refreshTemplates = async () => {
    if (!dropdown) return;
    menuTemplates = await listTemplates();
    appMenu?.changed();
    renderSavedItems(dropdown, 'template', menuTemplates, (name) => {
      const opened = dropdown.dataset.mode === 'window' ? openTemplateWindow(name) : openTemplateTab(name, tabManager);
      Promise.resolve(opened).catch((e) => log.warn('template', 'Could not open a template:', e));
    }, (name) => {
      deleteTemplate(name).then(refreshTemplates).catch(warnWith('template', 'Could not delete a template:'));
    });
  };
  tabManager.onSaveTemplateRequested = (x, y, layout) => {
    (async () => {
      const name = await promptPresetName(x, y, templateExists, 'Template name');
      if (name) {
        await saveTemplate(name, layout);
        await refreshTemplates();
      }
    })().catch(warnWith('template', 'Could not save a template:'));
  };
  tabManager.onSavePresetRequested = (x, y) => {
    (async () => {
      const name = await promptPresetName(x, y, presetExists);
      if (name) {
        await savePreset(name, tabManager);
        await refreshPresets();
      }
    })().catch(warnWith('preset', 'Could not save a preset:'));
  };

  // The window set manager (window-set-manager.ts), opened by the title bar's button beside the gear: its
  // press takes no keyboard, as the gear's does not.
  let windowSession: WindowSession | null = null;
  const setsButton = document.getElementById('titlebar-window-sets');
  const setManager = new WindowSetManager({
    list: listWindowSets,
    currentSet: () => windowSession?.membership?.name ?? null,
    windows: openWindows,
    taken: setFileNames,
    thisWindow: win.label,
    create: async (name, labels) => {
      await createWindowSet(name);
      // Each window chosen joins it, and writes itself into its file.
      const members = Object.fromEntries(labels.map((label) => [label, crypto.randomUUID()]));
      await Promise.all(labels.map((label) => emitTo(label, 'window-set-join', { name, members })));
      // Done once each window has written itself in (or a while has passed): the list then shows them all.
      const until = Date.now() + 5000;
      while (Date.now() < until) {
        const made = (await listWindowSets()).find((set) => set.name === name);
        if ((made?.windows.length ?? 0) >= labels.length) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    update: (name) => emit('window-set-update', { name }),
    setAutoUpdate,
    remove: deleteWindowSet,
    load: async (name) => { await windowSession?.loadSet(name, false); },
  });
  setsButton?.addEventListener('mousedown', (e) => e.preventDefault());
  setsButton?.addEventListener('click', () => setManager.toggle());

  // The window sets, for the menus in macOS's menu bar.
  const refreshMenuSets = async () => {
    if (!mac) return;
    menuSets = (await listWindowSets()).map((set) => set.name);
    appMenu?.changed();
  };

  // settings.json, presets/, templates/, window-sets/ or the shells file changed on disk: by hand, or from another window.
  await listen<{ kind: string }>('config-changed', (event) => {
    if (event.payload.kind === 'settings') reloadSettings().catch(warnWith('settings', 'Could not read the settings again:'));
    else if (event.payload.kind === 'presets') refreshPresets().catch(warnWith('preset', 'Could not list the presets:'));
    else if (event.payload.kind === 'templates') refreshTemplates().catch(warnWith('template', 'Could not list the templates:'));
    // The shells file changed, or Settings' Shells file names another once settings.json is saved (config.rs).
    else if (event.payload.kind === 'shells') shellsChanged();
    else if (event.payload.kind === 'window-sets') {
      setManager.refresh().catch(warnWith('window-set', 'Could not list the window sets:'));
      refreshMenuSets().catch(warnWith('window-set', 'Could not list the window sets:'));
    }
  });

  // The shells (shell-picker.ts: the shipped shells file and the user's), listed again whenever those change.
  let shellsProblems: string[] = [];
  // A listing an older change started, settling after a newer one's, is dropped: the newest wins.
  let shellsGen = 0;
  const refreshShells = async () => {
    const gen = ++shellsGen;
    const [shells, status] = await Promise.all([listShells(), shellsFileStatus()]);
    if (gen !== shellsGen) return;
    menuShells = shells;
    shellsProblems = status?.problems ?? [];
    appMenu?.changed();
    if (!dropdown) return;
    renderShellItems(dropdown, menuShells, shellsProblems, (shell) => {
      dropdown.classList.remove('open');
      if (dropdown.dataset.mode === 'window') {
        tabManager.createWindow(shell.path, shell.name).catch(warnWith('tab', 'Could not open a window:'));
      } else {
        tabManager.createTab(shell.path, shell.name).catch(warnWith('tab', 'Could not open a tab:'));
      }
    });
  };
  onShellsChanged(() => { refreshShells().catch(warnWith('shell', 'Could not list the shells:')); });
  await refreshShells();
  if (newTabBtn && newWindowBtn && dropdown) {
    // The list of + or [+] as a native menu at `anchor`'s bottom left, its choice run as the HTML item's is.
    const openNewMenu = async (mode: NewButtonMode, anchor: HTMLElement): Promise<void> => {
      const box = anchor.getBoundingClientRect();
      const items = newDropdownItems(mode, menuShells.map((s) => s.name), menuTemplates, menuPresets, shellsProblems.length > 0);
      // What had the keyboard (a pane's terminal, from a click on the button) gets it back once the menu is gone;
      // never the button. From tab focus mode nothing had it: the mode's end gave the pane the keyboard already.
      const before = document.activeElement;
      const id = await popupMenu(items, box.left, box.bottom);
      if (before instanceof HTMLElement && before !== document.body && before !== anchor && before.isConnected && document.activeElement !== before) {
        before.focus({ preventScroll: true });
      }
      // The bar left the title bar's window while the menu was open: the choice is not the user's now.
      const choice = id === null || !barInAccessory() ? null : parseChoice(id);
      if (!choice) return;
      const shell = choice.kind === 'shell' ? menuShells.find((s) => s.name === choice.name) : undefined;
      switch (choice.kind) {
        case 'shell':
          if (!shell) break;
          (mode === 'window' ? tabManager.createWindow(shell.path, shell.name) : tabManager.createTab(shell.path, shell.name))
            .catch(warnWith('tab', mode === 'window' ? 'Could not open a window:' : 'Could not open a tab:'));
          break;
        case 'template':
          Promise.resolve(mode === 'window' ? openTemplateWindow(choice.name) : openTemplateTab(choice.name, tabManager))
            .catch((e) => log.warn('template', 'Could not open a template:', e));
          break;
        case 'preset':
          openPresetWindow(choice.name).catch((e) => log.warn('preset', 'Could not open a preset:', e));
          break;
        case 'delete-template':
          deleteTemplate(choice.name).then(refreshTemplates).catch(warnWith('template', 'Could not delete a template:'));
          break;
        case 'delete-preset':
          deletePreset(choice.name).then(refreshPresets).catch(warnWith('preset', 'Could not delete a preset:'));
          break;
      }
    };
    // + and [+] chosen by the keyboard (tab focus mode) open it the same way.
    tabManager.openNativeNew = (mode) => {
      if (!barInAccessory()) return false;
      openNewMenu(mode, mode === 'window' ? newWindowBtn : newTabBtn).catch(warnWith('tab', 'Could not open the new tab menu:'));
      return true;
    };

    const toggleFor = (mode: NewButtonMode) => (e: MouseEvent) => {
      e.stopPropagation();
      if (barInAccessory()) {
        openNewMenu(mode, e.currentTarget as HTMLElement).catch(warnWith('tab', 'Could not open the new tab menu:'));
        return;
      }
      const sameMode = dropdown.dataset.mode === mode;
      setNewDropdownMode(mode);
      dropdown.classList.toggle('open', !(sameMode && dropdown.classList.contains('open')));
    };
    newTabBtn.addEventListener('click', toggleFor('tab'));
    newWindowBtn.addEventListener('click', toggleFor('window'));

    // Close dropdown when clicking elsewhere
    document.addEventListener('click', () => {
      dropdown.classList.remove('open');
    });

    dropdown.addEventListener('click', (e) => {
      e.stopPropagation();
    });

    await refreshPresets();
    await refreshTemplates();
  }

  // macOS: the bar's lists and controls in the system's menu bar too, there in full screen, where macOS's menu
  // bar comes down at the top edge in place of the bar (app-menu.ts, src-tauri/src/edit_menu.rs).
  if (mac) {
    const shellNamed = (name: string) => menuShells.find((s) => s.name === name);
    appMenu = new AppMenu(tabBar, {
      shells: () => menuShells.map((s) => s.name),
      templates: () => menuTemplates,
      presets: () => menuPresets,
      sets: () => menuSets,
      currentSet: () => windowSession?.membership?.name ?? null,
      activeTab: () => tabManager.activeTab,
    }, {
      action: (action) => runAppAction(action),
      closeWindow: () => { win.close().catch(warnWith('window', 'close failed:')); },
      newTab: (name) => {
        const shell = shellNamed(name);
        if (shell) tabManager.createTab(shell.path, shell.name).catch(warnWith('tab', 'Could not open a tab:'));
      },
      newWindow: (name) => {
        const shell = shellNamed(name);
        if (shell) tabManager.createWindow(shell.path, shell.name).catch(warnWith('tab', 'Could not open a window:'));
      },
      templateTab: (name) => { Promise.resolve(openTemplateTab(name, tabManager)).catch(warnWith('template', 'Could not open a template:')); },
      templateWindow: (name) => { Promise.resolve(openTemplateWindow(name)).catch(warnWith('template', 'Could not open a template:')); },
      preset: (name) => { openPresetWindow(name).catch(warnWith('preset', 'Could not open a preset:')); },
      loadSet: (name) => { windowSession?.loadSet(name, false).catch(warnWith('window-set', 'Could not load a window set:')); },
      selectTab: (id) => { if (tabManager.tabIds().includes(id)) tabManager.switchTab(id); },
    });
    await refreshMenuSets();
  }

  // Cross-window drag hover: where a tab or pane dragged from another window would land here, shown (the
  // strip's marker, or a pane's half).
  let dragCache: { posX: number; posY: number } | null = null;
  // Where no window knows its place on the screen (Wayland), the pointer over this window as Rust reads it
  // (`drop_pointer`); null where the windows' places and the drag's screen point tell (Windows, macOS, X11).
  const dropPointer = () => invoke<DropPointer | null>('drop_pointer').catch((e) => {
    log.warn('tab', 'drop_pointer failed:', e);
    return null;
  });
  // Whether the windows' places are known, asked once. Where they are not (Wayland), a drag's screen point is
  // the dragging window's own surface's and says nothing of this one, and the compositor gives the pointer to
  // the dragging window alone until the drop: under KWin each window's page place is read once a drag
  // (drag-screen.ts), the dragging window telling the pointer on the screen by its own, this one finding it
  // in its page by its own; without KWin nothing follows the drag here.
  const placesKnown = dropPointer().then((p) => p === null);
  const kwinPlace = new DragPlace(async () => {
    const client = await invoke<{ x: number; y: number; width: number } | null>('window_kwin_client');
    return client ? pagePlaceOf(client, window.innerWidth) : null;
  });
  placesKnown.then((known) => {
    if (!known) tabManager.dragPlace = kwinPlace;
  }).catch(warnWith('tab', 'Could not tell whether the windows know their places:'));
  /** Where this window's page is on the screen (logical px): its inner position. */
  const pagePlace = async () => {
    const scaleFactor = await win.scaleFactor();
    const pos = (await win.innerPosition()).toLogical(scaleFactor);
    return { posX: pos.x, posY: pos.y };
  };

  const showDropPlaceholder = async ({ screenX, screenY, sourceLabel, inSource }: { screenX: number; screenY: number; sourceLabel: string; inSource?: boolean }) => {
    // Don't show placeholder in source window
    if (sourceLabel === win.label) return;
    if (!(await placesKnown)) {
      const place = await kwinPlace.current();
      if (!place) return;
      const at = toPage(place, screenX, screenY);
      tabManager.showForeignHover(at.x, at.y, inSource !== true);
      return;
    }

    // Cache window geometry on first event of a drag
    dragCache ??= await pagePlace();
    tabManager.showForeignHover(screenX - dragCache.posX, screenY - dragCache.posY, inSource !== true);
  };
  await listen<{
    tabId: string;
    shellName: string;
    screenX: number;
    screenY: number;
    sourceLabel: string;
    kind?: 'tab' | 'pane';
    inSource?: boolean;
  }>('tab-drag-hover', (event) => {
    showDropPlaceholder(event.payload).catch(warnWith('tab', 'Could not show where a dragged tab would go:'));
  });

  await listen<{ sourceLabel: string }>('tab-drag-end', (event) => {
    if (event.payload.sourceLabel === win.label) return;
    dragCache = null;
    kwinPlace.end();
    tabManager.showForeignHover(0, 0, false);
  });

  // Tab-drop events from other windows (cross-window tab merging, and panes dragged by their bars). This
  // window's session (windowSession, made below): a dropped tab makes a termpaper -w window a saved one.
  const takeDroppedTab = async ({ token, screenX, screenY, sourceLabel, kind }: { token: string; screenX: number; screenY: number; sourceLabel: string; kind?: 'tab' | 'pane' }) => {
    // Don't adopt our own drop
    if (sourceLabel === win.label) return;
    dragCache = null;
    kwinPlace.end();

    let at: { x: number; y: number } | null;
    const pointer = await dropPointer();
    if (pointer) {
      // No window knows its place (Wayland): the pointer is over this window or not, as GTK reads it once
      // the drag's window let it go.
      const landing = dropLanding(pointer, window.innerWidth, tabBar.getBoundingClientRect());
      log.info('tab', `A tab dropped (${sourceLabel}): the pointer ${landing ? `over this window at ${Math.round(landing.x)}, ${Math.round(landing.y)}${landing.inStrip ? ', on its tab strip' : ''}` : 'not over this window'}`);
      at = landing;
    } else {
      // Hit-test: convert physical pixels to logical to match screenX/screenY
      const scaleFactor = await win.scaleFactor();
      const pos = (await win.outerPosition()).toLogical(scaleFactor);
      const size = (await win.outerSize()).toLogical(scaleFactor);
      const inside = screenX >= pos.x && screenX <= pos.x + size.width && screenY >= pos.y && screenY <= pos.y + size.height;
      const page = await pagePlace();
      // Within the window's frame but past the page's edge: its nearest point of the page.
      at = inside ? { x: Math.max(0, Math.min(window.innerWidth - 1, screenX - page.posX)), y: Math.max(0, Math.min(window.innerHeight - 1, screenY - page.posY)) } : null;
    }
    if (!at) {
      tabManager.showForeignHover(0, 0, false);
      return;
    }
    // Windows overlapping where it was dropped all try: the first to claim it takes it.
    const taken = await tabManager.takeForeignDrop(token, kind ?? 'tab', at.x, at.y, (accepted) => {
      emit(accepted ? 'tab-drop-accepted' : 'tab-drop-refused', { token }).catch(warnWith('tab', 'Could not answer a dropped tab:'));
    });
    log.info('tab', `A ${kind ?? 'tab'} dropped here (${sourceLabel}): ${taken}`);
    // A termpaper -w window holding a tab from elsewhere is an ordinary, saved window from now on.
    if (taken === 'accepted') windowSession?.keep();
  };
  await listen<{
    token: string;
    shellName: string;
    screenX: number;
    screenY: number;
    sourceLabel: string;
    kind?: 'tab' | 'pane';
  }>('tab-drop', (event) => {
    takeDroppedTab(event.payload).catch(warnWith('tab', 'Could not take a dropped tab:'));
  });

  // Listen for new-tab-requested events (a second launch handed over; "New Tab" spawn behavior). While the
  // launch window is up, the tab waits for its choice: it would open under it, behind its overlay.
  let launching: Promise<unknown> = Promise.resolve();
  await listen<{ shell: string | null }>('new-tab-requested', (event) => {
    launching.finally(() => tabManager.createTab(event.payload.shell, event.payload.shell ?? 'Terminal'))
      .catch(warnWith('tab', 'Could not open a tab:'));
  });

  // What this window opens with: a torn-off tab (claim), a `termpaper -w`/`-W`
  // request (spawn), a shell from [+] or a second instance (shell), a saved
  // window at app start (restore), a window set's window (set, member), a
  // preset (preset), a tab template (template), or, for the first window, the
  // launch window's choice or a new tab.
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
  windowSession = session;
  /** The launch window, in this window: other windows hold their saves until its choice (`launch-chosen`). */
  const showLaunchWindow = async (): Promise<boolean> => {
    await invoke('launch_pending', { pending: true }).catch(warnWith('startup', 'launch_pending failed:'));
    const shown = runLaunchWindow(session, tabManager, () => {
      invoke('launch_pending', { pending: false }).catch(warnWith('startup', 'launch_pending failed:'));
      emit('launch-chosen', {}).catch(warnWith('startup', 'Could not say the launch window\'s choice:'));
    });
    launching = shown;
    return shown;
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
        return;
      }
      // KDE on Wayland: where the pointer dropped it, by KWin (tab-manager.ts tearOffTab).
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
      const launchArgs = await invoke<{ shell: string | null }>('get_launch_args');
      // After an install over Termpaper (src-tauri/src/updates.rs): its windows back at once, as they were.
      const updated = !launchArgs.shell && !appSuite ? await invoke<string[] | null>('update_restore').catch(() => null) : null;
      if (updated) {
        opened = await restoreAfterUpdate(session, updated);
      } else if (!launchArgs.shell && getSettings().showLaunchWindow && !appSuite) {
        opened = await showLaunchWindow();
      } else {
        await WindowSession.pruneAtStart().catch(warnWith('session', 'Could not discard old windows:'));
        if (launchArgs.shell) {
          await tabManager.createTab(launchArgs.shell, launchArgs.shell);
          opened = true;
        }
      }
    }
  } catch (e) {
    log.warn('startup', 'Could not open the saved layout:', e);
  }
  if (!opened && tabManager.tabCount === 0) {
    // Its shell (none: Settings' Default shell, by its name).
    const launchArgs = await invoke<{ shell: string | null }>('get_launch_args');
    const name = launchArgs.shell ?? defaultShellOf(await listShells(), getSettings().defaultShell)?.name ?? 'Terminal';
    await tabManager.createTab(launchArgs.shell, name);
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
    // Chosen meanwhile.
    if (!(await invoke<boolean>('launch_pending', { pending: null }).catch(() => false))) session.keep();
  }
  try {
    storage?.setItem(SESSION_KEY, session.id);
  } catch {
    // No page storage: a reload starts afresh.
  }
  // Recycled when the app asks and the window is idle: it comes back from what this saves (recycle.ts).
  watchRecycle(tabManager, () => session.saveAndPark(), () => session.unpark());
  if (appSuite) {
    // Every window of the run can be read by the suite; the main window runs it.
    const { installProbe, runAppSuite } = await import('./app-test/index');
    await installProbe(tabManager);
    if (win.label === 'main') runAppSuite(tabManager).catch((e) => log.error('self-test', 'the app suite failed:', e));
  }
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
  // TERMPAPER_REPRO_SPLIT_WHEEL=1: the split pane wheel-up, run by the app (repro-split-wheel.ts).
  if (platform.reproSplitWheel && win.label === 'main' && !appSuite) {
    const { reproSplitWheel } = await import('./repro-split-wheel');
    reproSplitWheel(tabManager).catch((e) => log.error('repro', 'the split pane wheel-up failed:', e));
  }
}

main().catch((e) => log.error('startup', 'the window did not start:', e));
