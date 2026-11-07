/**
 * Saving and restoring windows. Each window has a stable id and keeps its
 * layout in `session/<id>.json` and its panes' history in
 * `session/<id>.scrollback.json`, rewritten as things change. Presets are
 * window layouts saved by name in `presets/<name>.json`, opened as new
 * windows; templates are single tabs saved in `templates/<name>.json`,
 * opened as a new tab or a new window.
 *
 * Every save is stamped with the run (app start) that made it. Closing a
 * window ends its shells and keeps its files, stamped with the time it
 * closed (a window closed by closing its last tab is discarded). The next
 * start judges the last run's windows only: if all closed, those closed
 * within CLOSED_TOGETHER_MS of the last (the app quitting: one by one, or all
 * at once at shutdown) come back; after a crash, the ones still open do. The
 * others, closed while the app ran on, are discarded silently; windows of
 * earlier runs, which the user kept, stay. Then it asks which saved windows
 * to reopen and discards the rest.
 */

import { newWindowOptions } from './window-options';
import { invoke } from './invoke';
import { getCurrentWindow, availableMonitors, LogicalPosition } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { asPreset, closedAt, isValidPresetName, keptAtStart, lastActive, parseTemplate, runIdOf, parseWindowLayout, stableStringify, withFreshIds } from './layout';
import { chooseStart, chooseWindowsToRestore } from './restore-dialog';
import type { SavedWindow } from './restore-dialog';
import type { TabLayout, WindowBounds, WindowLayout } from './layout';
import type { TabManager } from './tab-manager';
import { log, errorKind, LogThrottle, warnWith } from './log';
import { setWindowSize, windowSize } from './window-options';

const layoutPath = (id: string) => `session/${id}.json`;
const scrollbackPath = (id: string) => `session/${id}.scrollback.json`;
const presetPath = (name: string) => `presets/${name}.json`;
const templatePath = (name: string) => `templates/${name}.json`;

/** How often the layout is checked for changes, and how often changed history is saved. */
const LAYOUT_INTERVAL_MS = 2000;
const SCROLLBACK_INTERVAL_MS = 30000;

async function readJson(path: string): Promise<unknown> {
  const raw = await invoke<string | null>('read_config', { path });
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch (e) {
    // Its message can quote the file (a window's titles and paths): the kind is enough to find it.
    log.warn('session', `${path} does not parse; it is left out:`, errorKind(e));
    return null;
  }
}

const writeConfig = (path: string, data: string) => invoke('write_config', { path, data });
const deleteConfig = (path: string): Promise<void> => invoke<void>('delete_config', { path }).catch(warnWith('session', 'delete_config failed:'));

let runPromise: Promise<{ runId?: number }> | null = null;

/** `{ runId }`: this run of the app (its start time, the same for all its windows); {} if unknown. */
function currentRun(): Promise<{ runId?: number }> {
  runPromise ??= invoke<number>('run_id')
    .then((runId) => (typeof runId === 'number' && runId > 0 ? { runId } : {}))
    .catch((e) => {
      log.warn('session', 'run_id failed:', e);
      return {};
    });
  return runPromise;
}

async function currentBounds(): Promise<WindowBounds> {
  const win = getCurrentWindow();
  const scale = await win.scaleFactor();
  const pos = (await win.outerPosition()).toLogical(scale);
  const size = (await windowSize(win)).toLogical(scale);
  const maximized = await invoke<boolean>('window_is_maximized');
  const round = (n: number) => Math.round(n);
  return { x: round(pos.x), y: round(pos.y), width: round(size.width), height: round(size.height), maximized };
}

/** True if the window's title bar would land on a connected monitor. */
async function onScreen(b: WindowBounds): Promise<boolean> {
  const monitors = await availableMonitors().catch((e) => {
    log.warn('session', 'Could not list the monitors:', e);
    return [];
  });
  return monitors.some((m) => {
    const s = m.scaleFactor;
    const [x, y, w, h] = [m.position.x / s, m.position.y / s, m.size.width / s, m.size.height / s];
    const px = b.x + 40;
    const py = b.y + 10;
    return px >= x && px < x + w && py >= y && py < y + h;
  });
}

async function applyBounds(b: WindowBounds | null): Promise<void> {
  if (!b) return;
  const win = getCurrentWindow();
  if (await onScreen(b)) {
    // Its inner size, as saved (windowSize), with no caption added in Windows' system frame.
    await setWindowSize(b.width, b.height);
    await win.setPosition(new LogicalPosition(b.x, b.y));
  }
  if (b.maximized) await invoke('window_set_maximized', { maximized: true });
}

export class WindowSession {
  private lastLayout = '';
  private lastScrollbackSave = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private closing = false;
  private saving = false;
  /** A save that keeps failing (a full disk) is tried every LAYOUT_INTERVAL_MS: logged once a minute. */
  private readonly saveFailures = new LogThrottle(60000);
  /** The save being written: the next one waits for it, so the last made is the last written. */
  private writing: Promise<void> = Promise.resolve();

  constructor(private tabs: TabManager, public id: string = crypto.randomUUID()) {}

  /** Whether this window is saved for the next start: not one opened for a `termpaper -w`/`-W` request. */
  private persist = true;

  /**
   * Start saving periodically, and save on close (or discard, with no tab left). With `persist`
   * false (a window opened for a `termpaper -w`/`-W` request) nothing is ever saved, so nothing
   * of it comes back at the next start; its shells still end when it closes.
   */
  start(opts: { persist?: boolean } = {}): void {
    this.persist = opts.persist ?? true;
    // The id is settled now (restored or fresh). Should the app destroy this
    // window itself (its page kept crashing), it drops these files.
    invoke('set_window_session', { windowId: this.id }).catch(warnWith('session', 'set_window_session failed:'));
    this.lastScrollbackSave = Date.now();
    this.timer = setInterval(() => { this.save(false).catch(warnWith('session', 'Could not save the window:')); }, LAYOUT_INTERVAL_MS);
    getCurrentWindow().onCloseRequested(() => {
      // Asked again while closing (its last tab closed meanwhile, say, when a
      // shell exited 0): finish the first close, and keep what it saved.
      this.closingDone ??= this.closeNow();
      return this.closingDone;
    }).catch(warnWith('session', 'Could not watch for the window closing:'));
  }

  private closingDone: Promise<void> | null = null;

  /** Saved from now on: a `termpaper -w` window that took a tab from another window is an ordinary one. */
  keep(): void {
    this.persist = true;
  }

  /**
   * Save (stamped with closedAt), then end this window's shells. Nothing is
   * deleted here: the next start decides which windows come back (see
   * `keptAtStart`).
   */
  private async closeNow(): Promise<void> {
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    try {
      if (this.tabs.tabCount === 0) await this.after(() => this.discard());
      else await this.after(() => this.write(true));
    } catch (e) {
      log.warn('session', 'Could not save the window on close:', e);
    }
    this.tabs.endSessions();
  }

  private async save(final: boolean): Promise<void> {
    if (this.closing || this.saving) return;
    this.saving = true;
    try {
      await this.after(() => this.write(final));
    } catch (e) {
      this.saveFailures.warn('save', 'session', 'Could not save the window:', e);
    } finally {
      this.saving = false;
    }
  }

  /** Runs `step` once the save under way, if any, has been written. */
  private after(step: () => Promise<void>): Promise<void> {
    const next = this.writing.then(step);
    // The next step waits for this one whatever its end; its failure is the caller's (`next`).
    this.writing = next.catch(() => {});
    return next;
  }

  private async write(final: boolean): Promise<void> {
    if (!this.persist) return;
    const { tabs, activeTab } = this.tabs.captureTabs();
    if (tabs.length === 0) return;
    const layout: WindowLayout = { version: 1, id: this.id, bounds: await currentBounds(), activeTab, tabs };
    const text = stableStringify(layout);
    // Which run saved it, and when it closed, decide whether it comes back (`keptAtStart`).
    const run = await currentRun();
    if (final) {
      // closedAt also tells the restore dialog when the window was last in use.
      const now = Date.now();
      await writeConfig(layoutPath(this.id), stableStringify({ ...layout, ...run, savedAt: now, closedAt: now }));
      this.lastLayout = text;
    } else if (text !== this.lastLayout) {
      await writeConfig(layoutPath(this.id), stableStringify({ ...layout, ...run, savedAt: Date.now() }));
      this.lastLayout = text;
    }
    if (final || Date.now() - this.lastScrollbackSave >= SCROLLBACK_INTERVAL_MS) {
      const scrollback = this.tabs.collectScrollback(!final);
      this.lastScrollbackSave = Date.now();
      if (scrollback) await writeConfig(scrollbackPath(this.id), JSON.stringify(scrollback));
    }
  }

  private async discard(): Promise<void> {
    await deleteConfig(layoutPath(this.id));
    await deleteConfig(scrollbackPath(this.id));
  }

  /** Rebuild this window from its saved files. False if there is nothing usable. */
  async restoreOwn(id: string): Promise<boolean> {
    const layout = parseWindowLayout(await readJson(layoutPath(id)));
    if (!layout) return false;
    await applyBounds(layout.bounds);
    await this.restoreTabs(layout);
    // Only now, and only with a tab built: had the restore failed, saving
    // under its id would overwrite the saved window.
    if (this.tabs.tabCount === 0) return false;
    this.id = id;
    return true;
  }

  private async restoreTabs(layout: WindowLayout): Promise<void> {
    const raw = await readJson(scrollbackPath(layout.id));
    const scrollback: Record<string, string> = {};
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) if (typeof v === 'string') scrollback[k] = v;
    }
    await this.tabs.restoreTabs(layout.tabs, layout.activeTab, scrollback, true);
  }

  /**
   * At app start: ask whether to start fresh, restore, or quit. Restoring
   * asks which saved windows to reopen and discards the others; the most
   * recently active one chosen is rebuilt in this window, the rest open as
   * new windows. 'fresh' when this window should open a new tab instead.
   */
  async restoreAll(): Promise<'restored' | 'fresh' | 'cancelled'> {
    const names = await invoke<string[]>('list_config', { dir: 'session' }).catch((e): string[] => {
      log.warn('session', 'list_config failed; no saved window comes back:', e);
      return [];
    });
    const saved: (SavedWindow & { runId: number; closedAt: number | null })[] = [];
    for (const name of names) {
      if (name.endsWith('.scrollback')) {
        // History whose layout is gone.
        if (!names.includes(name.slice(0, -'.scrollback'.length))) await deleteConfig(`session/${name}.json`);
        continue;
      }
      const raw = await readJson(layoutPath(name));
      const layout = parseWindowLayout(raw);
      if (!layout || layout.id !== name) {
        await deleteConfig(layoutPath(name));
        await deleteConfig(scrollbackPath(name));
        continue;
      }
      saved.push({ layout, activeAt: lastActive(raw), runId: runIdOf(raw), closedAt: closedAt(raw) });
    }
    // Windows the last run closed while it ran on are not kept.
    const recent = keptAtStart(saved, (w) => w);
    for (const { layout } of recent.drop) {
      await deleteConfig(layoutPath(layout.id));
      await deleteConfig(scrollbackPath(layout.id));
    }
    saved.splice(0, saved.length, ...recent.keep);
    if (saved.length === 0) return 'fresh';
    saved.sort((a, b) => b.activeAt - a.activeAt);

    const choice = await chooseStart(saved.length);
    if (choice === 'cancel') return 'cancelled';
    if (choice === 'new' || choice === 'new-clear') {
      if (choice === 'new-clear') await WindowSession.discardAll();
      return 'fresh';
    }
    const keep = await chooseWindowsToRestore(saved);
    for (const { layout } of saved) {
      if (keep.has(layout.id)) continue;
      await deleteConfig(layoutPath(layout.id));
      await deleteConfig(scrollbackPath(layout.id));
    }
    const [first, ...rest] = saved.filter(({ layout }) => keep.has(layout.id));
    if (!first) return 'fresh';

    try {
      await applyBounds(first.layout.bounds);
      await this.restoreTabs(first.layout);
      // Only now, and only with a tab built: had the restore failed, saving
      // under its id would overwrite the saved window (kept for the next start).
      if (this.tabs.tabCount === 0) return 'fresh';
      this.id = first.layout.id;
    } finally {
      // The other windows open whatever became of this one.
      rest.forEach(({ layout }, i) => {
        const b = layout.bounds;
        new WebviewWindow(`termpaper-${Date.now()}-${i}`, newWindowOptions({
          url: `index.html?${new URLSearchParams({ restore: layout.id })}`,
          title: 'Termpaper',
          decorations: false,
          ...(b ? { x: b.x, y: b.y, width: b.width, height: b.height } : {}),
        }));
      });
    }
    return 'restored';
  }

  /** At start with restoring turned off: drop what earlier sessions saved. */
  static async discardAll(): Promise<void> {
    const names = await invoke<string[]>('list_config', { dir: 'session' }).catch((e) => {
      log.warn('session', 'list_config failed:', e);
      return [];
    });
    for (const name of names) await deleteConfig(`session/${name}.json`);
  }
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export function listPresets(): Promise<string[]> {
  return invoke<string[]>('list_config', { dir: 'presets' }).catch((e) => {
    log.warn('preset', 'list_config failed:', e);
    return [];
  });
}

export async function presetExists(name: string): Promise<boolean> {
  return (await listPresets()).includes(name);
}

/** Save this window's tabs and panes, and its size, as a preset. */
export async function savePreset(name: string, tabs: TabManager): Promise<void> {
  if (!isValidPresetName(name)) throw new Error(`Invalid preset name: ${name}`);
  const { tabs: layout, activeTab } = tabs.captureTabs();
  const { width, height } = await currentBounds();
  await writeConfig(presetPath(name), stableStringify({ version: 1, name, size: { width, height }, activeTab, tabs: asPreset(layout) }));
}

export function deletePreset(name: string): Promise<void> {
  return deleteConfig(presetPath(name));
}

/** Open a new window, offset from this one, built from a preset. */
export async function openPresetWindow(name: string): Promise<void> {
  const raw = (await readJson(presetPath(name))) as { size?: { width?: unknown; height?: unknown } } | null;
  const win = getCurrentWindow();
  const scale = await win.scaleFactor();
  const pos = (await win.outerPosition()).toLogical(scale);
  const current = (await windowSize(win)).toLogical(scale);
  const dim = (v: unknown, fallback: number) => (typeof v === 'number' && v >= 100 ? v : fallback);
  new WebviewWindow(`termpaper-${Date.now()}`, newWindowOptions({
    url: `index.html?${new URLSearchParams({ preset: name })}`,
    title: 'Termpaper',
    width: dim(raw?.size?.width, current.width),
    height: dim(raw?.size?.height, current.height),
    x: pos.x + 32,
    y: pos.y + 32,
    decorations: false,
  }));
}

/** Build this (new) window's tabs from a preset, with fresh pane ids. False if it can't be read. */
export async function restorePreset(name: string, tabs: TabManager): Promise<boolean> {
  const layout = parseWindowLayout(await readJson(presetPath(name)));
  if (!layout) return false;
  await tabs.restoreTabs(withFreshIds(layout.tabs, () => crypto.randomUUID()), layout.activeTab, {}, true);
  return true;
}

// ---------------------------------------------------------------------------
// Tab templates
// ---------------------------------------------------------------------------

export function listTemplates(): Promise<string[]> {
  return invoke<string[]>('list_config', { dir: 'templates' }).catch((e): string[] => {
    log.warn('template', 'list_config failed:', e);
    return [];
  });
}

export async function templateExists(name: string): Promise<boolean> {
  return (await listTemplates()).includes(name);
}

/** Save one tab's panes as a template; like a preset, each pane starts where it is now. */
export async function saveTemplate(name: string, tab: TabLayout): Promise<void> {
  if (!isValidPresetName(name)) throw new Error(`Invalid template name: ${name}`);
  await writeConfig(templatePath(name), stableStringify({ version: 1, name, tab: asPreset([tab])[0] }));
}

export function deleteTemplate(name: string): Promise<void> {
  return deleteConfig(templatePath(name));
}

/** Add a tab built from a template to this window, with fresh pane ids. False if it can't be read. */
export async function openTemplateTab(name: string, tabs: TabManager): Promise<boolean> {
  const tab = parseTemplate(await readJson(templatePath(name)));
  if (!tab) return false;
  await tabs.restoreTabs(withFreshIds([tab], () => crypto.randomUUID()), 0, {}, true);
  return true;
}

/** Open a new window, offset from this one and the same size, holding a tab built from a template. */
export async function openTemplateWindow(name: string): Promise<void> {
  const win = getCurrentWindow();
  const scale = await win.scaleFactor();
  const pos = (await win.outerPosition()).toLogical(scale);
  const size = (await windowSize(win)).toLogical(scale);
  new WebviewWindow(`termpaper-${Date.now()}`, newWindowOptions({
    url: `index.html?${new URLSearchParams({ template: name })}`,
    title: 'Termpaper',
    width: size.width,
    height: size.height,
    x: pos.x + 32,
    y: pos.y + 32,
    decorations: false,
  }));
}
