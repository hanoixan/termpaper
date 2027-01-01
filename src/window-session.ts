/**
 * Saving and restoring windows. Each window has a stable id and keeps its
 * layout in `session/<id>.json` and its panes' history in
 * `session/<id>.scrollback.json`, rewritten as things change: its last state.
 * Presets are window layouts saved by name in `presets/<name>.json`, opened as
 * new windows; templates are single tabs saved in `templates/<name>.json`,
 * opened as a new tab or a new window.
 *
 * Every save is stamped with the run (app start) that made it. Closing a
 * window ends its shells and keeps its files, stamped with the time it
 * closed (a window closed by closing its last tab is discarded). The next
 * start's last state is the last run's windows: if all closed, those closed
 * within CLOSED_TOGETHER_MS of the last (the app quitting: one by one, or all
 * at once at shutdown); after a crash, the ones still open. The others, and
 * the windows of earlier runs, are discarded. The launch window
 * (launch-popup.ts) offers to restore them all.
 *
 * A window of a window set (window-sets.ts) keeps its membership in its
 * session file too, and its last state is its set's layout (as of the set's
 * last Update, or as it changed while the set's Auto-update was on) with the
 * window's own history and last commands. Its full layout is saved as well,
 * for when its set is gone, and for an update.
 *
 * Before an update closes Termpaper (src-tauri/src/updates.rs), every window
 * saves in full, its history included, and the app keeps their ids for the
 * next start, which brings each back as it was (`asTheyWere`): a set's window
 * too, still in its set, as it was rather than as its set was saved.
 */

import { newWindowOptions, focusWindow, destroyWindow } from './window-options';
import { invoke } from './invoke';
import { listen } from '@tauri-apps/api/event';
import { getCurrentWindow, availableMonitors, LogicalPosition } from '@tauri-apps/api/window';
import { WebviewWindow } from '@tauri-apps/api/webviewWindow';
import { asPreset, closedAt, isValidPresetName, keptAtStart, lastActive, paneLayouts, parseScrollback, parseTemplate, runIdOf, parseWindowLayout, stableStringify, withFreshIds } from './layout';
import type { TabLayout, WindowBounds, WindowLayout } from './layout';
import type { TabManager } from './tab-manager';
import { CHECKPOINT_ASKED } from './output-flow';
import { log, errorKind, LogThrottle, warnWith } from './log';
import { setWindowSize, windowSize } from './window-options';
import {
  assignSet, claimSet, markLoaded, parseMembership, putSetWindow, readWindowSet, reportTitles, setWindowFromLastState,
} from './window-sets';
import type { SetMembership, SetWindow, WindowSetFile } from './window-sets';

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

/**
 * KDE on Wayland (window_platform's `kwin`): Wayland tells no app where its window is (it reads 0, 0)
 * and lets none place it, so KWin does both (kwin.rs). Elsewhere the window itself.
 */
let kwinPlaces = false;
export function setKwinPlaces(on: boolean): void {
  kwinPlaces = on;
}
/** Where KWin last had this window: read at a final save or an Update, or where a restore asked it. */
let kwinPlace: { x: number; y: number } | null = null;

/**
 * The window's place and size now. Under KWin the place is KWin's, read when `read` (a final save, a
 * set's Update: a moment of the title showing a token), else the last one known; never known, it is
 * saved as not placed, and nothing places it at a restore.
 */
async function currentBounds(read = false): Promise<WindowBounds> {
  const win = getCurrentWindow();
  const scale = await win.scaleFactor();
  const size = (await windowSize(win)).toLogical(scale);
  const maximized = await invoke<boolean>('window_is_maximized');
  const round = (n: number) => Math.round(n);
  const [width, height] = [round(size.width), round(size.height)];
  if (kwinPlaces) {
    if (read) {
      const got = await invoke<{ x: number; y: number } | null>('window_kwin_geometry').catch(() => null);
      if (got) kwinPlace = { x: round(got.x), y: round(got.y) };
    }
    return kwinPlace ? { ...kwinPlace, width, height, maximized } : { x: 0, y: 0, width, height, maximized, placed: false };
  }
  const pos = (await win.outerPosition()).toLogical(scale);
  return { x: round(pos.x), y: round(pos.y), width, height, maximized };
}

/**
 * A torn-off tab's new window under KWin (`kwinAt` in its address: where the pointer put it, tab-drop.ts),
 * put there by KWin at its own size, as a restore is (Wayland ignores the place it was made with).
 * @internal Exported for its tests.
 */
export function parseKwinAt(text: string | null): { x: number; y: number } | null {
  const m = /^(-?\d+),(-?\d+)$/.exec(text ?? '');
  return m ? { x: Number(m[1]), y: Number(m[2]) } : null;
}

/** Puts this window at `at` through KWin, at its present size (a torn-off tab's: `parseKwinAt`). */
export async function placeWithKwin(at: { x: number; y: number }): Promise<void> {
  if (!kwinPlaces) return;
  const win = getCurrentWindow();
  const size = (await windowSize(win)).toLogical(await win.scaleFactor());
  log.info('restore', `window ${win.label}: kwin ${at.x},${at.y} (a torn-off tab, under the pointer)`);
  const placed = await invoke<boolean>('window_place', { x: at.x, y: at.y, width: Math.round(size.width), height: Math.round(size.height) })
    .catch((e) => { log.warn('session', 'window_place failed:', e); return false; });
  if (placed) kwinPlace = { ...at };
}

/** How long a window manager is given to place a window before its place is read back. */
const POSITION_SETTLE_MS = 150;

/** The most a window manager's frame puts a window off where it was asked (WSLg's shadow: 32 px). */
const FRAME_OFFSET_MAX = 64;

/**
 * Where to ask again for a window asked to be at `asked` and read back at `got`: off by the same amount
 * the other way, so it lands where asked; null when it is there already (within a pixel), and null when
 * it is off by more than a frame's offset (`FRAME_OFFSET_MAX`): the window manager moved it to keep it
 * on screen (a window saved near an edge, or under a panel), and asking past that would land it further
 * off.
 * @internal Exported for its tests.
 */
export function correctedPosition(asked: { x: number; y: number }, got: { x: number; y: number }): { x: number; y: number } | null {
  const [dx, dy] = [asked.x - got.x, asked.y - got.y];
  if (Math.abs(dx) <= 1 && Math.abs(dy) <= 1) return null;
  if (Math.abs(dx) > FRAME_OFFSET_MAX || Math.abs(dy) > FRAME_OFFSET_MAX) return null;
  return { x: Math.round(asked.x + dx), y: Math.round(asked.y + dy) };
}

/**
 * The place a new window is made at for `bounds`: its saved one where the window can take it (not under
 * KWin, whose script places it: applyBounds) and it is on a connected screen (`onScreen`); else none, and
 * the system places it. A set from another machine, or the last state after a monitor was unplugged, so
 * never opens its windows off every screen.
 * @internal Exported for its tests.
 */
export function openingPlace(bounds: WindowBounds | null, kwin: boolean, onScreen: boolean): { x?: number; y?: number } {
  return bounds && !kwin && bounds.placed !== false && onScreen ? { x: bounds.x, y: bounds.y } : {};
}

/** What a restore does to a window to put it back at `b`, in order. @internal Exported for its tests. */
export function restoreSteps(b: WindowBounds, kwin: boolean, onScreen: boolean): ('size' | 'position' | 'kwin' | 'maximize')[] {
  const steps: ('size' | 'position' | 'kwin' | 'maximize')[] = [];
  const kwinPlaces = kwin && onScreen && b.placed !== false;
  // Under KWin its script sets the size with the place: a size of the window's own as well, still being
  // taken as KWin moved it, left it where it was at the new size (the Linux test machine, hand check 6).
  if ((onScreen && !kwinPlaces) || (kwin && b.placed === false)) steps.push('size');
  // Never a position of the app's own under KWin: Wayland cannot honor it, and KWin's is the last word.
  if (onScreen && b.placed !== false) steps.push(kwin ? 'kwin' : 'position');
  if (b.maximized) steps.push('maximize');
  return steps;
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

/** Puts the window back at `b` (`restoreSteps`), each step said in the log. */
async function applyBounds(b: WindowBounds | null): Promise<void> {
  if (!b) return;
  const win = getCurrentWindow();
  const steps = restoreSteps(b, kwinPlaces, await onScreen(b));
  for (const step of steps) {
    log.info('restore', `window ${win.label}: ${step} ${step === 'size' ? `${b.width}x${b.height}` : step === 'maximize' ? '' : `${b.x},${b.y}`}`.trim());
    if (step === 'size') {
      // Its inner size, as saved (windowSize), with no caption added in Windows' system frame.
      await setWindowSize(b.width, b.height);
    } else if (step === 'position') {
      await win.setPosition(new LogicalPosition(b.x, b.y));
      // Read back once: a window manager may put it elsewhere than asked (WSLg's counts its frame's
      // 32 px shadow, so each save and restore moved a window 32 px up and left). Asked again, offset.
      await new Promise((r) => setTimeout(r, POSITION_SETTLE_MS));
      const scale = await win.scaleFactor();
      const got = (await win.outerPosition()).toLogical(scale);
      const again = correctedPosition(b, got);
      if (again) {
        log.info('restore', `window ${win.label}: position read back at ${Math.round(got.x)},${Math.round(got.y)}; asked again at ${again.x},${again.y}`);
        await win.setPosition(new LogicalPosition(again.x, again.y));
      }
    } else if (step === 'kwin') {
      // KDE on Wayland, where no app places its own window: KWin asked to (kwin.rs).
      const placed = await invoke<boolean>('window_place', { x: b.x, y: b.y, width: b.width, height: b.height })
        .catch((e) => { log.warn('session', 'window_place failed:', e); return false; });
      if (placed) kwinPlace = { x: b.x, y: b.y };
    } else {
      await invoke('window_set_maximized', { maximized: true });
    }
  }
}

/**
 * Opens a window of the app at `query`, where `bounds` says (the default place and size without). A set's
 * window is given its set in the app's register first (`assignSet`), so a set loaded meanwhile counts it
 * as open while its page loads.
 */
async function openWindowAt(
  query: Record<string, string>, bounds: WindowBounds | null, i = 0, set: SetMembership | null = null, given: string | null = null,
): Promise<void> {
  // A label the app gave it (a set's window, claimed: in the register already), or one of its own.
  const label = given ?? `termpaper-${Date.now()}-${i}`;
  if (set && !given) await assignSet(label, set).catch(warnWith('window-set', 'Could not register a window\'s set:'));
  // Its size; its place too where the window can take one and it is on a screen (under KWin its page
  // asks KWin: applyBounds).
  const place = openingPlace(bounds, kwinPlaces, !!bounds && !kwinPlaces && (await onScreen(bounds)));
  new WebviewWindow(label, newWindowOptions({
    url: `index.html?${new URLSearchParams(query)}`,
    title: 'Termpaper',
    decorations: false,
    ...(bounds ? { ...place, width: bounds.width, height: bounds.height } : {}),
  }));
}

/** A saved window as the launch window's Restore Last State brings it back. */
interface LastStateWindow {
  /** Its layout as it comes back (a set window's, its set's: `setWindowFromLastState`). */
  layout: WindowLayout;
  /** When it was last in use (ms since the epoch), 0 if unknown. */
  activeAt: number;
  /** Its set, if it is a set window and the set is there. */
  set: SetMembership | null;
  autoUpdate: boolean;
}

/** The saved windows at start: the last state, and the files that are not part of it (to discard). */
interface LastState {
  windows: LastStateWindow[];
  /** Session files (paths) that are not the last state: discarded once a choice is made (`discardFiles`). */
  drop: string[];
}

/** The window sets read while saved windows are judged, each once, by name. */
type SetsRead = Map<string, Promise<WindowSetFile | null | 'unreadable'>>;

/** At most one write of a window to its set's file this often, while Auto-update is on. */
const SET_WRITE_MS = 5000;

/**
 * `layout` as it is compared with the last saved: its panes' change times left out. They move with every
 * byte a pane gets, and the bar shows only their minute: alone they are no change to write (counted,
 * a busy pane rewrote the session file every 2 s, and its set's file every 5 s). They are
 * written with a real change, with the history's save, and at the close.
 */
function comparable(layout: WindowLayout): string {
  return stableStringify(JSON.parse(JSON.stringify(layout, (key, value: unknown) => (key === 'changedAt' ? undefined : value))));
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
  /** The window set this window is in, and its id there; null for a free window. */
  private set: SetMembership | null = null;
  /** The set's Auto-update: each change of the window is written to its set's file too. */
  private autoUpdate = false;
  /** A change not yet written to the set's file (Auto-update writes at most every SET_WRITE_MS), and its history. */
  private setPending: { history: Record<string, string> | null } | null = null;
  private lastSetWrite = 0;
  /** The tabs' labels last given to the app's register (`reportTitles`). */
  private lastTitles = '';
  /** Whether this window is saved for the next start: not one opened for a `termpaper -w`/`-W` request. */
  private persist = true;
  /** The close under way: a second close request waits for it. */
  private closingDone: Promise<void> | null = null;
  /** A session asked for a checkpoint (`CHECKPOINT_ASKED`): taken at the next layout check. */
  private checkpointAsked = false;

  constructor(private tabs: TabManager, public id: string = crypto.randomUUID()) {}

  /** The window set this window is in, and its id there; null for a free window. */
  get membership(): SetMembership | null {
    return this.set;
  }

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
    getCurrentWindow().onCloseRequested(async (event) => {
      // Asked again while closing (its last tab closed meanwhile, say, when a
      // shell exited 0): finish the first close, and keep what it saved.
      this.closingDone ??= this.closeNow();
      await this.closingDone;
      // The app ends the window (teardown.rs): on macOS its page is closed first, as WebKit expects.
      event.preventDefault();
      await destroyWindow();
    }).catch(warnWith('session', 'Could not watch for the window closing:'));
    this.listenForSets().catch(warnWith('window-set', 'Could not listen for window sets:'));
    if (typeof window !== 'undefined') window.addEventListener(CHECKPOINT_ASKED, () => { this.checkpointAsked = true; });
    // An install over Termpaper (src-tauri/src/updates.rs): saved as it is now, then closed if asked;
    // parked if asked, its shells handed to the next run (src-tauri/src/restart.rs).
    listen<{ close: boolean; park?: boolean }>('update-quit', (event) => {
      this.saveForUpdate(event.payload.close, event.payload.park === true).catch(warnWith('update', 'Could not save the window for the update:'));
    }).catch(warnWith('update', 'Could not listen for an update:'));
    // The restart did not happen after all (its install failed): the shells parked for it are this page's again.
    listen('restart-undone', () => {
      this.unpark().catch(warnWith('update', 'Could not take the shells back:'));
    }).catch(warnWith('update', 'Could not listen for an update:'));
  }

  /**
   * Before an install over Termpaper: this window written to its set as it is now if the set's Auto-update
   * is on (a set with it off stays as it was saved), and saved in full as it is, a window that saves
   * nothing otherwise (a `termpaper -w` window, one held by the launch window) too; the app is told its
   * id, and the window closes if `close` (it saves again as it closes). It comes back as it was at the
   * next start (src-tauri/src/updates.rs, `asTheyWere`). With `park`, a restart that keeps the shells: the
   * window parks too, and its shells run on in the next run's window.
   */
  private async saveForUpdate(close: boolean, park = false): Promise<void> {
    let saved = false;
    try {
      this.keep();
      if (this.set && this.autoUpdate) await this.writeToSet(true);
      saved = (await this.saveInFull(true)) && this.tabs.tabCount > 0;
      // Its shells go to the next run, which brings this window back (src-tauri/src/restart.rs).
      if (saved && park) await this.tabs.parkWindow(this.id);
    } catch (e) {
      log.warn('update', 'Could not save the window for the update:', e);
    }
    await invoke('update_saved', { windowId: saved ? this.id : null }).catch(warnWith('update', 'update_saved failed:'));
    if (close) await getCurrentWindow().close();
  }

  /**
   * Everything written now, every pane's history included: the page is about to be recycled (recycle.ts),
   * or the app restarted (`readPlace`: the window's place read where it must be asked, KWin's, as a
   * closing window's is; a restart that keeps the shells closes no window first).
   */
  async saveInFull(readPlace = false): Promise<boolean> {
    // Not saved (a `termpaper -w` window), or closing: nothing would come back.
    if (this.closing || !this.persist) return false;
    this.lastScrollbackSave = 0;
    await this.after(() => this.write(false, readPlace));
    return true;
  }

  /**
   * Saved in full (`saveInFull`), then parked: its shells released and every pane's buffer carried, under
   * its id, for the page that comes back in its place (a recycle; an app restart). False if not saved or
   * not parked (its shells stay this page's).
   */
  async saveAndPark(): Promise<boolean> {
    if (!(await this.saveInFull())) return false;
    return this.tabs.parkWindow(this.id);
  }

  /** The shells `saveAndPark` parked taken back: the page was not recycled after all. */
  unpark(): Promise<void> {
    return this.tabs.unpark(this.id);
  }

  /** Saved from now on: a `termpaper -w` window that took a tab from another window is an ordinary one. */
  keep(): void {
    this.persist = true;
  }

  /**
   * What the other windows say of sets: a new set this window was chosen for, joined; its set's Update,
   * written; its set's Auto-update, followed; its set deleted, left.
   */
  private async listenForSets(): Promise<void> {
    const label = getCurrentWindow().label;
    await listen<{ name: string; members: Record<string, string> }>('window-set-join', (event) => {
      const member = event.payload.members[label];
      if (member) this.joinSet({ name: event.payload.name, member }, true).catch(warnWith('window-set', 'Could not join a window set:'));
    });
    await listen<{ name: string }>('window-set-update', (event) => {
      if (this.set?.name === event.payload.name) this.writeToSet(true).catch(warnWith('window-set', 'Could not update a window set:'));
    });
    await listen<{ name: string; autoUpdate?: boolean; deleted?: boolean }>('window-set-changed', (event) => {
      const { name, autoUpdate, deleted } = event.payload;
      if (this.set?.name !== name) return;
      if (deleted) {
        this.leaveSet();
      } else if (typeof autoUpdate === 'boolean') {
        this.autoUpdate = autoUpdate;
        this.setPending = null;
        if (autoUpdate) this.writeToSet(true).catch(warnWith('window-set', 'Could not update a window set:'));
      }
    });
  }

  /**
   * In set `set` from now on, as its window `set.member`; this window is written to its file at once, and
   * taken out of the set it was in (a window is in one set at most).
   */
  async joinSet(set: SetMembership, autoUpdate: boolean): Promise<void> {
    const left = this.set;
    this.adoptSet(set, autoUpdate);
    this.keep();
    // Its session file says so at the next save.
    this.lastLayout = '';
    await this.writeToSet(true, left);
  }

  /** A free window from now on (its set deleted); its session file says so at the next save. */
  private leaveSet(): void {
    this.adoptSet(null, false);
    this.lastLayout = '';
  }

  /** This window's set (null: a free one), here and in the app's register. */
  private adoptSet(set: SetMembership | null, autoUpdate: boolean): void {
    this.set = set;
    this.autoUpdate = !!set && autoUpdate;
    this.setPending = null;
    assignSet(getCurrentWindow().label, set).catch(warnWith('window-set', 'Could not register this window\'s set:'));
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
      this.reportTitles();
      await this.after(() => this.write(final));
    } catch (e) {
      this.saveFailures.warn('save', 'session', 'Could not save the window:', e);
    } finally {
      this.saving = false;
    }
  }

  /** The tabs' labels to the app's register when they change, as New lists this window. */
  private reportTitles(): void {
    const titles = this.tabs.captureTabs().tabs.map((t) => t.title || t.shellName);
    const text = JSON.stringify(titles);
    if (text === this.lastTitles) return;
    this.lastTitles = text;
    reportTitles(titles).catch(warnWith('window-set', 'Could not register this window\'s tabs:'));
  }

  /** Runs `step` once the save under way, if any, has been written. */
  private after(step: () => Promise<void>): Promise<void> {
    const next = this.writing.then(step);
    // The next step waits for this one whatever its end; its failure is the caller's (`next`).
    this.writing = next.catch(() => {});
    return next;
  }

  /** The window's layout now, under `id`; null with no tab. `read`: its place read where it must be asked (KWin). */
  private async layoutNow(id: string, read = false): Promise<WindowLayout | null> {
    const { tabs, activeTab } = this.tabs.captureTabs();
    if (tabs.length === 0) return null;
    const maximize = this.tabs.maximizeFocusedPane ? { maximizeFocusedPane: true as const } : {};
    return { version: 1, id, bounds: await currentBounds(read), activeTab, tabs, ...maximize };
  }

  /** The panes' history, collected (`changedOnly`: null if none changed) and saved in the session file. */
  private async saveScrollback(changedOnly: boolean): Promise<Record<string, string> | null> {
    const scrollback = this.tabs.collectScrollback(changedOnly);
    this.lastScrollbackSave = Date.now();
    if (scrollback) await writeConfig(scrollbackPath(this.id), JSON.stringify(scrollback));
    return scrollback;
  }

  /** The window saved; `final` as it closes. `read`: its place read where it must be asked (KWin), as at a close. */
  private async write(final: boolean, read = final): Promise<void> {
    if (!this.persist) return;
    const layout = await this.layoutNow(this.id, read);
    if (!layout) return;
    const text = comparable(layout);
    // Which run saved it, and when it closed, decide whether it comes back (`keptAtStart`).
    const run = await currentRun();
    const set = this.set ? { set: this.set } : {};
    const changed = final || text !== this.lastLayout;
    const writeLayout = async () => {
      // closedAt also says when the window was last in use.
      const now = Date.now();
      await writeConfig(layoutPath(this.id), stableStringify({ ...layout, ...run, ...set, savedAt: now, ...(final ? { closedAt: now } : {}) }));
      this.lastLayout = text;
    };
    if (changed) await writeLayout();
    let scrollback: Record<string, string> | null = null;
    if (final || Date.now() - this.lastScrollbackSave >= SCROLLBACK_INTERVAL_MS) scrollback = await this.saveScrollback(!final);
    // A checkpoint for a crash (src-tauri/src/checkpoint.rs): as the layout changes, with the history's
    // cadence, and soon when a session asks (it keeps much output for a crash). Not as the window closes.
    if (!final && (changed || scrollback || this.checkpointAsked)) {
      this.checkpointAsked = false;
      // Its failure is the checkpoint's alone: the save stands.
      await this.tabs.checkpointWindow(this.id).catch(warnWith('session', 'Could not checkpoint the window:'));
    }
    // The panes' change times, kept as fresh as their history.
    if (!changed && scrollback) await writeLayout();
    // With its set's Auto-update on, every change goes to the set's file too: at most every SET_WRITE_MS
    // (a title that changes at each prompt), and at once as the window closes.
    if (!this.set || !this.autoUpdate) return;
    if (changed || scrollback) this.setPending = { history: scrollback ?? this.setPending?.history ?? null };
    if (this.setPending && (final || Date.now() - this.lastSetWrite >= SET_WRITE_MS)) {
      const { history } = this.setPending;
      this.setPending = null;
      this.lastSetWrite = Date.now();
      // Under KWin the place is read again for the set (as an Update reads it): the one last known is where
      // the window was made or restored, and a window moved since would go back there at the set's load.
      const fresh = kwinPlaces && !final ? await this.layoutNow(this.set.member, true) : null;
      await this.putToSet(this.set, fresh ?? { ...layout, id: this.set.member }, history);
    }
  }

  /**
   * This window as it is now, written to its set's file (with all its history when `withHistory`), and
   * taken out of set `left`'s in the same change.
   */
  private writeToSet(withHistory: boolean, left: SetMembership | null = null): Promise<void> {
    return this.after(async () => {
      const set = this.set;
      const layout = set && (await this.layoutNow(set.member, withHistory));
      if (!set || !layout) return;
      this.setPending = null;
      this.lastSetWrite = Date.now();
      await this.putToSet(set, layout, withHistory ? await this.saveScrollback(false) : null, left);
    });
  }

  private async putToSet(set: SetMembership, layout: WindowLayout, scrollback: Record<string, string> | null, left: SetMembership | null = null): Promise<void> {
    const kept = await putSetWindow(set.name, { member: set.member, layout, ...(scrollback ? { scrollback } : {}) }, left);
    // The set is gone (deleted from another window, or by hand): a free window.
    if (!kept && this.set === set) this.leaveSet();
  }

  private async discard(): Promise<void> {
    await deleteConfig(layoutPath(this.id));
    await deleteConfig(scrollbackPath(this.id));
  }

  /**
   * A saved window's layout as it comes back: a set window's from its set, with its own history and last
   * commands (`setWindowFromLastState`), or with `asItWas` (after an update) its own, still in its set; its
   * own, a free window's, if its set or its place in it is gone; its own, still in its set, if the set's
   * file cannot be read (it does not parse, or a later build's).
   */
  private static async asItComesBack(raw: unknown, layout: WindowLayout, sets: SetsRead, asItWas = false): Promise<Omit<LastStateWindow, 'activeAt'>> {
    const set = parseMembership(raw && typeof raw === 'object' ? (raw as Record<string, unknown>).set : null);
    if (!set) return { layout, set: null, autoUpdate: false };
    if (!sets.has(set.name)) sets.set(set.name, readWindowSet(set.name).catch((e): 'unreadable' => {
      log.warn('window-set', 'Could not read a window set; its windows stay in it:', e);
      return 'unreadable';
    }));
    const file = await sets.get(set.name)!;
    // A set that cannot be read keeps its window (as saved), never its membership's loss.
    if (file === 'unreadable') return { layout, set, autoUpdate: false };
    const entry = file?.windows.find((w) => w.member === set.member);
    if (!file || !entry) return { layout, set: null, autoUpdate: false };
    return { layout: asItWas ? layout : setWindowFromLastState(entry, layout), set, autoUpdate: file.autoUpdate };
  }

  /** Rebuild this window from its saved files (`asItWas`: its own layout, after an update). False if there is nothing usable. */
  async restoreOwn(id: string, asItWas = false): Promise<boolean> {
    const raw = await readJson(layoutPath(id));
    const saved = parseWindowLayout(raw);
    if (!saved) return false;
    const back = await WindowSession.asItComesBack(raw, saved, new Map(), asItWas);
    // In the register before its tabs are built: a set loaded meanwhile counts it as open.
    if (back.set) await assignSet(getCurrentWindow().label, back.set).catch(warnWith('window-set', 'Could not register this window\'s set:'));
    await applyBounds(back.layout.bounds);
    await this.restoreTabs(back.layout);
    // Only now, and only with a tab built: had the restore failed, saving
    // under its id would overwrite the saved window.
    if (this.tabs.tabCount === 0) {
      if (back.set) this.adoptSet(null, false);
      return false;
    }
    this.id = id;
    this.adoptSet(back.set, back.autoUpdate);
    return true;
  }

  /**
   * Builds the tabs of `layout`, with its history from the session files of `layout.id`; or, when the page
   * before this one parked the window (a recycle, a reload it saw coming, an app restart), its parked tabs,
   * their shells running on.
   */
  private async restoreTabs(layout: WindowLayout): Promise<void> {
    // Before its tabs are built: their panes start as the mode has them.
    this.tabs.setMaximizeFocusedPane(layout.maximizeFocusedPane === true);
    const parked = await this.tabs.claimParked(layout.id);
    if (parked) {
      this.tabs.openParked(parked);
      if (this.tabs.tabCount > 0) return;
    }
    const scrollback = parseScrollback(await readJson(scrollbackPath(layout.id)));
    await this.tabs.restoreTabs(layout.tabs, layout.activeTab, scrollback, true);
  }

  /**
   * The last state, at app start: the saved windows the last run left (see `keptAtStart`), the most
   * recently active first, as they come back; a set window twice (a copy of a crash's) comes back once.
   * Nothing is deleted here: `drop` names the files that are not the last state (earlier runs', windows
   * closed while the last run went on, files that cannot be read), for `discardFiles` once the user
   * has chosen.
   */
  static async lastState(): Promise<LastState> {
    const names = await invoke<string[]>('list_config', { dir: 'session' }).catch((e): string[] => {
      log.warn('session', 'list_config failed; no saved window comes back:', e);
      return [];
    });
    const drop: string[] = [];
    const saved: { raw: unknown; layout: WindowLayout; activeAt: number; runId: number; closedAt: number | null }[] = [];
    for (const name of names) {
      if (name.endsWith('.scrollback')) {
        // History whose layout is gone.
        if (!names.includes(name.slice(0, -'.scrollback'.length))) drop.push(`session/${name}.json`);
        continue;
      }
      const raw = await readJson(layoutPath(name));
      const layout = parseWindowLayout(raw);
      if (!layout || layout.id !== name) {
        // Never deleted: a later build's, or one damaged, is set aside, out of the last state.
        await WindowSession.setAside(name);
        continue;
      }
      saved.push({ raw, layout, activeAt: lastActive(raw), runId: runIdOf(raw), closedAt: closedAt(raw) });
    }
    // Only the last run's windows, and of them those it left open or closed as it quit.
    const recent = keptAtStart(saved, (w) => w);
    for (const { layout } of recent.drop) drop.push(layoutPath(layout.id), scrollbackPath(layout.id));
    const sets: SetsRead = new Map();
    const windows: LastStateWindow[] = [];
    const members = new Set<string>();
    for (const w of recent.keep.sort((a, b) => b.activeAt - a.activeAt)) {
      const back = await WindowSession.asItComesBack(w.raw, w.layout, sets);
      const key = back.set && JSON.stringify([back.set.name, back.set.member]);
      if (key && members.has(key)) continue;
      if (key) members.add(key);
      windows.push({ ...back, activeAt: w.activeAt });
    }
    return { windows, drop };
  }

  /**
   * The windows an update saved (`ids`, from src-tauri/src/updates.rs's marker), in that order, each as it
   * was (`asItComesBack`'s `asItWas`): a set's window still in its set. One whose file is gone or cannot be
   * read is left out.
   */
  static async asTheyWere(ids: string[]): Promise<LastStateWindow[]> {
    const sets: SetsRead = new Map();
    const windows: LastStateWindow[] = [];
    for (const id of ids) {
      const raw = await readJson(layoutPath(id));
      const layout = parseWindowLayout(raw);
      if (!layout || layout.id !== id) continue;
      windows.push({ ...(await WindowSession.asItComesBack(raw, layout, sets, true)), activeAt: lastActive(raw) });
    }
    return windows;
  }

  /** A session file that cannot be read (and its history), set aside under `.unreadable`, and logged. */
  private static async setAside(name: string): Promise<void> {
    for (const path of [layoutPath(name), scrollbackPath(name)]) {
      const aside = await invoke<string | null>('set_aside_config', { path }).catch((e) => {
        log.warn('session', `${path} cannot be read, nor set aside:`, e);
        return null;
      });
      if (aside) log.warn('session', `${path} cannot be read (damaged, or a later build's); it is kept as ${aside}`);
    }
  }

  /** Deletes session files (`LastState.drop`). */
  static async discardFiles(paths: string[]): Promise<void> {
    for (const path of paths) await deleteConfig(path);
    await WindowSession.pruneScrollbackStores();
  }

  /**
   * The panes' scrollback stores on disk (scrollback-store.ts) that no saved window has a pane for go: a
   * closed pane's file goes at once, but a crash, or a window discarded at the start, leaves its files.
   */
  static async pruneScrollbackStores(): Promise<void> {
    const names = await invoke<string[]>('list_config', { dir: 'session' }).catch((): string[] | null => null);
    // The session folder unreadable: nothing is known to be unused, so nothing goes.
    if (!names) return;
    const keep: string[] = [];
    for (const name of names) {
      if (name.endsWith('.scrollback')) continue;
      const layout = parseWindowLayout(await readJson(layoutPath(name)));
      if (!layout) {
        // A file that cannot be read may still be a window's: keep every store rather than lose its panes'.
        if (await invoke('read_config', { path: layoutPath(name) }).catch(() => null)) return;
        continue;
      }
      for (const tab of layout.tabs) keep.push(...paneLayouts(tab.root).map((p) => p.id));
    }
    await invoke<number>('scrollback_store_prune', { keep }).catch((e) => log.warn('scrollback', 'Could not prune the scrollback stores:', e));
  }

  /**
   * At a start that shows no launch window (it is off, a `--shell` start): the files that are not the
   * last state go, as after a choice in the launch window; the last state stays, for a later start.
   */
  static async pruneAtStart(): Promise<void> {
    await WindowSession.discardFiles((await WindowSession.lastState()).drop);
  }

  /**
   * Restore Last State: every window of `saved` (`lastState`, or after an update `asTheyWere`: `asItWas`),
   * the first in this window, the rest as new windows. False if this window could not be built (it opens
   * a new tab instead).
   */
  async restoreLastState(saved: LastStateWindow[], asItWas = false): Promise<boolean> {
    const [first, ...rest] = saved;
    if (!first) return false;
    try {
      if (first.set) await assignSet(getCurrentWindow().label, first.set).catch(warnWith('window-set', 'Could not register this window\'s set:'));
      await applyBounds(first.layout.bounds);
      await this.restoreTabs(first.layout);
      // Only now, and only with a tab built: had the restore failed, saving
      // under its id would overwrite the saved window (kept for the next start).
      if (this.tabs.tabCount === 0) {
        if (first.set) this.adoptSet(null, false);
        return false;
      }
      this.id = first.layout.id;
      this.adoptSet(first.set, first.autoUpdate);
    } finally {
      // The other windows open whatever became of this one, each in the register before it is made.
      for (const [i, { layout, set }] of rest.entries()) await openWindowAt({ restore: layout.id, ...(asItWas ? { as: 'was' } : {}) }, layout.bounds, i, set);
    }
    return true;
  }

  /**
   * Load window set `name`: its windows open now (or still opening) are focused, the others restored, the
   * first of them in this window when `here` (at start), the rest as new windows. True if this window was
   * built from it.
   */
  async loadSet(name: string, here: boolean): Promise<boolean> {
    const file = await readWindowSet(name).catch((e) => {
      log.warn('window-set', 'A window set to load could not be read:', e);
      return null;
    });
    if (!file) return false;
    await markLoaded(name).catch(warnWith('window-set', 'Could not stamp a window set as loaded:'));
    // Which windows are open, and the others given windows, at once in the app (no load at the same
    // time from another window opens one twice).
    const claim = await claimSet(name, file.windows.map((w) => w.member), here);
    for (const label of claim.focus) focusWindow(label).catch(warnWith('window-set', 'Could not focus a window:'));
    const entry = (member: string) => file.windows.find((w) => w.member === member)!;
    let built = false;
    try {
      await Promise.all(claim.open.map(({ member, label }, i) => openWindowAt({ set: name, member }, entry(member).layout.bounds, i, { name, member }, label)));
      if (claim.here) built = await this.buildFromSet(name, file.autoUpdate, entry(claim.here));
    } finally {
      if (claim.here && !built) this.adoptSet(this.set, this.autoUpdate);
    }
    return built;
  }

  /** This (new) window built as window `member` of set `name` (a window opened by `loadSet`). False if it can't be. */
  async restoreSetWindow(name: string, member: string): Promise<boolean> {
    const file = await readWindowSet(name).catch((e) => {
      log.warn('window-set', 'A window set to load could not be read:', e);
      return null;
    });
    const entry = file?.windows.find((w) => w.member === member);
    if (!file || !entry) {
      this.adoptSet(null, false);
      return false;
    }
    const built = await this.buildFromSet(name, file.autoUpdate, entry);
    if (!built) this.adoptSet(null, false);
    return built;
  }

  private async buildFromSet(name: string, autoUpdate: boolean, entry: SetWindow): Promise<boolean> {
    await applyBounds(entry.layout.bounds);
    this.tabs.setMaximizeFocusedPane(entry.layout.maximizeFocusedPane === true);
    await this.tabs.restoreTabs(entry.layout.tabs, entry.layout.activeTab, entry.scrollback, true);
    if (this.tabs.tabCount === 0) return false;
    // Its own session (a fresh id): the set's window, in this run.
    this.adoptSet({ name, member: entry.member }, autoUpdate);
    this.lastLayout = '';
    return true;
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
  const maximize = tabs.maximizeFocusedPane ? { maximizeFocusedPane: true } : {};
  await writeConfig(presetPath(name), stableStringify({ version: 1, name, size: { width, height }, activeTab, tabs: asPreset(layout), ...maximize }));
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
  tabs.setMaximizeFocusedPane(layout.maximizeFocusedPane === true);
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
