/**
 * The title bar's + (new tab) and [+] (new window) lists and, on macOS, the same lists in the system's
 * menu bar (app-menu.ts): the shells, tab templates, window presets and window sets, each listed again
 * when its files change on disk (`config-changed`).
 */
import { listen } from '@tauri-apps/api/event';
import { AppMenu } from '../app-menu';
import { runAppAction } from '../app-actions';
import { log, warnWith } from '../log';
import { popupMenu } from '../native-menu';
import { newDropdownItems, parseChoice, renderShellItems } from '../new-dropdown-menu';
import { promptPresetName, renderSavedItems } from '../preset-ui';
import { reloadSettings } from '../settings';
import { listShells, onShellsChanged, shellsChanged, shellsFileStatus, type ShellInfo } from '../shell-picker';
import { setNewDropdownMode, type NewButtonMode } from '../tab-manager';
import {
  deletePreset, deleteTemplate, listPresets, listTemplates, openPresetWindow, openTemplateTab, openTemplateWindow, presetExists, savePreset,
  saveTemplate, templateExists,
} from '../window-session';
import { listWindowSets } from '../window-sets';
import type { WindowContext } from './context';

/** What the bar's lists hold, for the HTML dropdown and the menus in macOS's menu bar, listed again as their files change. */
class NewLists {
  shells: ShellInfo[] = [];
  /** What is wrong with the shells files, shown in the list. */
  shellsProblems: string[] = [];
  presets: string[] = [];
  templates: string[] = [];
  sets: string[] = [];
  /** A listing an older change started, settling after a newer one's, is dropped: the newest wins. */
  private shellsGen = 0;

  constructor(private readonly ctx: WindowContext, private readonly dropdown: HTMLElement | null) {}

  /** Presets: listed in the dropdown for a new window, saved from a pane's menu. */
  async refreshPresets(): Promise<void> {
    const { dropdown } = this;
    if (!dropdown) return;
    this.presets = await listPresets();
    this.ctx.hooks.appMenu?.changed();
    renderSavedItems(dropdown, 'preset', this.presets, (name) => {
      openPresetWindow(name).catch((e) => log.warn('preset', 'Could not open a preset:', e));
    }, (name) => {
      deletePreset(name).then(() => this.refreshPresets()).catch(warnWith('preset', 'Could not delete a preset:'));
    });
  }

  /** Templates: one tab each, listed for both buttons; + adds the tab here, [+] opens it in a new window. */
  async refreshTemplates(): Promise<void> {
    const { dropdown } = this;
    if (!dropdown) return;
    this.templates = await listTemplates();
    this.ctx.hooks.appMenu?.changed();
    renderSavedItems(dropdown, 'template', this.templates, (name) => {
      const opened = dropdown.dataset.mode === 'window' ? openTemplateWindow(name) : openTemplateTab(name, this.ctx.tabManager);
      Promise.resolve(opened).catch((e) => log.warn('template', 'Could not open a template:', e));
    }, (name) => {
      deleteTemplate(name).then(() => this.refreshTemplates()).catch(warnWith('template', 'Could not delete a template:'));
    });
  }

  /** The window sets, for the menus in macOS's menu bar. */
  async refreshSets(): Promise<void> {
    if (!this.ctx.mac) return;
    this.sets = (await listWindowSets()).map((set) => set.name);
    this.ctx.hooks.appMenu?.changed();
  }

  /** The shells (shell-picker.ts: the shipped shells file and the user's). */
  async refreshShells(): Promise<void> {
    const gen = ++this.shellsGen;
    const [shells, status] = await Promise.all([listShells(), shellsFileStatus()]);
    if (gen !== this.shellsGen) return;
    this.shells = shells;
    this.shellsProblems = status?.problems ?? [];
    this.ctx.hooks.appMenu?.changed();
    const { dropdown } = this;
    if (!dropdown) return;
    const { tabManager } = this.ctx;
    renderShellItems(dropdown, this.shells, this.shellsProblems, (shell) => {
      dropdown.classList.remove('open');
      if (dropdown.dataset.mode === 'window') {
        tabManager.createWindow(shell.path, shell.name).catch(warnWith('tab', 'Could not open a window:'));
      } else {
        tabManager.createTab(shell.path, shell.name).catch(warnWith('tab', 'Could not open a tab:'));
      }
    });
  }
}

/** Save as template and Save as preset from a pane's menu: a name asked for, then the list shown again. */
function wireSaveRequests({ tabManager }: WindowContext, lists: NewLists): void {
  tabManager.onSaveTemplateRequested = (x, y, layout) => {
    (async () => {
      const name = await promptPresetName(x, y, templateExists, 'Template name');
      if (name) {
        await saveTemplate(name, layout);
        await lists.refreshTemplates();
      }
    })().catch(warnWith('template', 'Could not save a template:'));
  };
  tabManager.onSavePresetRequested = (x, y) => {
    (async () => {
      const name = await promptPresetName(x, y, presetExists);
      if (name) {
        await savePreset(name, tabManager);
        await lists.refreshPresets();
      }
    })().catch(warnWith('preset', 'Could not save a preset:'));
  };
}

/** settings.json, presets/, templates/, window-sets/ or the shells file changed on disk: by hand, or from another window. */
async function wireConfigChanges({ setManager }: WindowContext, lists: NewLists): Promise<void> {
  await listen<{ kind: string }>('config-changed', (event) => {
    if (event.payload.kind === 'settings') reloadSettings().catch(warnWith('settings', 'Could not read the settings again:'));
    else if (event.payload.kind === 'presets') lists.refreshPresets().catch(warnWith('preset', 'Could not list the presets:'));
    else if (event.payload.kind === 'templates') lists.refreshTemplates().catch(warnWith('template', 'Could not list the templates:'));
    // The shells file changed, or Settings' Shells file names another once settings.json is saved (config.rs).
    else if (event.payload.kind === 'shells') shellsChanged();
    else if (event.payload.kind === 'window-sets') {
      setManager.refresh().catch(warnWith('window-set', 'Could not list the window sets:'));
      lists.refreshSets().catch(warnWith('window-set', 'Could not list the window sets:'));
    }
  });
}

/** + and [+]: the HTML dropdown, or in macOS's full screen title bar a native menu (full-screen.ts). */
async function wireNewButtons(ctx: WindowContext, lists: NewLists, dropdown: HTMLElement): Promise<void> {
  const { tabManager, hooks } = ctx;
  const newTabBtn = document.getElementById('titlebar-new-tab');
  const newWindowBtn = document.getElementById('titlebar-new-window');
  if (!newTabBtn || !newWindowBtn) return;
  // The list of + or [+] as a native menu at `anchor`'s bottom left, its choice run as the HTML item's is.
  const openNewMenu = async (mode: NewButtonMode, anchor: HTMLElement): Promise<void> => {
    const box = anchor.getBoundingClientRect();
    const items = newDropdownItems(mode, lists.shells.map((s) => s.name), lists.templates, lists.presets, lists.shellsProblems.length > 0);
    // What had the keyboard (a pane's terminal, from a click on the button) gets it back once the menu is gone;
    // never the button. From tab focus mode nothing had it: the mode's end gave the pane the keyboard already.
    const before = document.activeElement;
    const id = await popupMenu(items, box.left, box.bottom);
    if (before instanceof HTMLElement && before !== document.body && before !== anchor && before.isConnected && document.activeElement !== before) {
      before.focus({ preventScroll: true });
    }
    // The bar left the title bar's window while the menu was open: the choice is not the user's now.
    const choice = id === null || !hooks.barInAccessory() ? null : parseChoice(id);
    if (!choice) return;
    const shell = choice.kind === 'shell' ? lists.shells.find((s) => s.name === choice.name) : undefined;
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
        deleteTemplate(choice.name).then(() => lists.refreshTemplates()).catch(warnWith('template', 'Could not delete a template:'));
        break;
      case 'delete-preset':
        deletePreset(choice.name).then(() => lists.refreshPresets()).catch(warnWith('preset', 'Could not delete a preset:'));
        break;
    }
  };
  // + and [+] chosen by the keyboard (tab focus mode) open it the same way.
  tabManager.openNativeNew = (mode) => {
    if (!hooks.barInAccessory()) return false;
    openNewMenu(mode, mode === 'window' ? newWindowBtn : newTabBtn).catch(warnWith('tab', 'Could not open the new tab menu:'));
    return true;
  };

  const toggleFor = (mode: NewButtonMode) => (e: MouseEvent) => {
    e.stopPropagation();
    if (hooks.barInAccessory()) {
      openNewMenu(mode, e.currentTarget as HTMLElement).catch(warnWith('tab', 'Could not open the new tab menu:'));
      return;
    }
    const sameMode = dropdown.dataset.mode === mode;
    setNewDropdownMode(mode);
    dropdown.classList.toggle('open', !(sameMode && dropdown.classList.contains('open')));
  };
  newTabBtn.addEventListener('click', toggleFor('tab'));
  newWindowBtn.addEventListener('click', toggleFor('window'));

  // A click elsewhere closes the dropdown; one inside it stops below.
  document.addEventListener('click', () => {
    dropdown.classList.remove('open');
  });

  dropdown.addEventListener('click', (e) => {
    e.stopPropagation();
  });

  await lists.refreshPresets();
  await lists.refreshTemplates();
}

/**
 * macOS: the bar's lists and controls in the system's menu bar too, there in full screen, where macOS's menu
 * bar comes down at the top edge in place of the bar (app-menu.ts, src-tauri/src/edit_menu.rs).
 */
async function wireAppMenu({ win, tabBar, tabManager, hooks, settingsPanel }: WindowContext, lists: NewLists): Promise<void> {
  const shellNamed = (name: string) => lists.shells.find((s) => s.name === name);
  hooks.appMenu = new AppMenu(tabBar, {
    shells: () => lists.shells.map((s) => s.name),
    templates: () => lists.templates,
    presets: () => lists.presets,
    sets: () => lists.sets,
    currentSet: () => hooks.session?.membership?.name ?? null,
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
    loadSet: (name) => { hooks.session?.loadSet(name, false).catch(warnWith('window-set', 'Could not load a window set:')); },
    selectTab: (id) => { if (tabManager.tabIds().includes(id)) tabManager.switchTab(id); },
    about: () => settingsPanel.openAbout(),
  });
  await lists.refreshSets();
}

/** The bar's new tab and new window lists, the pane menu's saves into them, and macOS's menu bar. */
export async function wireMenus(ctx: WindowContext): Promise<void> {
  // Shell dropdown shared by + (new tab) and [+] (new window)
  const dropdown = document.getElementById('titlebar-new-dropdown');
  const lists = new NewLists(ctx, dropdown);
  wireSaveRequests(ctx, lists);
  await wireConfigChanges(ctx, lists);
  // Listed again whenever the shells change.
  onShellsChanged(() => { lists.refreshShells().catch(warnWith('shell', 'Could not list the shells:')); });
  await lists.refreshShells();
  if (dropdown) await wireNewButtons(ctx, lists, dropdown);
  if (ctx.mac) await wireAppMenu(ctx, lists);
}
