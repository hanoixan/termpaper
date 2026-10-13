/**
 * Saving and restoring windows. Each window has a stable id and keeps its
 * layout in `session/<id>.json` and its panes' history in
 * `session/<id>.scrollback.json`, rewritten as things change. Presets are
 * layouts saved by name in `presets/<name>.json`, opened as new windows.
 *
 * Closing a window while others stay open discards its files; closing the
 * last one keeps them, so the next start reopens it.
 */

import { invoke } from '@tauri-apps/api/core';
import { getCurrentWindow, availableMonitors, LogicalPosition, LogicalSize } from '@tauri-apps/api/window';
import { WebviewWindow, getAllWebviewWindows } from '@tauri-apps/api/webviewWindow';
import { asPreset, isValidPresetName, parseWindowLayout, stableStringify, withFreshIds } from './layout';
import type { WindowBounds, WindowLayout } from './layout';
import type { TabManager } from './tab-manager';

const layoutPath = (id: string) => `session/${id}.json`;
const scrollbackPath = (id: string) => `session/${id}.scrollback.json`;
const presetPath = (name: string) => `presets/${name}.json`;

/** How often the layout is checked for changes, and how often changed history is saved. */
const LAYOUT_INTERVAL_MS = 2000;
const SCROLLBACK_INTERVAL_MS = 30000;

async function readJson(path: string): Promise<unknown> {
  const raw = await invoke<string | null>('read_config', { path });
  if (raw === null) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const writeConfig = (path: string, data: string) => invoke('write_config', { path, data });
const deleteConfig = (path: string): Promise<void> => invoke<void>('delete_config', { path }).catch(() => {});

async function currentBounds(): Promise<WindowBounds> {
  const win = getCurrentWindow();
  const scale = await win.scaleFactor();
  const pos = (await win.outerPosition()).toLogical(scale);
  const size = (await win.outerSize()).toLogical(scale);
  const maximized = await win.isMaximized();
  const round = (n: number) => Math.round(n);
  return { x: round(pos.x), y: round(pos.y), width: round(size.width), height: round(size.height), maximized };
}

/** True if the window's title bar would land on a connected monitor. */
async function onScreen(b: WindowBounds): Promise<boolean> {
  const monitors = await availableMonitors().catch(() => []);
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
    await win.setSize(new LogicalSize(b.width, b.height));
    await win.setPosition(new LogicalPosition(b.x, b.y));
  }
  if (b.maximized) await win.maximize();
}

export class WindowSession {
  private lastLayout = '';
  private lastScrollbackSave = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private closing = false;
  private saving = false;

  constructor(private tabs: TabManager, public id: string = crypto.randomUUID()) {}

  /** Start saving periodically, and save or discard on close. */
  start(): void {
    this.lastScrollbackSave = Date.now();
    this.timer = setInterval(() => { void this.save(false); }, LAYOUT_INTERVAL_MS);
    getCurrentWindow().onCloseRequested(async () => {
      this.closing = true;
      if (this.timer) clearInterval(this.timer);
      try {
        const label = getCurrentWindow().label;
        const others = (await getAllWebviewWindows()).filter((w) => w.label !== label);
        if (others.length > 0 || this.tabs.tabCount === 0) await this.discard();
        else await this.write(true);
      } catch (e) {
        console.warn('[SESSION] Save on close failed:', e);
      }
    });
  }

  private async save(final: boolean): Promise<void> {
    if (this.closing || this.saving) return;
    this.saving = true;
    try {
      await this.write(final);
    } catch (e) {
      console.warn('[SESSION] Save failed:', e);
    } finally {
      this.saving = false;
    }
  }

  private async write(final: boolean): Promise<void> {
    const { tabs, activeTab } = this.tabs.captureTabs();
    if (tabs.length === 0) return;
    const layout: WindowLayout = { version: 1, id: this.id, bounds: await currentBounds(), activeTab, tabs };
    const text = stableStringify(layout);
    if (text !== this.lastLayout) {
      // savedAt picks which window a restore puts in the main window.
      await writeConfig(layoutPath(this.id), stableStringify({ ...layout, savedAt: Date.now() }));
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
  async restoreOwn(): Promise<boolean> {
    const layout = parseWindowLayout(await readJson(layoutPath(this.id)));
    if (!layout) return false;
    await applyBounds(layout.bounds);
    await this.restoreTabs(layout);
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
   * At app start: reopen every saved window. The most recently saved one is
   * rebuilt in this window; the rest open as new windows. False if none was saved.
   */
  async restoreAll(): Promise<boolean> {
    const names = (await invoke<string[]>('list_config', { dir: 'session' }).catch(() => []))
      .filter((n) => !n.endsWith('.scrollback'));
    const saved: { layout: WindowLayout; savedAt: number }[] = [];
    for (const name of names) {
      const raw = await readJson(layoutPath(name));
      const layout = parseWindowLayout(raw);
      if (!layout || layout.id !== name) {
        await deleteConfig(layoutPath(name));
        await deleteConfig(scrollbackPath(name));
        continue;
      }
      const savedAt = (raw as { savedAt?: unknown }).savedAt;
      saved.push({ layout, savedAt: typeof savedAt === 'number' ? savedAt : 0 });
    }
    if (saved.length === 0) return false;
    saved.sort((a, b) => b.savedAt - a.savedAt);

    const [first, ...rest] = saved;
    this.id = first.layout.id;
    await applyBounds(first.layout.bounds);
    await this.restoreTabs(first.layout);
    rest.forEach(({ layout }, i) => {
      const b = layout.bounds;
      new WebviewWindow(`termpaper-${Date.now()}-${i}`, {
        url: `index.html?${new URLSearchParams({ restore: layout.id })}`,
        title: 'Termpaper',
        decorations: false,
        ...(b ? { x: b.x, y: b.y, width: b.width, height: b.height } : {}),
      });
    });
    return true;
  }

  /** At start with restoring turned off: drop what earlier sessions saved. */
  static async discardAll(): Promise<void> {
    const names = await invoke<string[]>('list_config', { dir: 'session' }).catch(() => []);
    for (const name of names) await deleteConfig(`session/${name}.json`);
  }
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

export function listPresets(): Promise<string[]> {
  return invoke<string[]>('list_config', { dir: 'presets' }).catch(() => []);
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
  const current = (await win.outerSize()).toLogical(scale);
  const dim = (v: unknown, fallback: number) => (typeof v === 'number' && v >= 100 ? v : fallback);
  new WebviewWindow(`termpaper-${Date.now()}`, {
    url: `index.html?${new URLSearchParams({ preset: name })}`,
    title: 'Termpaper',
    width: dim(raw?.size?.width, current.width),
    height: dim(raw?.size?.height, current.height),
    x: pos.x + 32,
    y: pos.y + 32,
    decorations: false,
  });
}

/** Build this (new) window's tabs from a preset, with fresh pane ids. False if it can't be read. */
export async function restorePreset(name: string, tabs: TabManager): Promise<boolean> {
  const layout = parseWindowLayout(await readJson(presetPath(name)));
  if (!layout) return false;
  await tabs.restoreTabs(withFreshIds(layout.tabs, () => crypto.randomUUID()), layout.activeTab, {}, true);
  return true;
}
