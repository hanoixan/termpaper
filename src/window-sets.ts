/**
 * Window sets: windows saved together under a name in `window-sets/<name>.json`, and loaded together.
 * Each window of a set knows the set and its own id in it (its membership, kept in its session file):
 * loading a set focuses its windows still open and restores the others (closed or deleted since), so a
 * set loaded twice opens no window twice. Each window writes its own entry in the set's file
 * (src-tauri/src/window_sets.rs keeps the file whole): its layout, panes, history and last commands, at
 * the manager's Update, and at every change while the set's Auto-update is on. Deleting a set makes its
 * windows free ones.
 *
 * Windows tell each other about sets with events: a roll call (`rollCall`: every window's membership and
 * tabs, to load a set or make one), a join (the windows chosen for a new set), an update, and a change
 * of a set (its Auto-update, or its deletion).
 */
import { emit, emitTo, listen } from '@tauri-apps/api/event';
import { getAllWebviewWindows, getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { invoke } from './invoke';
import { parseWindowLayout } from './layout';
import type { WindowLayout } from './layout';
import { log, warnWith } from './log';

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

/** A window's membership as saved, or null. */
export function parseMembership(raw: unknown): SetMembership | null {
  if (!raw || typeof raw !== 'object') return null;
  const { name, member } = raw as Record<string, unknown>;
  return typeof name === 'string' && name && typeof member === 'string' && member ? { name, member } : null;
}

/**
 * A set's file as read, or null if it is not a set's; a window that holds no usable tab is left out.
 * @internal Exported for its tests.
 */
export function parseWindowSet(raw: unknown): WindowSetFile | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!Array.isArray(r.windows)) return null;
  const windows: SetWindow[] = [];
  for (const w of r.windows) {
    if (!w || typeof w !== 'object') continue;
    const { member, layout: rawLayout, scrollback: rawScrollback } = w as Record<string, unknown>;
    const layout = parseWindowLayout(rawLayout);
    if (typeof member !== 'string' || !member || !layout || windows.some((x) => x.member === member)) continue;
    const scrollback: Record<string, string> = {};
    if (rawScrollback && typeof rawScrollback === 'object') {
      for (const [k, v] of Object.entries(rawScrollback)) if (typeof v === 'string') scrollback[k] = v;
    }
    windows.push({ member, layout: { ...layout, id: member }, scrollback });
  }
  return { name: typeof r.name === 'string' ? r.name : '', autoUpdate: r.autoUpdate !== false, windows };
}

/** A window open now, as it answers a roll call. */
export interface OpenWindow {
  label: string;
  set: SetMembership | null;
  /** Its tabs' labels, in tab-bar order. */
  titles: string[];
}

/**
 * Loading a set: the labels of its windows open now (`open`), to focus, and its windows to restore, in
 * the set's order (those not open: closed or deleted since it was saved).
 */
export function planLoad(set: Pick<WindowSetFile, 'name' | 'windows'>, open: OpenWindow[]): { focus: string[]; restore: SetWindow[] } {
  const openHere = new Map(open.filter((w) => w.set?.name === set.name).map((w) => [w.set!.member, w.label]));
  const focus: string[] = [];
  const restore: SetWindow[] = [];
  for (const w of set.windows) {
    const label = openHere.get(w.member);
    if (label) focus.push(label);
    else restore.push(w);
  }
  return { focus, restore };
}

/**
 * A set window's layout as its last state brings it back: the set's (its tabs, sizes and place), with the
 * history and last commands of the window's own session (`own`), pane by pane. A set window keeps only
 * those of its own; its set's file has the rest (as of its last Update, or as it changes with Auto-update).
 */
export function setWindowFromLastState(set: SetWindow, own: WindowLayout): WindowLayout {
  const lastCommands = new Map<string, string>();
  const collect = (node: WindowLayout['tabs'][number]['root']): void => {
    if (node.type === 'split') node.children.forEach(collect);
    else if (node.lastCommand) lastCommands.set(node.id, node.lastCommand);
  };
  own.tabs.forEach((t) => collect(t.root));
  const apply = (node: WindowLayout['tabs'][number]['root']): WindowLayout['tabs'][number]['root'] => {
    if (node.type === 'split') return { ...node, children: node.children.map(apply) };
    const last = lastCommands.get(node.id) ?? node.lastCommand;
    const { lastCommand: _lastCommand, ...pane } = node;
    return last ? { ...pane, lastCommand: last } : pane;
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

export async function readWindowSet(name: string): Promise<WindowSetFile | null> {
  const raw = await invoke<string | null>('read_config', { path: setPath(name) });
  if (raw === null) return null;
  try {
    return parseWindowSet(JSON.parse(raw));
  } catch (e) {
    log.warn('window-set', `the window set ${name} does not parse:`, e instanceof Error ? e.name : 'Error');
    return null;
  }
}

export function createWindowSet(name: string): Promise<void> {
  return invoke<void>('window_set_create', { name });
}

/** Writes one window's entry (its fields over those saved). False if the set is gone. */
export function putSetWindow(name: string, window: { member: string; layout: WindowLayout; scrollback?: Record<string, string> }): Promise<boolean> {
  return invoke<boolean>('window_set_put_window', { name, window });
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
  await invoke<void>('delete_config', { path: setPath(name) });
  await emit('window-set-changed', { name, deleted: true });
}

/** A set's file picked in the system's dialog (in the sets' folder): its name, null for a cancel. */
export function pickWindowSet(): Promise<string | null> {
  return invoke<string | null>('pick_window_set');
}

// ---------------------------------------------------------------------------
// Between windows
// ---------------------------------------------------------------------------

/** How long a roll call waits for windows that do not answer (one still loading, one whose page is gone). */
const ROLL_CALL_MS = 1500;

/** What this window answers a roll call with; set by its session (window-session.ts). */
let answer: () => Omit<OpenWindow, 'label'> = () => ({ set: null, titles: [] });

/** The answer this window gives a roll call: its membership and its tabs. */
export function answerRollCall(fn: () => Omit<OpenWindow, 'label'>): void {
  answer = fn;
}

/** Hears roll calls, and answers each to the window that called it. Once per window, at start. */
export async function listenForRollCalls(): Promise<void> {
  const label = getCurrentWebviewWindow().label;
  await listen<{ replyTo: string; nonce: string }>('window-set-roll-call', (event) => {
    const { replyTo, nonce } = event.payload;
    emitTo(replyTo, 'window-set-here', { nonce, label, ...answer() }).catch(warnWith('window-set', 'Could not answer a roll call:'));
  });
}

/** Every window of the app open now, with its membership and tabs; this one first. */
export async function rollCall(): Promise<OpenWindow[]> {
  const me = getCurrentWebviewWindow().label;
  const labels = new Set((await getAllWebviewWindows()).map((w) => w.label));
  const nonce = crypto.randomUUID();
  const heard = new Map<string, OpenWindow>([[me, { label: me, ...answer() }]]);
  let done: () => void = () => {};
  const all = new Promise<void>((resolve) => { done = resolve; });
  const stop = await listen<OpenWindow & { nonce: string }>('window-set-here', (event) => {
    const { nonce: n, label, set, titles } = event.payload;
    if (n !== nonce || heard.has(label)) return;
    heard.set(label, { label, set: parseMembership(set), titles: Array.isArray(titles) ? titles.filter((t) => typeof t === 'string') : [] });
    if ([...labels].every((l) => heard.has(l))) done();
  });
  try {
    if (![...labels].every((l) => heard.has(l))) {
      await emit('window-set-roll-call', { replyTo: me, nonce });
      await Promise.race([all, new Promise((r) => setTimeout(r, ROLL_CALL_MS))]);
    }
  } finally {
    stop();
  }
  return [...heard.values()];
}
