import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { TabManager, setNewDropdownMode, NewButtonMode } from './tab-manager';
import { listShells } from './shell-picker';
import { loadSettings, setOnSettingsChanged, updateSetting, getSettings, computeTerminalTheme, applyInitial } from './settings';
import { loadWebgl, applyTerminalPadding, fontStack, paneFontSize } from './terminal';
import { SettingsPanel } from './settings-panel';
import type { Settings } from './settings';

async function main() {
  const root = document.getElementById('termpaper-root');
  const tabBar = document.getElementById('titlebar-tabs');
  if (!root || !tabBar) return;

  // Load settings before creating tabs
  await loadSettings();

  const tabManager = new TabManager(root, tabBar);

  // Settings panel
  const settingsPanel = new SettingsPanel((key, value) => {
    updateSetting(key as keyof Settings, value);
  });
  document.body.appendChild(settingsPanel.element);
  settingsPanel.loadValues(getSettings());

  // When settings change, update all terminal themes and toggle WebGL
  let prevHadImage = !!getSettings().backgroundImagePath;
  setOnSettingsChanged((settings) => {
    const theme = computeTerminalTheme();
    const hasImage = !!settings.backgroundImagePath;
    const imageToggled = hasImage !== prevHadImage;
    prevHadImage = hasImage;

    tabManager.forEachTerminal((terminal, leaf) => {
      if (imageToggled) {
        if (hasImage && leaf.webglAddon) {
          // Dispose WebGL so DOM renderer handles transparency
          try { leaf.webglAddon.dispose(); } catch { /* already disposed */ }
          leaf.webglAddon = null;
        } else if (!hasImage && !leaf.webglAddon) {
          // Re-enable WebGL for opaque backgrounds
          leaf.webglAddon = loadWebgl(terminal);
        }
      }
      // Set theme AFTER renderer switch so the correct renderer picks it up
      terminal.options.theme = theme;
      applyTerminalPadding(terminal, settings.terminalPadding);
      const family = fontStack(settings.fontFamily);
      if (terminal.options.fontFamily !== family) terminal.options.fontFamily = family;
      const { size } = paneFontSize(settings.fontSize, leaf.fontOffset);
      if (terminal.options.fontSize !== size) terminal.options.fontSize = size;
      leaf.fit();
    });
    tabManager.applyTabActivityVisibility(settings.showTabActivity);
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

  // Global PTY event listeners — route to correct tab by session_id
  await listen<{ session_id: string; data: number[] }>('pty-output', (event) => {
    tabManager.routeOutput(event.payload.session_id, event.payload.data);
  });

  await listen<{ session_id: string }>('pty-exit', (event) => {
    tabManager.routeExit(event.payload.session_id);
  });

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
  }

  // Cross-window drag hover — show placeholder in target window's tab bar
  let dragCache: { scaleFactor: number; posX: number; posY: number } | null = null;

  await listen<{
    sessionId: string;
    shellName: string;
    useTcp: boolean;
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
    sessionId: string;
    shellName: string;
    useTcp: boolean;
    screenX: number;
    screenY: number;
    sourceLabel: string;
  }>('tab-drop', async (event) => {
    const { sessionId, shellName, useTcp, screenX, screenY, sourceLabel } = event.payload;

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
      tabManager.adoptSession(sessionId, shellName, useTcp, dropIndex);
      const { emit } = await import('@tauri-apps/api/event');
      await emit('tab-drop-accepted', { sessionId });
    }
  });

  // Listen for new-tab-requested events (single-instance "New Tab" spawn behavior)
  await listen<{ shell: string | null }>('new-tab-requested', (event) => {
    tabManager.createTab(event.payload.shell, event.payload.shell ?? 'Terminal');
  });

  // Check for adopt parameter (torn-off tab from another window)
  const params = new URLSearchParams(window.location.search);
  const adoptSessionId = params.get('adopt');
  const shellParam = params.get('shell');

  if (adoptSessionId) {
    const shellName = params.get('shellName') || 'Terminal';
    const useTcp = params.get('useTcp') === 'true';
    tabManager.adoptSession(adoptSessionId, shellName, useTcp);
  } else if (shellParam) {
    await tabManager.createTab(shellParam, params.get('shellName') || shellParam);
  } else {
    // Create initial tab using CLI launch args
    const launchArgs = await invoke<{ shell: string | null }>('get_launch_args');
    await tabManager.createTab(launchArgs.shell, launchArgs.shell ?? 'Terminal');
  }
}

main();
