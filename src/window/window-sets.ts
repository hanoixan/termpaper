/**
 * The window set manager (window-set-manager.ts) as this window makes it: its actions over the window
 * set files (window-sets.ts) and the other windows, and the title bar's button that opens it.
 */
import { emit, emitTo } from '@tauri-apps/api/event';
import { WindowSetManager } from '../window-set-manager';
import { createWindowSet, deleteWindowSet, listWindowSets, openWindows, setAutoUpdate, setFileNames } from '../window-sets';
import type { WindowBase, WindowContext } from './context';

/** How long a new set waits for the windows chosen to write themselves in. */
const JOIN_WAIT_MS = 5000;

/** The window set manager, its current set this window's session's. */
export function makeWindowSetManager({ win, hooks }: WindowBase): WindowSetManager {
  return new WindowSetManager({
    list: listWindowSets,
    currentSet: () => hooks.session?.membership?.name ?? null,
    windows: openWindows,
    taken: setFileNames,
    thisWindow: win.label,
    create: async (name, labels) => {
      await createWindowSet(name);
      // Each window chosen joins it, and writes itself into its file.
      const members = Object.fromEntries(labels.map((label) => [label, crypto.randomUUID()]));
      await Promise.all(labels.map((label) => emitTo(label, 'window-set-join', { name, members })));
      // Done once each window has written itself in (or a while has passed): the list then shows them all.
      const until = Date.now() + JOIN_WAIT_MS;
      while (Date.now() < until) {
        const made = (await listWindowSets()).find((set) => set.name === name);
        if ((made?.windows.length ?? 0) >= labels.length) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    },
    update: (name) => emit('window-set-update', { name }),
    setAutoUpdate,
    remove: deleteWindowSet,
    load: async (name) => { await hooks.session?.loadSet(name, false); },
  });
}

/** The title bar's button beside the gear opens it: its press takes no keyboard, as the gear's does not. */
export function wireWindowSetsButton({ setManager }: WindowContext): void {
  const setsButton = document.getElementById('titlebar-window-sets');
  setsButton?.addEventListener('mousedown', (e) => e.preventDefault());
  setsButton?.addEventListener('click', () => setManager.toggle());
}
