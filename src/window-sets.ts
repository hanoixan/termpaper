/**
 * Window sets: windows saved together under a name in `window-sets/<name>.json`, and loaded together.
 * Each window of a set knows the set and its own id in it (its membership, kept in its session file):
 * loading a set focuses its windows still open and restores the others (closed or deleted since), so a
 * set loaded twice opens no window twice. Each window writes its own entry in the set's file
 * (src-tauri/src/window_sets.rs keeps the file whole): its layout, panes, history and last commands, at
 * the manager's Update, and at every change while the set's Auto-update is on. Deleting a set makes its
 * windows free ones.
 *
 * The app keeps each window's set and tabs (`openWindows`): given by the window that opens it before it
 * is made, or by the window itself, so a set loaded while its windows are still opening opens none twice.
 * Windows tell each other with events: a join (the windows chosen for a new set), an update, and a
 * change of a set (its Auto-update, or its deletion).
 */
import { emit } from '@tauri-apps/api/event';
import { invoke } from './invoke';
import { isLaterVersion, isValidPresetName, parseScrollback, parseWindowLayout } from './layout';
import type { WindowLayout } from './layout';
import { log } from './log';

/** Where a set is kept. */
const setPath = (name: string) => `window-sets/${name}.json`;

/** A window's place in a set: the set's name, and the window's id in it. */
export interface SetMembership {
  name: string;
  member: string;
}

/** A set as listed (window_sets_list): its windows by their tabs' labels. */
export interface SetSummary {
  name: string;
  /** When it was last loaded (or made), ms since 1970; 0 if unknown. */
  lastLoaded: number;
  autoUpdate: boolean;
  windows: string[][];
}

/** One window of a set's file: its layout (its id the member's), its panes' history by pane id. */
export interface SetWindow {
  member: string;
  layout: WindowLayout;
  scrollback: Record<string, string>;
}

export interface WindowSetFile {
  name: string;
  autoUpdate: boolean;
  windows: SetWindow[];
}

/**
 * The words a new set's name is made of: one, then a number (`defaultSetName`).
 * @internal Exported for its tests.
 */
export const WINDOW_SYNONYMS = ['pane', 'casement', 'portal', 'aperture', 'light', 'frame', 'view', 'vista', 'outlook', 'opening'] as const;

/**
 * A new set's name, unique among `taken` (ignoring case): a random synonym for "window", then the
 * smallest number from 1 that gives a free name ("casement 3").
 */
export function defaultSetName(taken: string[], random: () => number = Math.random): string {
  const word = WINDOW_SYNONYMS[Math.min(WINDOW_SYNONYMS.length - 1, Math.floor(random() * WINDOW_SYNONYMS.length))]!;
  const used = new Set(taken.map((n) => n.toLowerCase()));
  let n = 1;
  while (used.has(`${word} ${n}`)) n++;
  return `${word} ${n}`;
}

/**
 * The sets, the one loaded most recently first; by name among those loaded at the same time.
 * @internal Exported for its tests.
 */
export function byLastLoaded<T extends { name: string; lastLoaded: number }>(sets: T[]): T[] {
  return [...sets].sort((a, b) => b.lastLoaded - a.lastLoaded || a.name.localeCompare(b.name));
}

/** A set's name, as the manager and preset names allow (it is also its file's name). */
const isSetName = (v: unknown): v is string => typeof v === 'string' && isValidPresetName(v);
/** A window's id in its set. */
const isMember = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);

/** A window's membership as saved, or null: both a set's name and an id (other keys ignored). */
export function parseMembership(raw: unknown): SetMembership | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  return isSetName(r.name) && isMember(r.member) ? { name: r.name, member: r.member } : null;
}

/** A set holds at most this many windows: the rest of a bigger one are not read. */
const MAX_SET_WINDOWS = 256;

/**
 * A set's file as read (it may come from elsewhere: Load..., or a later build), or null if it is not a
 * set's or is of a later version: only the keys this code knows are read, the rest ignored. A window
 * with no id, no usable tab, or the id of one before it is left out; its layout is read as layout.ts
 * reads any (no control or format character in its commands), its history as `parseScrollback` reads it.
 * @internal Exported for its tests.
 */
export function parseWindowSet(raw: unknown): WindowSetFile | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || isLaterVersion(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.windows)) return null;
  const windows: SetWindow[] = [];
  for (const w of r.windows.slice(0, MAX_SET_WINDOWS)) {
    if (!w || typeof w !== 'object' || Array.isArray(w)) continue;
    const { member, layout: rawLayout, scrollback } = w as Record<string, unknown>;
    const layout = parseWindowLayout(rawLayout);
    if (!isMember(member) || !layout || windows.some((x) => x.member === member)) continue;
    windows.push({ member, layout: { ...layout, id: member }, scrollback: parseScrollback(scrollback) });
  }
  return { name: typeof r.name === 'string' ? r.name : '', autoUpdate: r.autoUpdate !== false, windows };
}

/** A window open now, as the app's register has it. */
export interface OpenWindow {
  label: string;
  set: SetMembership | null;
  /** Its tabs' labels, in tab-bar order. */
  titles: string[];
}

/**
 * A set window's layout as its last state brings it back: the set's (its tabs, sizes and place), with the
 * history, last commands and previous commands of the window's own session (`own`), pane by pane. A set
 * window keeps only those of its own; its set's file has the rest (as of its last Update, or as it changes with Auto-update).
 */
export function setWindowFromLastState(set: SetWindow, own: WindowLayout): WindowLayout {
  const lastCommands = new Map<string, string>();
  const histories = new Map<string, string[]>();
  const collect = (node: WindowLayout['tabs'][number]['root']): void => {
    if (node.type === 'split') node.children.forEach(collect);
    else {
      if (node.lastCommand) lastCommands.set(node.id, node.lastCommand);
      if (node.history?.length) histories.set(node.id, node.history);
    }
  };
  own.tabs.forEach((t) => collect(t.root));
  const apply = (node: WindowLayout['tabs'][number]['root']): WindowLayout['tabs'][number]['root'] => {
    if (node.type === 'split') return { ...node, children: node.children.map(apply) };
    const last = lastCommands.get(node.id) ?? node.lastCommand;
    const history = histories.get(node.id) ?? node.history;
    const { lastCommand: _lastCommand, history: _history, ...pane } = node;
    return { ...pane, ...(last ? { lastCommand: last } : {}), ...(history?.length ? { history } : {}) };
  };
  return { ...set.layout, id: own.id, tabs: set.layout.tabs.map((t) => ({ ...t, root: apply(t.root) })) };
}

// ---------------------------------------------------------------------------
// The sets' files
// ---------------------------------------------------------------------------

/** The sets, the one loaded most recently first. */
export async function listWindowSets(): Promise<SetSummary[]> {
  const sets = await invoke<SetSummary[]>('window_sets_list').catch((e): SetSummary[] => {
    log.warn('window-set', 'window_sets_list failed:', e);
    return [];
  });
  return byLastLoaded(sets);
}

/**
 * Set `name`'s file as read; null if there is none (deleted). One that cannot be read (it does not parse,
 * or is of a later version) throws: it is kept as it is, and its windows keep their membership.
 */
export async function readWindowSet(name: string): Promise<WindowSetFile | null> {
  const raw = await invoke<string | null>('read_config', { path: setPath(name) });
  if (raw === null) return null;
  let set: WindowSetFile | null = null;
  try {
    set = parseWindowSet(JSON.parse(raw));
  } catch (e) {
    throw new Error(`the window set ${name} does not parse (${e instanceof Error ? e.name : 'Error'})`);
  }
  if (!set) throw new Error(`the window set ${name} cannot be read (not a set, or of a later version)`);
  return set;
}

export function createWindowSet(name: string): Promise<void> {
  return invoke<void>('window_set_create', { name });
}

/**
 * Writes one window's entry (its fields over those saved). False if the set is gone. A window joining the
 * set from another (`left`) is taken out of that one's file in the same change (window_sets.rs).
 */
export function putSetWindow(name: string, window: { member: string; layout: WindowLayout; scrollback?: Record<string, string> }, left: SetMembership | null = null): Promise<boolean> {
  return invoke<boolean>('window_set_put_window', { name, window, left });
}

/** Auto-update on or off, and its windows told. */
export async function setAutoUpdate(name: string, on: boolean): Promise<void> {
  await invoke<boolean>('window_set_fields', { name, autoUpdate: on });
  await emit('window-set-changed', { name, autoUpdate: on });
}

/** Stamps the set as loaded now: first in the launch window from now on. */
export function markLoaded(name: string): Promise<boolean> {
  return invoke<boolean>('window_set_fields', { name, loaded: true });
}

/** Deletes the set; its windows open now become free ones. */
export async function deleteWindowSet(name: string): Promise<void> {
  // Under the lock a window's write takes (window_sets.rs): no write brings the file back after.
  await invoke<void>('window_set_delete', { name });
  await emit('window-set-changed', { name, deleted: true });
}

/** A set picked with Load...: one of the folder's (`name`), or one from elsewhere, not yet taken in. */
type PickedSet = { name: string } | { stem: string; data: string };

/** A set's file picked in the system's dialog (in the sets' folder); null for a cancel. */
export function pickWindowSet(): Promise<PickedSet | null> {
  return invoke<PickedSet | null>('pick_window_set');
}

/** A set from elsewhere the user said yes to, written to the folder as read here (`set`): its name there. */
export function importWindowSet(stem: string, set: WindowSetFile): Promise<string> {
  const data = JSON.stringify({ version: 1, name: stem, autoUpdate: set.autoUpdate, lastLoaded: 0, windows: set.windows });
  return invoke<string>('window_set_import', { stem, data });
}

/** The names of the files in the sets' folder, sets or not: a new set's name is none of them. */
export function setFileNames(): Promise<string[]> {
  return invoke<string[]>('list_config', { dir: 'window-sets' }).catch((e): string[] => {
    log.warn('window-set', 'list_config failed:', e);
    return [];
  });
}

// ---------------------------------------------------------------------------
// Between windows
// ---------------------------------------------------------------------------

/**
 * Every window of the app open now (and those given a set by the window that opens them, still to come),
 * with its set and tabs, from the app's register (window_sets.rs `Members`): no window is asked, so one
 * still loading counts as open.
 */
export async function openWindows(): Promise<OpenWindow[]> {
  const all = await invoke<{ label: string; set: unknown; titles: unknown }[]>('window_sets_open');
  return all.map(({ label, set, titles }) => ({
    label,
    set: parseMembership(set),
    titles: Array.isArray(titles) ? titles.filter((t): t is string => typeof t === 'string') : [],
  }));
}

/** Window `label`'s set in the register (null: a free window), before it is made or by itself. */
export function assignSet(label: string, set: SetMembership | null): Promise<void> {
  return invoke<void>('window_sets_assign', { label, name: set?.name ?? null, member: set?.member ?? null });
}

/** What loading a set does (window_sets.rs `Members::claim`). */
interface SetClaim {
  /** Its windows open now, or still opening: to focus. */
  focus: string[];
  /** The member the loading window builds (with `here`), or null. */
  here: string | null;
  /** Its windows to open, each with the label the app gave it (in the register already). */
  open: { member: string; label: string }[];
}

/**
 * Loading set `name`: the app checks which of its windows (`ids`) are open and gives the others windows,
 * under one lock, so two loads at once never open one twice. With `here`, the calling window takes one.
 */
export function claimSet(name: string, ids: string[], here: boolean): Promise<SetClaim> {
  return invoke<SetClaim>('window_sets_claim', { name, ids, here });
}

/** This window's tabs in the register, as New lists them. */
export function reportTitles(titles: string[]): Promise<void> {
  return invoke<void>('window_sets_titles', { titles });
}
