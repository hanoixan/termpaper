/**
 * The window's chrome at startup: the run's platform flags, the title bar row's colors as the platform
 * and the window's focus give them, and the window's shape (maximized, full screen, the system frame's
 * room for the strip), each asked again once a resize has settled.
 */
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { getWindowAudio } from '../audio/window-audio';
import { setBackgroundWindowLabel } from '../background-page';
import { applyChrome, roundsCorners, setPlatformChrome, setWindowActive, setWindowRadius, setWindowSquare } from '../chrome';
import { freezeExperimental } from '../experimental';
import { setFrame, systemFrame } from '../frame';
import { BAR_ACCESSORY_APP_EVENT, BAR_ACCESSORY_EVENT, FullScreen, MENU_BAR_APP_EVENT, MENU_BAR_EVENT, menuBarInPage } from '../full-screen';
import { invoke } from '../invoke';
import { setLateFrames } from '../late-frames';
import { log, warnWith } from '../log';
import { setMiniSplitOff } from '../mini-split';
import { setPageHeightPt } from '../native-menu';
import { setPrimarySelection } from '../primary-selection';
import { bandFollowsMaximized, scrollBarLook, setPlatformScrollBar, setWindowMaximized } from '../scroll-bar';
import { getSettings, setWindowOpacitySupported } from '../settings';
import { showInitialMode } from '../theme';
import { setKwinPlaces } from '../window-session';
import type { PlatformInfo, TabsContext, WindowBase } from './context';

/** How long after a window resize its maximized state is asked (once the resize has settled). */
const MAXIMIZED_ASK_MS = 150;

/** The run's flags, before anything they gate is made. */
export function applyRunFlags(platform: PlatformInfo): void {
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
}

/**
 * The platform's chrome colors, for the title bar row while Settings has none of its own: at once, so
 * the row never shows Termpaper's own color first (chrome.ts). An inactive window's row is in the
 * platform's color for one (Windows' accent, KDE's Inactive group): the OS window's focus, heard from
 * here on, then asked, so no change between is missed. Each change the platform makes reaches this
 * window alone (its own target: another window's macOS appearance is that window's).
 */
export async function wirePlatformLook({ win, platform, hooks }: WindowBase): Promise<void> {
  // Its background pages' seed is the window's (background-options.ts `seedOf`).
  setBackgroundWindowLabel(win.label);
  // Settings' Theme (theme.ts): the mode the app says comes with the platform's colors (`setPlatformChrome`).
  // Dark until it says.
  showInitialMode();
  await win.onFocusChanged(({ payload: focused }) => {
    setWindowActive(focused);
    hooks.chromeChanged();
  }).catch(warnWith('window', 'Could not watch the window\'s focus:'));
  await getCurrentWebviewWindow().listen<unknown>('platform-chrome', (event) => {
    setPlatformChrome(event.payload);
    hooks.chromeChanged();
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
}

/** Every pane's scroll bar placed again (the window's scale or maximized state changed). */
export function placeScrollBars({ tabManager }: TabsContext): void {
  const look = scrollBarLook(getSettings());
  tabManager.forEachTerminal((_, leaf) => leaf.scrollBar.apply(look));
}

/** Calls `ask` once a run of the window's resizes has settled. */
function onResizeSettled(win: WindowBase['win'], ask: () => void): void {
  let asking: ReturnType<typeof setTimeout> | null = null;
  win.onResized(() => {
    if (asking !== null) clearTimeout(asking);
    asking = setTimeout(() => {
      asking = null;
      ask();
    }, MAXIMIZED_ASK_MS);
  }).catch(warnWith('window', 'Could not watch the window size:'));
}

/** The window's shape followed: maximized, the system frame's room for the strip, and full screen mode. */
export function wireWindowShape(ctx: TabsContext): void {
  const { win, mac, hooks } = ctx;
  // A maximized window has no resize band: its scroll bars go to the screen's edge (scroll-bar.ts); and a
  // maximized, full-screen or tiled one no rounded corners (chrome.ts). Asked once a resize has settled,
  // where the platform has either at all.
  if (bandFollowsMaximized() || roundsCorners()) {
    const askMaximized = () => {
      invoke<boolean>('window_is_maximized')
        .then((on) => { if (setWindowMaximized(on)) placeScrollBars(ctx); })
        .catch(warnWith('window', 'window_is_maximized failed:'));
      if (!roundsCorners()) return;
      invoke<boolean>('window_corners_square')
        .then((on) => { if (setWindowSquare(on)) placeScrollBars(ctx); })
        .catch(warnWith('window', 'window_corners_square failed:'));
    };
    askMaximized();
    onResizeSettled(win, askMaximized);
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
  if (!titlebar) return;
  const fullScreen = new FullScreen(titlebar);
  fullScreen.setOn(getSettings().hideBarWhenMaximized);
  hooks.onFullScreenSetting = (on) => fullScreen.setOn(on);
  hooks.barInAccessory = () => fullScreen.accessory;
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
  onResizeSettled(win, askFilled);
}
