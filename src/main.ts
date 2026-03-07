import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { TabManager } from './tab-manager';

async function main() {
  const root = document.getElementById('termpaper-root');
  const tabBar = document.getElementById('titlebar-tabs');
  if (!root || !tabBar) return;

  const tabManager = new TabManager(root, tabBar);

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

  // New-tab dropdown
  const newTabBtn = document.getElementById('titlebar-new-tab');
  const dropdown = document.getElementById('titlebar-new-dropdown');

  if (newTabBtn && dropdown) {
    // Populate dropdown with available shells
    let shells: { name: string; path: string }[] = [];
    try {
      shells = await invoke<{ name: string; path: string }[]>('list_shells');
    } catch (err) {
      console.warn('Failed to list shells:', err);
    }

    for (const shell of shells) {
      const item = document.createElement('button');
      item.className = 'dropdown-item';
      item.textContent = shell.name;
      item.addEventListener('click', () => {
        dropdown.classList.remove('open');
        tabManager.createTab(shell.path, shell.name);
      });
      dropdown.appendChild(item);
    }

    newTabBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      dropdown.classList.toggle('open');
    });

    // Close dropdown when clicking elsewhere
    document.addEventListener('click', () => {
      dropdown.classList.remove('open');
    });

    dropdown.addEventListener('click', (e) => {
      e.stopPropagation();
    });
  }

  // Create initial tab
  await tabManager.createTab(null, 'Terminal');
}

main();
