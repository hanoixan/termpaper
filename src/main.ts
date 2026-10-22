import { invoke } from '@tauri-apps/api/core';
import { emit, listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { TabManager, setNewDropdownMode, NewButtonMode } from './tab-manager';
import { listShells } from './shell-picker';
import { loadSettings, reloadSettings, setOnSettingsChanged, updateSetting, getSettings, computeTerminalTheme, applyInitial } from './settings';
import { applyTerminalPadding, fontStack, paneFontSize } from './terminal';
import { SettingsPanel } from './settings-panel';
import { getWindowAudio } from './audio/window-audio';
import type { Settings } from './settings';
import { applyPaneHeaderSettings } from './pane-header';
import {
  WindowSession, deletePreset, deleteTemplate, listPresets, listTemplates, openPresetWindow, openTemplateTab,
  openTemplateWindow, presetExists, restorePreset, savePreset, saveTemplate, templateExists,
} from './window-session';
import { promptPresetName, renderSavedItems } from './preset-ui';
import { dropOldCarries } from './old-carries';
import { configureWindows } from './window-options';
import { suppressBrowserMenus } from './context-menu';

async function main() {
  // The app's page loaded inside a frame (a page navigating itself here) does nothing at all.
  if (window !== window.top) return;
  const root = document.getElementById('termpaper-root');
  const tabBar = document.getElementById('titlebar-tabs');
  if (!root || !tabBar) return;

  // No browser menu (Reload, Inspect) or autoscroll in the app's own document.
  suppressBrowserMenus(document);

  // First: after a reload, the sessions of the page before this one end (they have no pane now).
  await invoke('window_ready').catch((e) => console.warn('[STARTUP] window_ready:', e));
  const launch = await invoke<{ selfTest: string | null; webviewDataDir: string | null }>('get_launch_args');
  // Every window this one opens: in the run's profile, and in a self-test run unfocused.
  configureWindows(launch);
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
    console.warn('[STARTUP] Could not drop old torn-off tab state:', e);
  }

  // Load settings before creating tabs
  await loadSettings();
  // Window audio (spec 4.4): mute per the setting, and hear when the window plays audio.
  getWindowAudio().start(getSettings().windowAudioStartsMuted).catch((err) => console.warn('[audio] start', err));

  const tabManager = new TabManager(root, tabBar);

  // Settings panel
  const settingsPanel = new SettingsPanel((key, value) => {
    updateSetting(key as keyof Settings, value);
  });
  document.body.appendChild(settingsPanel.element);
  settingsPanel.loadValues(getSettings());

  // When settings change, update all terminal themes and toggle the transparent background
  let prevHadImage = !!getSettings().backgroundImagePath;
  setOnSettingsChanged((settings) => {
    const theme = computeTerminalTheme();
    const hasImage = !!settings.backgroundImagePath;
    const imageToggled = hasImage !== prevHadImage;
    prevHadImage = hasImage;

    tabManager.forEachTerminal((terminal, leaf) => {
      if (imageToggled) leaf.renderer.setTransparentBackground(hasImage);
      terminal.options.theme = theme;
      applyTerminalPadding(terminal, settings.terminalPadding);
      const family = fontStack(settings.fontFamily);
      if (terminal.options.fontFamily !== family) terminal.options.fontFamily = family;
      const { size } = paneFontSize(settings.fontSize, leaf.fontOffset);
      if (terminal.options.fontSize !== size) terminal.options.fontSize = size;
      applyPaneHeaderSettings(leaf.header, settings);
      leaf.miniSplit.update();
      leaf.fit();
      leaf.protocol.resized();
      leaf.protocol.setAlwaysAllow(settings.alwaysAllowContent);
    });
    tabManager.applyTabActivityVisibility(settings.showTabActivity);
    tabManager.applyFocusSizes();
    settingsPanel.loadValues(settings);
  });

  // Apply initial settings (opacity, theme)
  applyInitial();

  // Wire sprocket button
  document.getElementById('titlebar-settings')?.addEventListener('click', () => {
    settingsPanel.toggle();
  });

  // Escape key closes settings panel
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') settingsPanel.close();
  });

  // Each pane takes its session's output, exit and the rest through a channel of its own (output-flow.ts).

  // Window controls
  const win = getCurrentWindow();

  document.getElementById('btn-minimize')?.addEventListener('click', () => {
    win.minimize();
  });

  document.getElementById('btn-maximize')?.addEventListener('click', async () => {
    if (await win.isMaximized()) {
      win.unmaximize();
    } else {
      win.maximize();
    }
  });

  document.getElementById('btn-close')?.addEventListener('click', () => {
    win.close();
  });

  // Alt+F11: toggle maximized
  document.addEventListener('keydown', async (e) => {
    if (e.key === 'F11' && e.altKey) {
      e.preventDefault();
      if (await win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
    }
  });

  // Shell dropdown shared by + (new tab) and [+] (new window)
  const newTabBtn = document.getElementById('titlebar-new-tab');
  const newWindowBtn = document.getElementById('titlebar-new-window');
  const dropdown = document.getElementById('titlebar-new-dropdown');

  // Presets: listed in the dropdown for a new window, saved from a pane's menu.
  const refreshPresets = async () => {
    if (!dropdown) return;
    renderSavedItems(dropdown, 'preset', await listPresets(), (name) => {
      openPresetWindow(name).catch((e) => console.warn('[PRESET] Open failed:', e));
    }, (name) => {
      deletePreset(name).then(refreshPresets);
    });
  };
  // Templates: one tab each, listed for both buttons; + adds the tab here, [+] opens it in a new window.
  const refreshTemplates = async () => {
    if (!dropdown) return;
    renderSavedItems(dropdown, 'template', await listTemplates(), (name) => {
      const opened = dropdown.dataset.mode === 'window' ? openTemplateWindow(name) : openTemplateTab(name, tabManager);
      Promise.resolve(opened).catch((e) => console.warn('[TEMPLATE] Open failed:', e));
    }, (name) => {
      deleteTemplate(name).then(refreshTemplates);
    });
  };
  tabManager.onSaveTemplateRequested = async (x, y, layout) => {
    const name = await promptPresetName(x, y, templateExists, 'Template name');
    if (name) {
      await saveTemplate(name, layout).catch((e) => console.warn('[TEMPLATE] Save failed:', e));
      await refreshTemplates();
    }
  };
  tabManager.onSavePresetRequested = async (x, y) => {
    const name = await promptPresetName(x, y, presetExists);
    if (name) {
      await savePreset(name, tabManager).catch((e) => console.warn('[PRESET] Save failed:', e));
      await refreshPresets();
    }
  };

  // settings.json, presets/ or templates/ changed on disk: by hand, or from another window.
  await listen<{ kind: string }>('config-changed', (event) => {
    if (event.payload.kind === 'settings') reloadSettings();
    else if (event.payload.kind === 'presets') refreshPresets();
    else if (event.payload.kind === 'templates') refreshTemplates();
  });

  if (newTabBtn && newWindowBtn && dropdown) {
    for (const shell of await listShells()) {
      const item = document.createElement('button');
      item.className = 'dropdown-item';
      item.textContent = shell.name;
      item.addEventListener('click', () => {
        dropdown.classList.remove('open');
        if (dropdown.dataset.mode === 'window') {
          tabManager.createWindow(shell.path, shell.name);
        } else {
          tabManager.createTab(shell.path, shell.name);
        }
      });
      dropdown.appendChild(item);
    }

    const toggleFor = (mode: NewButtonMode) => (e: MouseEvent) => {
      e.stopPropagation();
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

  // Cross-window drag hover — show placeholder in target window's tab bar
  let dragCache: { scaleFactor: number; posX: number; posY: number } | null = null;

  await listen<{
    tabId: string;
    shellName: string;
    screenX: number;
    screenY: number;
    sourceLabel: string;
  }>('tab-drag-hover', async (event) => {
    const { screenX, screenY, sourceLabel } = event.payload;

    // Don't show placeholder in source window
    if (sourceLabel === win.label) return;

    // Cache window geometry on first event of a drag
    if (!dragCache) {
      const scaleFactor = await win.scaleFactor();
      const pos = (await win.outerPosition()).toLogical(scaleFactor);
      dragCache = { scaleFactor, posX: pos.x, posY: pos.y };
    }

    const localX = screenX - dragCache.posX;
    const localY = screenY - dragCache.posY;

    const tabBarRect = tabBar.getBoundingClientRect();
    const inTabBar =
      localY >= tabBarRect.top - 20 &&
      localY <= tabBarRect.bottom + 20 &&
      localX >= tabBarRect.left &&
      localX <= tabBarRect.right;

    if (inTabBar) {
      tabManager.showExternalDropPlaceholder(localX);
    } else {
      tabManager.hideExternalDropPlaceholder();
    }
  });

  await listen<{ sourceLabel: string }>('tab-drag-end', (event) => {
    if (event.payload.sourceLabel === win.label) return;
    dragCache = null;
    tabManager.hideExternalDropPlaceholder();
  });

  // Listen for tab-drop events from other windows (cross-window tab merging)
  await listen<{
    token: string;
    shellName: string;
    screenX: number;
    screenY: number;
    sourceLabel: string;
  }>('tab-drop', async (event) => {
    const { token, screenX, screenY, sourceLabel } = event.payload;

    // Don't adopt our own drop
    if (sourceLabel === win.label) return;

    // Hit-test: convert physical pixels to logical to match screenX/screenY
    const scaleFactor = await win.scaleFactor();
    const pos = (await win.outerPosition()).toLogical(scaleFactor);
    const size = (await win.outerSize()).toLogical(scaleFactor);

    if (
      screenX >= pos.x &&
      screenX <= pos.x + size.width &&
      screenY >= pos.y &&
      screenY <= pos.y + size.height
    ) {
      const dropIndex = tabManager.getExternalDropIndex() ?? undefined;
      tabManager.hideExternalDropPlaceholder();
      dragCache = null;
      // Windows overlapping where it was dropped all try: the first to claim it takes it.
      const payload = await tabManager.claimTab(token).catch((e) => {
        console.warn('[TAB] Could not claim the dropped tab:', e);
        return null;
      });
      if (!payload) return;
      await emit('tab-drop-accepted', { token });
      tabManager.openCarriedTab(payload, dropIndex);
    }
  });

  // Listen for new-tab-requested events (single-instance "New Tab" spawn behavior)
  await listen<{ shell: string | null }>('new-tab-requested', (event) => {
    tabManager.createTab(event.payload.shell, event.payload.shell ?? 'Terminal');
  });

  // What this window opens with: a torn-off tab (claim), a shell from [+] or
  // a second instance (shell), a saved window at app start (restore), a
  // preset (preset), a tab template (template), or, for the first window, the last session or a new tab.
  const params = new URLSearchParams(window.location.search);
  const claimToken = params.get('claim');
  const shellParam = params.get('shell');
  const restoreId = params.get('restore');
  const presetName = params.get('preset');
  const templateName = params.get('template');
  // A fresh id until a saved window is restored into this one.
  const session = new WindowSession(tabManager);

  let opened = false;
  try {
    if (claimToken) {
      opened = await tabManager.adoptTab(claimToken);
      if (!opened) {
        // Opened for a tab another window took (one it was dropped on, answering late): not needed.
        await win.destroy();
        return;
      }
    } else if (shellParam) {
      await tabManager.createTab(shellParam, params.get('shellName') || shellParam);
      opened = true;
    } else if (restoreId) {
      opened = await session.restoreOwn(restoreId);
    } else if (presetName) {
      opened = await restorePreset(presetName, tabManager);
    } else if (templateName) {
      opened = await openTemplateTab(templateName, tabManager);
    } else if (win.label === 'main') {
      // Only the app's first window restores; a --shell launch asks for a fresh one.
      const launchArgs = await invoke<{ shell: string | null }>('get_launch_args');
      if (launchArgs.shell) {
        await tabManager.createTab(launchArgs.shell, launchArgs.shell);
        opened = true;
      } else if (getSettings().restoreSession) {
        const result = await session.restoreAll();
        if (result === 'cancelled') {
          // Cancel at start quits, leaving the saved windows as they were.
          await win.destroy();
          return;
        }
        opened = result === 'restored';
      } else {
        await WindowSession.discardAll();
      }
    }
  } catch (e) {
    console.warn('[STARTUP] Could not open the saved layout:', e);
  }
  if (!opened && tabManager.tabCount === 0) {
    const launchArgs = await invoke<{ shell: string | null }>('get_launch_args');
    await tabManager.createTab(launchArgs.shell, launchArgs.shell ?? 'Terminal');
  }
  session.start();
  if (appSuite) {
    // Every window of the run can be read by the suite; the main window runs it.
    const { installProbe, runAppSuite } = await import('./app-test/index');
    await installProbe(tabManager);
    if (win.label === 'main') void runAppSuite(tabManager);
  }
}

main();
