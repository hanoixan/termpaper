/**
 * Settings in the window: the Settings panel and the gear that opens it, Updates, the background
 * webpage behind the panes, and what a settings change redraws (every pane, the tab strip, Mica).
 */
import { paneLook, refreshThemes } from '../themes/pane-themes';
import { isExperimentalEnabled } from '../experimental';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { BackgroundPage, hearSound, type SoundFrame } from '../background-page';
import { applyChrome } from '../chrome';
import { applyCursor } from '../cursor-style';
import { onTopBandPress, setTabStripHeight, systemFrame } from '../frame';
import { invoke } from '../invoke';
import { tellPagesKeys } from '../key-bindings';
import { warnWith } from '../log';
import { remakePanePages, setPanePagesMinimized } from '../pane-backdrop';
import { applyPaneHeaderSettings } from '../pane-header';
import { onScreenSpaceFailure, startScreenSpace } from '../screen-space';
import { scrollBarLook, watchScale } from '../scroll-bar';
import {
  applyInitial, computeTerminalTheme, getSettings, setOnSettingsChanged, setRedrawTerminals, terminalColorTransform, themeModeChanged, updateSetting,
} from '../settings';
import { SettingsPanel } from '../settings-panel';
import { applyTabLook } from '../tab-look';
import { applyColors, applyTerminalPadding, fontStack, paneFontSize } from '../terminal';
import { onThemeMode } from '../theme';
import { Updates } from '../updates';
import { placeScrollBars } from './chrome';
import type { TabsContext, WindowContext } from './context';
import { makeWindowSetManager } from './window-sets';
import { memoryRows, storeRows } from '../scrollback';

/** How long after a window resize whether it is minimized is asked (once the resizes have settled). */
const MINIMIZED_ASK_MS = 100;

/** The Settings panel, Updates, the background page and the window set manager: the window's context made whole. */
export function makeWindowContext(tabs: TabsContext): WindowContext {
  const { tabManager, root, platform } = tabs;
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
    // Settings' This Tab: the selected tab's own, saved with it in the window's session.
    thisTab: {
      maximizeFocusedPane: () => tabManager.maximizeFocusedPane,
      setMaximizeFocusedPane: (on) => tabManager.setMaximizeFocusedPane(on),
    },
  });
  document.body.appendChild(settingsPanel.element);
  // Another tab selected: This Tab shows its values.
  tabManager.onTabSwitch(() => settingsPanel.loadThisTab());
  settingsPanel.loadValues(getSettings());

  // The background webpage (Settings' Background type: Webpage): one frame behind every pane of the window.
  // A focus its page takes is turned back to the pane that has the window's focus.
  // Why the page is not shown, in Settings under its address.
  const backgroundPage = new BackgroundPage(root, () => tabManager.forEachTerminal((terminal, leaf) => {
    if (leaf.container.classList.contains('split-view-leaf-focused') && leaf.container.offsetParent !== null) terminal.focus();
  }), (why) => settingsPanel.showBackgroundError(why));
  return { ...tabs, settingsButton, updates, settingsPanel, backgroundPage, setManager: makeWindowSetManager(tabs) };
}

/** The window's backgrounds followed: minimized or shown, its place on the screen, frames that ended, the system's sound. */
export function wireBackgrounds({ win, platform, settingsPanel, backgroundPage }: WindowContext): void {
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
}

/**
 * When settings change: every pane's theme, font and background (its own over the window's), the tab
 * strip, Mica and the keys the pages are told. Then the initial settings applied, and the gear wired.
 */
export function wireSettingsChanges(ctx: WindowContext): void {
  const { platform, hooks, tabManager, settingsPanel, backgroundPage, settingsButton } = ctx;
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
  /** Whether the strip's height has been told to the frame (window_set_strip_height) in this window. */
  let stripSent = false;
  let keysTold: unknown = getSettings().keyBindingLists;
  // The window's background shown or gone: every terminal drawn again over it (settings.ts setRedrawTerminals).
  setRedrawTerminals(() => tabManager.forEachTerminal((terminal, leaf) => {
    terminal.refresh(0, terminal.rows - 1);
    const strip = leaf.miniSplit.terminal;
    strip?.refresh(0, strip.rows - 1);
  }));
  // Themes (experimental: themes/): read at the start, for the panes that name one.
  if (isExperimentalEnabled('themes')) refreshThemes().catch(warnWith('themes', 'Could not read the themes:'));
  setOnSettingsChanged((settings) => {
    // Settings > Keyboard changed: the pages are told which keys are Termpaper's now.
    if (settings.keyBindingLists !== keysTold) {
      keysTold = settings.keyBindingLists;
      tellPagesKeys();
      hooks.appMenu?.changed();
    }
    applyMica(settings.windowMica);
    hooks.onFullScreenSetting(settings.hideBarWhenMaximized);
    const theme = computeTerminalTheme();
    const themeText = JSON.stringify(theme);
    const transform = terminalColorTransform();
    backgroundPage.apply(settings);

    const scrollBar = scrollBarLook(settings);
    tabManager.forEachTerminal((terminal, leaf) => {
      // Its text over a background or not, as it changes (pane-backdrop.ts tells the renderers).
      leaf.backdrop.apply(settings);
      leaf.scrollBar.apply(scrollBar);
      // A pane's own theme (experimental: themes/pane-themes.ts): its colors, font, cursor and padding.
      const own = paneLook(leaf, settings);
      if (own) {
        const ownTheme = computeTerminalTheme(own);
        applyColors(terminal, ownTheme, JSON.stringify(ownTheme), terminalColorTransform(own));
      } else {
        applyColors(terminal, theme, themeText, transform);
      }
      const look = own ?? settings;
      applyTerminalPadding(terminal, look.terminalPadding);
      const family = fontStack(look.fontFamily);
      if (terminal.options.fontFamily !== family) terminal.options.fontFamily = family;
      const { size } = paneFontSize(look.fontSize, leaf.fontOffset);
      if (terminal.options.fontSize !== size) terminal.options.fontSize = size;
      applyPaneHeaderSettings(leaf.header, settings);
      applyCursor(terminal, look);
      if (leaf.miniSplit.terminal) applyCursor(leaf.miniSplit.terminal, look);
      leaf.miniSplit.update();
      leaf.fit();
      leaf.protocol.resized();
      leaf.protocol.setContentMode(settings.allowPageContent);
      // Scrollback: the rows kept in memory, and on disk (scrollback.ts).
      const memory = memoryRows(settings.scrollbackLines);
      if (terminal.options.scrollback !== memory) terminal.options.scrollback = memory;
      leaf.scrollbackStore?.setMax(storeRows(settings.scrollbackLines));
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
    tabManager.applyMaximize();
    settingsPanel.loadValues(settings);
  });

  applyInitial();
  // A new mode (theme.ts) from here on recolors the panes (their scheme), the background and the chrome.
  onThemeMode(() => themeModeChanged());

  // The resize band follows the window's scale (on Linux it grows with GTK's): a move to a screen of
  // another scale places every pane's scroll bar out of it again.
  watchScale(() => placeScrollBars(ctx));

  // The settings button (the gear). Its press takes no keyboard: the panel takes it as it opens (Esc closes it there),
  // and what had it before gets it back when the panel closes.
  settingsButton?.addEventListener('mousedown', (e) => e.preventDefault());
  settingsButton?.addEventListener('click', () => {
    settingsPanel.toggle();
  });

  // The chrome's colors changed (the platform's, the window's focus): the tabs' activity glyphs and the
  // Settings panel's System color with the row.
  hooks.chromeChanged = () => {
    applyChrome(getSettings());
    tabManager.recolorActivity();
    settingsPanel.loadValues(getSettings());
  };
}
